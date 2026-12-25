// Compiles the incremental translation backend against the llama.cpp libraries installed by fetch-runtime.mjs.
// Without g++ the application falls back to llama-server, which consumes more energy.
import { createHash } from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

const BUILD = readFileSync('resources/llama/BUILD', 'utf8')
// Headers of the same llama.cpp release. Update together with BUILD in fetch-runtime.mjs.
const FOR = 'b13665'
const HEADERS = {
  'include/llama.h': '159cbe46419de02dfaafe02d65c22664a25dddfd3653148e7b9886b5ee70e457',
  'ggml/include/ggml.h': '08e576b8622d7b44f1c790ff0b64caa986c557e977c350a9e9df999ecd1ac159',
  'ggml/include/ggml-cpu.h': '316279e004cdeb8e6ef78599acb602bf79a8abdf897fed9fd1914808c1518c6e',
  'ggml/include/ggml-backend.h': '9c6ae50c00c698b4433166dc2e938863c84245a57ab2db4c99601466d8b80482',
  'ggml/include/ggml-alloc.h': 'd759012aa9a7ec0bc9b23a690d17bb42d56d839b2131d7ac3e65d45f764eac84',
  'ggml/include/ggml-opt.h': '3586de1bc8a934b5c72339e2b6937b0641e8f149b512231e666f67de0736eea2',
  'ggml/include/gguf.h': '108cb431b4e2c04e1ff1f1f21a8588a019da7d1f24ceca610d0d1ff0e24769fa',
}
if (BUILD !== FOR) throw new Error(`the headers belong to llama.cpp ${FOR}, the libraries to ${BUILD}`)
if (spawnSync('g++', ['--version'], { stdio: 'ignore' }).status !== 0) {
  console.warn('g++ (MinGW-w64) is missing: live translation will use llama-server')
  process.exit(0)
}
const include = resolve('.dev/include', FOR)
mkdirSync(include, { recursive: true })
for (const [path, sha] of Object.entries(HEADERS)) {
  const file = join(include, basename(path))
  const ok = () => existsSync(file) && createHash('sha256').update(readFileSync(file)).digest('hex') === sha
  if (ok()) continue
  const r = await fetch(`https://raw.githubusercontent.com/ggml-org/llama.cpp/${FOR}/${path}`)
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`)
  writeFileSync(file, Buffer.from(await r.arrayBuffer()))
  if (!ok()) throw new Error(`checksum mismatch: ${path}`)
}
const { engineVersion, engineApiVersion } = JSON.parse(readFileSync('engine.json', 'utf8'))
const lib = (n) => join('resources/llama', n)
execFileSync(
  'g++',
  ['-O2', '-std=c++17', '-Wall', '-s', '-static', `-DENGINE_VERSION="${engineVersion}"`, `-DENGINE_API=${engineApiVersion}`, `-DLLAMA_BUILD="${BUILD}"`, '-I', include, '-o', lib('lecturiend-translate.exe'), 'native/lecturiend_translate.cpp', lib('llama.dll'), lib('ggml.dll'), lib('ggml-base.dll'), '-lshell32'],
  { stdio: 'inherit' }
)
console.log('live translator ready')
