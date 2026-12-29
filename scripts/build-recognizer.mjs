// Builds transcribe.cpp with native/transcribe.patch and replaces the published library. The patch adds glossary support
// for Cohere Transcribe, and keeps F16 and Q8_0 weights compact if the processor library has the kernels in native/ggml.
// build-cpu.mjs replaces the processor libraries. All other files of the package remain unchanged.
// Without a compiler the published library is kept, and terms are corrected after recognition instead (restoreTerms).
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const COMMIT = 'fcdf11ce393741db1bf7a84c9d3b6d74c6684866' // v0.6.0
const patch = resolve('native/transcribe.patch')
const pkg = resolve('node_modules/@transcribe-cpp/win32-x64-cpu-vulkan')
const stamp = join(pkg, 'LECTURIEND')
// Source file names are embedded in the library. The prefix map removes the local build path from them.
const FLAGS = (src) => `-w -ffile-prefix-map=${src.replaceAll('\\', '/')}=transcribe.cpp`
const id = createHash('sha256').update(COMMIT).update(FLAGS('')).update(readFileSync(patch, 'utf8').replace(/\r\n/g, '\n')).digest('hex')

if (existsSync(stamp) && readFileSync(stamp, 'utf8') === id) {
  console.log('speech library with glossary support already present')
  process.exit(0)
}
const has = (c) => spawnSync(c, ['--version'], { stdio: 'ignore' }).error === undefined
if (!['git', 'cmake', 'ninja', 'g++'].every(has)) {
  console.warn('git, cmake, ninja or g++ (MinGW-w64) is missing: keeping the published speech library, without glossary support in the second pass')
  process.exit(0)
}
const src = resolve('.dev/build/transcribe.cpp')
rmSync(src, { recursive: true, force: true, maxRetries: 3 })
mkdirSync(src, { recursive: true })
const run = (c, ...args) => execFileSync(c, args, { cwd: src, stdio: ['ignore', 'ignore', 'inherit'] })
run('git', 'init', '-q')
run('git', 'config', 'core.autocrlf', 'false')
run('git', 'fetch', '-q', '--depth', '1', 'https://github.com/handy-computer/transcribe.cpp.git', COMMIT)
run('git', 'checkout', '-q', 'FETCH_HEAD')
run('git', 'apply', '--ignore-whitespace', patch)
const gxx = execFileSync('where', ['g++'], { encoding: 'utf8' }).split(/\r?\n/)[0]
run('cmake', '-S', '.', '-B', 'build', '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', `-DCMAKE_CXX_COMPILER=${gxx.replaceAll('\\', '/')}`,
  `-DCMAKE_C_COMPILER=${join(dirname(gxx), 'gcc.exe').replaceAll('\\', '/')}`, '-DTRANSCRIBE_BUILD_SHARED=ON', '-DTRANSCRIBE_BUILD_TESTS=OFF',
  '-DTRANSCRIBE_BUILD_EXAMPLES=OFF', '-DGGML_NATIVE=OFF', '-DTRANSCRIBE_GGML_BACKEND_DL=ON', `-DCMAKE_CXX_FLAGS=${FLAGS(src)}`, `-DCMAKE_C_FLAGS=${FLAGS(src)}`,
  '-DCMAKE_SHARED_LINKER_FLAGS=-static -s -Wl,--exclude-libs,ALL')
run('cmake', '--build', 'build', '--target', 'transcribe')
const built = readdirSync(join(src, 'build/bin')).find((f) => /^(lib)?transcribe\.dll$/.test(f))
copyFileSync(join(src, 'build/bin', built), join(pkg, 'transcribe.dll'))
writeFileSync(stamp, id)
rmSync(src, { recursive: true, force: true, maxRetries: 3 })
console.log('speech library built with glossary support')
