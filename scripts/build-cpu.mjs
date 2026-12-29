// Builds the processor libraries of llama.cpp and transcribe.cpp with the kernels in native/ggml, for processors with
// AVX2 (haswell) and AVX-VNNI (alderlake), and replaces the published ones. The libraries for other instruction sets
// remain unchanged. ggml selects one of them when it starts.
//   node scripts/build-cpu.mjs            builds what is missing or outdated
//   node scripts/build-cpu.mjs check      only tests the present libraries
import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const SOURCES = resolve('native/ggml')
// The commits belong to the releases installed by fetch-runtime.mjs and package-lock.json.
const PROJECTS = [
  { name: 'llama', repository: 'https://github.com/ggml-org/llama.cpp.git', commit: '868803eb50d0c014f8c68a6ab94a877e90920416', target: resolve('resources/llama') }, // b13665
  { name: 'speech', repository: 'https://github.com/handy-computer/transcribe.cpp.git', commit: 'fcdf11ce393741db1bf7a84c9d3b6d74c6684866', target: resolve('node_modules/@transcribe-cpp/win32-x64-cpu-vulkan') } // v0.6.0
]
// The compiler is part of the build definition: gcc for Windows does not align AVX registers on the stack.
const TOOLCHAIN = 'llvm-mingw-20261215-ucrt-x86_64'
const TOOLCHAIN_URL = `https://github.com/mstorsjo/llvm-mingw/releases/download/20261215/${TOOLCHAIN}.zip`
const TOOLCHAIN_SHA256 = '3a8a99a53ba23f48e8f9c41214e3170a97aeb1b0b7d9dd2eb4e2c514669a2797'

const AVX2 = { flags: ['-msse4.2', '-mavx', '-mf16c', '-mfma', '-mavx2', '-mbmi2'], defines: ['SSE42', 'AVX', 'F16C', 'FMA', 'AVX2', 'BMI2'] }
const VARIANTS = {
  haswell: AVX2,
  alderlake: { flags: [...AVX2.flags, '-mavxvnni', '-mtune=alderlake'], defines: [...AVX2.defines, 'AVX_VNNI'] }
}
const FILES = ['ggml-cpu.c', 'quants.c', 'arch/x86/quants.c', 'ggml-cpu.cpp', 'repack.cpp', 'hbm.cpp', 'traits.cpp', 'amx/amx.cpp', 'amx/mmq.cpp', 'tiled/tiled.cpp',
  'tiled/tiled-kernel.cpp', 'binary-ops.cpp', 'unary-ops.cpp', 'vec.cpp', 'ops.cpp', 'arch/x86/repack.cpp', 'llamafile/sgemm.cpp']
const FLAGS = ['-O3', '-DNDEBUG', '-w', '-D_WIN32_WINNT=0xA00', '-DGGML_BACKEND_BUILD', '-DGGML_BACKEND_DL', '-DGGML_BACKEND_SHARED', '-DGGML_SHARED',
  '-DGGML_SCHED_MAX_COPIES=4', '-DGGML_USE_LLAMAFILE', '-DGGML_USE_CPU_REPACK']

const run = promisify(execFile)
const sha256 = (d) => createHash('sha256').update(d).digest('hex')
const text = (f) => readFileSync(join(SOURCES, f), 'utf8').replace(/\r\n/g, '\n')
const library = (p, v) => join(p.target, `ggml-cpu-${v}.dll`)
const stamp = (p) => join(p.target, 'KERNELS')
/** Changes with every input of the build. */
const definition = (p) => sha256(JSON.stringify([p.commit, TOOLCHAIN_SHA256, VARIANTS, FILES, FLAGS, ...['lecturiend_cpu.cpp', 'lecturiend_cpu.h', `${p.name}.patch`].map(text)]))
/** The stamp contains the checksums, so that a library restored by npm or a copy is recognized. */
const expected = (p) => [definition(p), ...Object.keys(VARIANTS).map((v) => (existsSync(library(p, v)) ? sha256(readFileSync(library(p, v))) : 'missing'))].join('\n') + '\n'
const present = (p) => existsSync(stamp(p)) && readFileSync(stamp(p), 'utf8') === expected(p)

async function toolchain() {
  const cache = resolve('.dev/bin')
  const bin = join(cache, TOOLCHAIN, 'bin')
  const done = join(cache, TOOLCHAIN, 'SHA256')
  if (existsSync(done) && readFileSync(done, 'utf8') === TOOLCHAIN_SHA256) return bin
  mkdirSync(cache, { recursive: true })
  const zip = join(cache, `${TOOLCHAIN}.zip`)
  const ok = () => existsSync(zip) && sha256(readFileSync(zip)) === TOOLCHAIN_SHA256
  if (!ok()) {
    console.log(`downloading ${TOOLCHAIN}`)
    const r = await fetch(TOOLCHAIN_URL)
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    writeFileSync(zip, Buffer.from(await r.arrayBuffer()))
    if (!ok()) throw new Error('checksum mismatch')
  }
  rmSync(join(cache, TOOLCHAIN), { recursive: true, force: true })
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', cache])
  writeFileSync(done, TOOLCHAIN_SHA256)
  rmSync(zip)
  return bin
}

function checkout(p) {
  const src = resolve('.dev/build', `ggml-${p.name}`)
  rmSync(src, { recursive: true, force: true, maxRetries: 3 })
  mkdirSync(src, { recursive: true })
  const git = (...args) => execFileSync('git', args, { cwd: src, stdio: ['ignore', 'ignore', 'inherit'] })
  git('init', '-q')
  git('config', 'core.autocrlf', 'false')
  git('config', 'remote.origin.url', p.repository)
  git('config', 'remote.origin.promisor', 'true')
  git('config', 'advice.detachedHead', 'false')
  git('sparse-checkout', 'set', 'ggml')
  git('fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', p.commit)
  git('checkout', '-q', p.commit)
  git('apply', '--ignore-whitespace', join(SOURCES, `${p.name}.patch`))
  return src
}

/** Compiles both variants of a library. The commands of all projects share a limited number of processes. */
function compile(bin, p, src, jobs) {
  const ggml = join(src, 'ggml')
  const include = [join(ggml, 'src'), join(ggml, 'src/ggml-cpu'), join(ggml, 'include'), SOURCES].flatMap((d) => ['-I', d])
  // Source file names are embedded in the library. The prefix maps remove the local build path from them.
  const maps = [[src, p.name], [SOURCES, 'lecturiend']].flatMap(([from, to]) => [`-ffile-prefix-map=${from}=${to}`, `-ffile-prefix-map=${from.replaceAll('\\', '/')}=${to}`])
  return Object.entries(VARIANTS).map(([variant, { flags, defines }]) => {
    const out = join(src, variant)
    mkdirSync(out)
    const common = [...FLAGS, ...defines.map((d) => `-DGGML_${d}`), ...include, ...maps]
    const units = [
      ...FILES.map((f) => [join(ggml, 'src/ggml-cpu', f), [...common, ...flags]]),
      // Runs before the instruction set has been checked and therefore must not use it.
      [join(ggml, 'src/ggml-cpu/arch/x86/cpu-feats.cpp'), common],
      [join(SOURCES, 'lecturiend_cpu.cpp'), [...common.filter((f) => f !== '-w'), ...flags, '-Wall', '-Wextra', '-Werror', '-Wno-unused-function']]
    ]
    const objects = units.map((_, i) => join(out, `${i}.o`))
    for (const [i, [file, args]] of units.entries()) jobs.push(() => run(join(bin, file.endsWith('.c') ? 'x86_64-w64-mingw32-clang.exe' : 'x86_64-w64-mingw32-clang++.exe'), [file.endsWith('.c') ? '-std=c11' : '-std=c++17', ...args, '-c', file, '-o', objects[i]]))
    return async () => {
      const built = join(out, `ggml-cpu-${variant}.dll`)
      await run(join(bin, 'x86_64-w64-mingw32-clang++.exe'), ['-shared', '-static', '-s', '-Wl,--no-insert-timestamp', '-o', built, ...objects, join(p.target, 'ggml-base.dll'), '-ladvapi32'])
      return [built, library(p, variant)]
    }
  })
}

async function limited(jobs, n) {
  const queue = [...jobs]
  await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await queue.shift()() }))
}

/** Runs the kernels of all libraries that this processor supports. */
async function check(bin, p, src) {
  const exe = join(p.target, 'kernel-check.exe')
  try {
    await run(join(bin, 'x86_64-w64-mingw32-clang++.exe'), ['-O2', '-std=c++17', '-static', '-DGGML_BACKEND_SHARED', '-DGGML_SHARED', '-I', join(src, 'ggml/include'), '-I', SOURCES, '-o', exe, join(SOURCES, 'check.cpp'), join(p.target, 'ggml.dll'), join(p.target, 'ggml-base.dll')])
    for (const v of Object.keys(VARIANTS)) {
      const r = spawnSync(exe, [library(p, v)], { cwd: p.target, encoding: 'utf8' })
      if (r.status !== 0 && r.status !== 3) throw new Error(`${p.name}, ${v}: kernel check failed (${r.status})\n${r.stdout.slice(0, 2000)}`)
      console.log(`${p.name}, ${v}: ${r.status === 3 ? 'NOT TESTED, this processor lacks the instructions' : r.stdout.trim()}`)
    }
  } finally {
    rmSync(exe, { force: true, maxRetries: 5 })
  }
}

const only = process.argv[2] === 'check'
const todo = PROJECTS.filter((p) => only || !present(p))
if (!todo.length) {
  console.log('processor libraries with own kernels already present')
  process.exit(0)
}
if (spawnSync('git', ['--version'], { stdio: 'ignore' }).status !== 0) {
  console.warn('git is missing: keeping the published processor libraries, which are slower')
  process.exit(0)
}
const bin = await toolchain()
const sources = todo.map((p) => checkout(p))
if (!only) {
  const jobs = []
  const links = todo.flatMap((p, i) => compile(bin, p, sources[i], jobs))
  await limited(jobs, availableParallelism())
  for (const link of links) copyFileSync(...(await link()))
}
for (const [i, p] of todo.entries()) await check(bin, p, sources[i])
// Written last: an interrupted or failed build is repeated.
if (!only) for (const p of todo) writeFileSync(stamp(p), expected(p))
for (const src of sources) rmSync(src, { recursive: true, force: true, maxRetries: 3 })
if (!only) console.log('processor libraries built with own kernels')
