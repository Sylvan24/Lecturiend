// Checks shared by the scripts that create downloadable packages.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'

export const sha256 = (d) => createHash('sha256').update(d).digest('hex')
export const list = (dir, base = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(join(dir, e.name), base) : [relative(base, join(dir, e.name)).replaceAll('\\', '/')])).sort()

/** Names of the libraries in the import tables of a Windows program: regular and delay-loaded. */
export function importsOf(path) {
  const b = readFileSync(path)
  const pe = b.readUInt32LE(0x3c)
  if (b.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error(`${path} is not a program`)
  if (b.readUInt16LE(pe + 4) !== 0x8664) throw new Error(`${path} is not built for x64`)
  const optional = pe + 24
  const sections = optional + b.readUInt16LE(pe + 20)
  const at = (rva) => {
    for (let i = 0; i < b.readUInt16LE(pe + 6); i++) {
      const s = sections + i * 40
      const start = b.readUInt32LE(s + 12)
      if (rva >= start && rva < start + Math.max(b.readUInt32LE(s + 8), b.readUInt32LE(s + 16))) return rva - start + b.readUInt32LE(s + 20)
    }
    throw new Error(`${path}: invalid address`)
  }
  const names = []
  for (const [directory, size, field] of [[1, 20, 12], [13, 32, 4]]) {
    const rva = b.readUInt32LE(optional + 112 + directory * 8)
    if (!rva) continue
    for (let p = at(rva); b.readUInt32LE(p + field); p += size) {
      const n = at(b.readUInt32LE(p + field))
      names.push(b.toString('latin1', n, b.indexOf(0, n)).toLowerCase())
    }
  }
  return names
}

/** Libraries that are part of every supported Windows version or supplied by the graphics driver. */
export const SYSTEM = /^(?:api-ms-win-.*|kernel32|user32|advapi32|shell32|ole32|oleaut32|ws2_32|crypt32|bcrypt|winhttp|msvcrt|ntdll|psapi|version|setupapi|cfgmgr32|dbghelp|ucrtbase|vulkan-1|iphlpapi|mswsock)\.dll$/
/** The Microsoft runtime. The application and the translation program load their own copies before any other library. */
export const RUNTIME = /^(?:vcruntime140(?:_1)?|msvcp140)\.dll$/
