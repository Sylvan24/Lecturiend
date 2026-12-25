// Downloads the pinned llama.cpp release into resources/llama and keeps only the required files.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const BUILD = 'b13665'
const SHA256 = 'c34fe372c6ff1917e379fdc6a6a1577e1fd833064efb4731f43ce807aa79ebd0'
const NAME = `llama-${BUILD}-bin-win-vulkan-x64.zip`
const out = resolve('resources/llama')
const cache = resolve('.dev/bin')
const stamp = join(out, 'BUILD')

if (existsSync(stamp) && readFileSync(stamp, 'utf8') === BUILD) {
  console.log(`llama.cpp ${BUILD} already present`)
  process.exit(0)
}
mkdirSync(cache, { recursive: true })
const zip = join(cache, NAME)
const ok = () => existsSync(zip) && createHash('sha256').update(readFileSync(zip)).digest('hex') === SHA256
if (!ok()) {
  console.log(`downloading ${NAME}`)
  const r = await fetch(`https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}/${NAME}`)
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  writeFileSync(zip, Buffer.from(await r.arrayBuffer()))
  if (!ok()) throw new Error('checksum mismatch')
}
const tmp = join(cache, 'llama-extract')
rmSync(tmp, { recursive: true, force: true })
mkdirSync(tmp, { recursive: true })
// bsdtar is part of Windows and supports ZIP archives.
execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xf', zip, '-C', tmp])
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
for (const f of readdirSync(tmp)) {
  const unused = f.endsWith('.exe')
    ? f !== 'llama-server.exe'
    : f.startsWith('ggml-rpc') || (/^llama-.*-impl\.dll$/.test(f) && f !== 'llama-server-impl.dll')
  if (!unused) copyFileSync(join(tmp, f), join(out, f))
}
rmSync(tmp, { recursive: true, force: true })
writeFileSync(stamp, BUILD)
console.log(`llama.cpp ${BUILD} ready in ${out}`)
