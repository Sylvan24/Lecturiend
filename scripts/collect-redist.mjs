// Collects the Visual C++ runtime (redistributable next to the app) and third-party licence texts.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const DLLS = ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']
const vs = ['C:/Program Files/Microsoft Visual Studio', 'C:/Program Files (x86)/Microsoft Visual Studio']
const dirs = (p) => (existsSync(p) ? readdirSync(p).map((f) => join(p, f)) : [])
// Prefer the redist folder of Visual Studio (CI); otherwise the copy that vc_redist installed.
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
let out = 'Lecturiend includes the following third-party software.\nSpeech and translation models are downloaded separately; see README for their licences.\n\n'
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages
for (const [path, p] of Object.entries(lock)) {
  const bundled = /node_modules\/(react|react-dom|scheduler|lucide-react)$/.test(path)
  if (!path || (p.dev && !bundled) || !existsSync(path)) continue
  const text = readdirSync(path).filter((f) => /^(licen[cs]e|notice|copying)/i.test(f) && !f.toLowerCase().endsWith('s'))
  const extra = existsSync(join(path, 'licenses')) ? readdirSync(join(path, 'licenses')).map((f) => join('licenses', f)) : []
  out += part(`${path.replace(/^.*node_modules\//, '')} ${p.version} (${p.license ?? 'see text'})`, [...text, ...extra].map((f) => readFileSync(join(path, f), 'utf8')).join('\n\n') || `Licence: ${p.license}`)
}
const MIT = readFileSync('LICENSE', 'utf8').split('\n').slice(4).join('\n')
out += part('llama.cpp and ggml (MIT)', `Copyright (c) 2023-2026 The ggml authors\n\n${MIT}`)
out += part('GCC runtime libraries (GPL-3.0 with GCC Runtime Library Exception)', 'transcribe.dll, lecturiend-helper.exe and lecturiend-translate.exe are built with MinGW-w64 and contain parts of libgcc and libstdc++.\nThe exception allows this without conditions on the program itself: https://www.gnu.org/licenses/gcc-exception-3.1.html')
// The sherpa-onnx package names its licence (Apache-2.0, full text under pdfjs-dist) but not that of the runtime inside.
out += part('ONNX Runtime, part of sherpa-onnx (MIT)', `Copyright (c) Microsoft Corporation\n\n${MIT}`)
if (existsSync('resources/llama/LICENSE-LLVM-OpenMP')) out += part('LLVM OpenMP runtime', readFileSync('resources/llama/LICENSE-LLVM-OpenMP', 'utf8'))
out += part('miniaudio by David Reid (public domain or MIT-0)', readFileSync('native/third_party/miniaudio.h', 'utf8').split('\n').slice(-48).join('\n').replace(/\*\//, ''))
out += part('stb_vorbis by Sean Barrett (public domain or MIT)', readFileSync('native/third_party/stb_vorbis.c', 'utf8').split('\n').slice(-40).join('\n').replace(/\*\//, ''))
out += part('Microsoft Visual C++ Runtime', 'msvcp140.dll, vcruntime140.dll and vcruntime140_1.dll are redistributed under the Microsoft Visual Studio licence terms.')
mkdirSync('resources/licenses', { recursive: true })
writeFileSync('resources/licenses/THIRD_PARTY_NOTICES.txt', out)
console.log(`notices: ${(out.length / 1024).toFixed(0)} KB`)
