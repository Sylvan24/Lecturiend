// Collects the Visual C++ runtime for app-local deployment and the license texts of all third-party components.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { shipped } from './shipped.mjs'

const DLLS = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']
const vs = ['C:/Program Files/Microsoft Visual Studio', 'C:/Program Files (x86)/Microsoft Visual Studio']
const dirs = (p) => (existsSync(p) ? readdirSync(p).map((f) => join(p, f)) : [])
// Prefers the redistributable folder of Visual Studio (CI) over the copy installed by vc_redist.
const found = vs
  .flatMap(dirs).flatMap(dirs)
  .flatMap((e) => dirs(join(e, 'VC/Redist/MSVC')))
  .flatMap((v) => dirs(join(v, 'x64')))
  .filter((d) => /Microsoft\.VC\d+\.CRT$/.test(d) && DLLS.every((f) => existsSync(join(d, f))))
  .sort()
const from = found.at(-1) ?? join(process.env.SystemRoot ?? 'C:/Windows', 'System32')
mkdirSync('resources/vcruntime', { recursive: true })
for (const f of DLLS) copyFileSync(join(from, f), join('resources/vcruntime', f))
console.log(`VC runtime from ${from}`)

const part = (name, text) => `${'='.repeat(78)}\n${name}\n${'='.repeat(78)}\n\n${text.trim()}\n\n`
let out = 'Lecturiend includes the following third-party software.\nSpeech and translation models are downloaded separately; docs/LICENSES.md lists their licenses.\n\n'
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages
for (const [path, p] of shipped(lock)) {
  const text = readdirSync(path).filter((f) => /^(licen[cs]e|notice|copying)/i.test(f) && !f.toLowerCase().endsWith('s'))
  const extra = existsSync(join(path, 'licenses')) ? readdirSync(join(path, 'licenses')).map((f) => join('licenses', f)) : []
  out += part(`${path.replace(/^.*node_modules\//, '')} ${p.version} (${p.license ?? 'see text'})`, [...text, ...extra].map((f) => readFileSync(join(path, f), 'utf8')).join('\n\n') || `License: ${p.license}`)
}
const MIT = readFileSync('LICENSE', 'utf8').split('\n').slice(4).join('\n')
out += part('llama.cpp and ggml (MIT)', `Copyright (c) 2023-2026 The ggml authors\n\n${MIT}`)
out += part('GCC runtime libraries (GPL-3.0 with GCC Runtime Library Exception)', 'transcribe.dll, lecturiend-helper.exe and lecturiend-translate.exe are built with MinGW-w64 and contain parts of libgcc and libstdc++.\nThe exception allows this without conditions on the program itself: https://www.gnu.org/licenses/gcc-exception-3.1.html')
out += part('LLVM and MinGW-w64 runtime libraries (Apache-2.0 with LLVM exception; MinGW-w64 runtime license)', 'The libraries ggml-cpu-haswell.dll and ggml-cpu-alderlake.dll are built with llvm-mingw and contain parts of libc++, compiler-rt and the MinGW-w64 runtime.\nhttps://llvm.org/LICENSE.txt and https://github.com/mingw-w64/mingw-w64/blob/master/COPYING.MinGW-w64-runtime/COPYING.MinGW-w64-runtime.txt')
// Components statically linked into the llama.cpp release, whose archive does not include their license texts.
for (const [name, file] of [
  ['BoringSSL, part of llama.cpp (Apache-2.0)', 'boringssl'], ['cpp-httplib, part of llama.cpp (MIT)', 'cpp-httplib'], ['JSON for Modern C++, part of llama.cpp (MIT)', 'nlohmann-json'],
  ['Wuffs, part of llama.cpp (Apache-2.0 or MIT)', 'wuffs'], ['xxHash, part of llama.cpp (BSD-2-Clause)', 'xxhash'],
  ['rotate-bits.h, part of llama.cpp (MIT)', 'rotate-bits']
]) out += part(name, readFileSync(`native/third_party/licenses/${file}.txt`, 'utf8'))
out += part('subprocess.h, sha1 and sha256, parts of llama.cpp (public domain)', 'https://github.com/sheredom/subprocess.h and the folder vendor/hash of llama.cpp')
out += part('Adobe CMap resources, part of PDF.js (BSD-3-Clause)', readFileSync('node_modules/pdfjs-dist/cmaps/LICENSE', 'utf8').replaceAll('%%Copyright: ', '').replaceAll('%%Copyright:', ''))
// The sherpa-onnx package declares its own license (Apache-2.0, full text under pdfjs-dist) but not that of the
// embedded runtime.
out += part('ONNX Runtime, part of sherpa-onnx (MIT)', `Copyright (c) Microsoft Corporation\n\n${MIT}`)
if (existsSync('resources/llama/LICENSE-LLVM-OpenMP')) out += part('LLVM OpenMP runtime', readFileSync('resources/llama/LICENSE-LLVM-OpenMP', 'utf8'))
out += part('miniaudio by David Reid (public domain or MIT-0)', readFileSync('native/third_party/miniaudio.h', 'utf8').split('\n').slice(-48).join('\n').replace(/\*\//, ''))
out += part('stb_vorbis by Sean Barrett (public domain or MIT)', readFileSync('native/third_party/stb_vorbis.c', 'utf8').split('\n').slice(-40).join('\n').replace(/\*\//, ''))
out += part('ECDICT, source of the list of frequent words (MIT)', `Copyright (c) 2025 Linwei\n\n${MIT}`)
out += part('Microsoft Visual C++ Runtime', 'msvcp140.dll, vcruntime140.dll and vcruntime140_1.dll are redistributed under the Microsoft Visual Studio license terms.')
mkdirSync('resources/licenses', { recursive: true })
writeFileSync('resources/licenses/THIRD_PARTY_NOTICES.txt', out)
console.log(`notices: ${(out.length / 1024).toFixed(0)} KB`)
