// Builds, signs and verifies the optional CUDA component. See docs/ENGINE.md.
//   node scripts/cuda.mjs build [llama | speech]   compiles one or both ggml libraries into release/cuda/<engine version>
//   node scripts/cuda.mjs package                  creates the archive, the manifest and the signature
//   node scripts/cuda.mjs verify [folder]          checks a finished package as the application does
//
// Speech recognition and translation use different versions of ggml, whose interfaces are not compatible. Both libraries are
// therefore built from exactly the sources of the engine. Requirements: Visual Studio with C++, CMake, Ninja, git. The CUDA
// compiler is downloaded from NVIDIA (100 MB). It is not needed for using the component: the runtime of CUDA is linked
// statically, and gemm.cu replaces cuBLAS. CUDA_ARCHITECTURES=86-real restricts a build for development to one generation.
import { execFileSync } from 'node:child_process'
import { sign } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { unzipSync, zipSync } from 'fflate'
import { CUDA_INTERFACE, CUDA_LIBRARIES, CUDA_MANIFEST, CUDA_SIGNATURE, cudaPayload, keyId, parseCudaManifest, signedBy } from '../src/main/manifest.ts'
import { CUDA_CAPABILITIES, CUDA_DRIVER } from '../src/shared/cuda.ts'
import { importsOf, list, RUNTIME, sha256, SYSTEM } from './packaging.mjs'
import { signingKey, trustedKeys } from './signing.mjs'

const [command, argument] = process.argv.slice(2)
const version = JSON.parse(readFileSync('engine.json', 'utf8')).engineVersion
const tree = resolve('release/cuda', version)
const assets = resolve('release/cuda/assets')
const assetName = `Lecturiend-CUDA-${version}-win-x64.zip`

/** The commits must match BUILD in fetch-runtime.mjs and COMMIT in build-recognizer.mjs. */
const PROJECTS = {
  llama: { url: 'https://github.com/ggml-org/llama.cpp.git', commit: '868803eb50d0c014f8c68a6ab94a877e90920416' },
  speech: { url: 'https://github.com/handy-computer/transcribe.cpp.git', commit: 'fcdf11ce393741db1bf7a84c9d3b6d74c6684866' }
}
/** Parts of CUDA Toolkit 13.3.0 that are required for compiling, with the checksums from its redistrib_13.3.0.json. */
const TOOLKIT = [
  ['cuda_nvcc/windows-x86_64/cuda_nvcc-windows-x86_64-13.3.33-archive.zip', '8fed1ab69ed4e637ad76baff572579630674df9ff02570777800782ee5bdfbc5'],
  ['libnvvm/windows-x86_64/libnvvm-windows-x86_64-13.3.33-archive.zip', 'e8e48fcceb3ffeb3e421f29fc40252580c6dfd2a841bea3490782233048a5f00'],
  ['cuda_crt/windows-x86_64/cuda_crt-windows-x86_64-13.3.33-archive.zip', '752c528281a06a0ddf89237d760ffd6acde1b9cd59efc35803c2591127ef55f0'],
  ['cuda_cudart/windows-x86_64/cuda_cudart-windows-x86_64-13.3.29-archive.zip', '1feb7dd266813ffe8dbc24e115183a5ac35a4795c8d34aca0df85ab616b64d9c'],
  ['cccl/windows-x86_64/cccl-windows-x86_64-13.3.3.3.1-archive.zip', '607dcfca31da168171fbdae5b7096ade646c4c2b1e0ff2899077dde0ccbdd6fb'],
  ['cuda_nvml_dev/windows-x86_64/cuda_nvml_dev-windows-x86_64-13.3.29-archive.zip', '4e1bd1c66dd66293c6d94b1ed2efa5065654533b36ccbc7477dc1f466dc3d65c']
]

/** One architecture for each supported generation of cards. "real" omits the intermediate code, which the driver would compile first. */
const ARCHITECTURES = CUDA_CAPABILITIES.map((c) => `${c.replace('.', '')}${c.startsWith('12') ? 'a' : ''}-real`).join(';')

const architectures = process.env.CUDA_ARCHITECTURES ?? ARCHITECTURES

const cmakePath = (p) => p.replaceAll('\\', '/')

/** Downloads the compiler once and combines its parts into one folder. */
async function toolkit() {
  const dir = resolve('.dev/build/cuda/toolkit')
  const marker = join(dir, 'complete'), parts = sha256(JSON.stringify(TOOLKIT))
  if (existsSync(marker) && readFileSync(marker, 'utf8') === parts) return dir
  rmSync(dir, { recursive: true, force: true })
  for (const [path, expected] of TOOLKIT) {
    const r = await fetch(`https://developer.download.nvidia.com/compute/cuda/redist/${path}`)
    if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`)
    const zip = new Uint8Array(await r.arrayBuffer())
    if (sha256(zip) !== expected) throw new Error(`${path}: wrong checksum`)
    for (const [name, content] of Object.entries(unzipSync(zip))) {
      // The first folder has the name of the archive.
      const at = join(dir, ...name.split('/').slice(1))
      if (name.endsWith('/')) continue
      mkdirSync(dirname(at), { recursive: true })
      writeFileSync(at, content)
    }
  }
  writeFileSync(marker, parts)
  return dir
}

/** Environment of the Microsoft compiler. */
function compiler(cuda) {
  const vswhere = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio/Installer/vswhere.exe')
  const at = execFileSync(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath'], { encoding: 'utf8' }).trim()
  if (!at) throw new Error('Visual Studio with the C++ compiler is required')
  const said = execFileSync('cmd.exe', ['/d', '/s', '/c', `""${join(at, 'VC/Auxiliary/Build/vcvars64.bat')}" >nul && set"`], { encoding: 'utf8', windowsVerbatimArguments: true, maxBuffer: 1e7, stdio: ['ignore', 'pipe', 'ignore'] })
  const env = Object.fromEntries(said.split(/\r?\n/).filter((l) => l.indexOf('=') > 0).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
  return { ...env, CUDA_PATH: cuda }
}

function compile(name, env) {
  const { url, commit } = PROJECTS[name]
  const src = resolve('.dev/build/cuda', name)
  const patch = resolve('native/cuda', `${name}.patch`)
  const run = (c, ...args) => execFileSync(c, args, { cwd: src, env, stdio: ['ignore', 'inherit', 'inherit'] })
  // CMake drops options if the compiler of an existing configuration changes, so every build starts from the beginning.
  rmSync(join(src, 'build'), { recursive: true, force: true })
  mkdirSync(src, { recursive: true })
  if (!existsSync(join(src, '.git'))) run('git', 'init', '-q')
  run('git', 'config', 'core.autocrlf', 'false')
  run('git', 'fetch', '-q', '--depth', '1', url, commit)
  run('git', 'checkout', '-q', '--force', 'FETCH_HEAD')
  run('git', 'apply', '--ignore-whitespace', patch)
  mkdirSync(join(src, 'ggml/src/ggml-cuda/blas'), { recursive: true })
  for (const f of ['gemm.cu', 'lean.cuh', 'blas/cublas_v2.h', 'blas/cublasLt.h']) copyFileSync(resolve('native/cuda', f), join(src, 'ggml/src/ggml-cuda', f))
  // llama.cpp omits this template of an unused file, which ggml requires if it is configured on its own.
  if (!existsSync(join(src, 'ggml/ggml.pc.in'))) writeFileSync(join(src, 'ggml/ggml.pc.in'), '')
  const cuda = cmakePath(env.CUDA_PATH)
  run('cmake', '-Wno-dev', '-S', 'ggml', '-B', 'build', '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_C_COMPILER=cl', '-DCMAKE_CXX_COMPILER=cl', '-DBUILD_SHARED_LIBS=ON',
    '-DGGML_BACKEND_DL=ON', '-DGGML_CPU=OFF', '-DGGML_NATIVE=OFF', '-DGGML_CCACHE=OFF', '-DGGML_BUILD_TESTS=OFF', '-DGGML_BUILD_EXAMPLES=OFF', '-DGGML_CUDA=ON', '-DGGML_CUDA_LEAN=ON',
    '-DGGML_CUDA_GRAPHS=ON', '-DGGML_CUDA_NCCL=OFF', '-DGGML_CUDA_FA_QUANTS=f16-f16', `-DCUDAToolkit_ROOT=${cuda}`, `-DCMAKE_CUDA_COMPILER=${cuda}/bin/nvcc.exe`,
    // Without this flag, nvcc determines the environment of the compiler again for every file.
    `-DCMAKE_CUDA_ARCHITECTURES=${architectures}`, '-DCMAKE_CUDA_FLAGS=--use-local-env -Xcompiler=/utf-8')
  run('cmake', '--build', 'build', '--target', 'ggml-cuda', '-j', String(Math.max(2, Math.floor(os.availableParallelism() / 4))))
  return join(src, 'build/bin/ggml-cuda.dll')
}

async function build() {
  const env = compiler(await toolkit())
  for (const name of argument ? [argument] : Object.keys(PROJECTS)) {
    rmSync(join(tree, name), { recursive: true, force: true })
    const began = Date.now()
    const built = compile(name, env)
    mkdirSync(join(tree, name), { recursive: true })
    copyFileSync(built, join(tree, CUDA_LIBRARIES[name]))
    // Everything else must be part of Windows, the graphics driver or the engine.
    const foreign = importsOf(built).filter((n) => !SYSTEM.test(n) && !RUNTIME.test(n) && !['ggml-base.dll', 'nvcuda.dll'].includes(n))
    if (foreign.length) throw new Error(`${name}: unexpected libraries ${foreign.join(', ')}`)
    writeFileSync(join(tree, `${name}.txt`), architectures + '\n')
    console.log(`${name}: ${(readFileSync(built).length / 1e6).toFixed(1)} MB in ${Math.round((Date.now() - began) / 1000)} s`)
  }
  mkdirSync(join(tree, 'licenses'), { recursive: true })
  copyFileSync('native/cuda/NOTICES.txt', join(tree, 'licenses/THIRD_PARTY_NOTICES.txt'))
  copyFileSync('LICENSE', join(tree, 'licenses/LICENSE'))
}

function pack() {
  const engine = resolve('release/engine', version)
  if (!existsSync(tree) || !existsSync(engine)) throw new Error('build the component and the engine first')
  const [compiled, ...others] = new Set(Object.keys(PROJECTS).map((name) => readFileSync(join(tree, `${name}.txt`), 'utf8').trim()))
  if (others.length) throw new Error('both libraries must be compiled for the same cards')
  if (compiled !== ARCHITECTURES) console.warn('NOT FOR PUBLICATION: some generations of cards are missing')
  const capabilities = compiled.split(';').map((a) => a.replace(/a?-real$/, '').replace(/(\d)$/, '.$1'))
  const paths = list(tree).filter((p) => p.includes('/'))
  const content = Object.fromEntries(paths.map((p) => [p, readFileSync(join(tree, p))]))
  const zip = zipSync(content, { level: 9, mtime: new Date(1980, 0, 1) })
  const signer = signingKey()
  const manifest = {
    kind: 'lecturiend-cuda',
    version,
    interfaceVersion: CUDA_INTERFACE,
    platform: 'win32',
    architecture: 'x64',
    // The component is used only with exactly these libraries, also by later engines that contain them unchanged.
    requires: ['llama/ggml-base.dll', 'speech/ggml-base.dll'].map((path) => ({ path, sha256: sha256(readFileSync(join(engine, path))) })),
    minimumDriver: CUDA_DRIVER,
    capabilities,
    assetName,
    size: zip.length,
    sha256: sha256(zip),
    files: paths.map((path) => ({ path, size: content[path].length, sha256: sha256(content[path]) })),
    publishedAt: new Date().toISOString(),
    signature: { algorithm: 'ed25519', keyId: signer ? keyId(signer.public) : 'unsigned' }
  }
  const raw = Buffer.from(JSON.stringify(manifest, null, 2) + '\n')
  parseCudaManifest(raw)
  rmSync(assets, { recursive: true, force: true })
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, assetName), zip)
  writeFileSync(join(assets, CUDA_MANIFEST), raw)
  if (signer) writeFileSync(join(assets, CUDA_SIGNATURE), sign(null, cudaPayload(raw), signer.key).toString('base64') + '\n')
  console.log(`${assetName}: ${(zip.length / 1e6).toFixed(1)} MB in ${assets}`)
  if (!signer) console.warn('NOT SIGNED: set LECTURIEND_ENGINE_KEY_FILE. The application rejects this package.')
}

/** Uses the same code as the application. */
function verify(dir) {
  const raw = readFileSync(join(dir, CUDA_MANIFEST))
  const m = parseCudaManifest(raw)
  if (!existsSync(join(dir, CUDA_SIGNATURE))) throw new Error('the package is not signed')
  if (!signedBy(cudaPayload(raw), readFileSync(join(dir, CUDA_SIGNATURE), 'utf8'), trustedKeys())) throw new Error('the signature is invalid')
  const zip = readFileSync(join(dir, m.assetName))
  if (zip.length !== m.size || sha256(zip) !== m.sha256) throw new Error('the archive differs from the manifest')
  const content = unzipSync(zip)
  if (Object.keys(content).length !== m.files.length) throw new Error('the archive contains other files than the manifest')
  for (const f of m.files) if (!content[f.path] || sha256(content[f.path]) !== f.sha256) throw new Error(`${f.path} differs from the manifest`)
  console.log(`CUDA component ${m.version} for ${m.capabilities.join(', ')}: signature, ${m.files.length} files and checksums are valid`)
}

if (command === 'build' && (!argument || PROJECTS[argument])) await build()
else if (command === 'package') pack()
else if (command === 'verify') verify(argument ? resolve(argument) : assets)
else throw new Error('usage: node scripts/cuda.mjs build [llama | speech] | package | verify')
