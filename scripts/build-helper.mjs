// Compiles the native audio helper with gcc (MinGW-w64) or cl (Visual Studio).
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

mkdirSync('resources/bin', { recursive: true })
const src = 'native/lecturiend_helper.c'
const out = process.argv[2] ?? 'resources/bin/lecturiend-helper.exe'
const has = (c, a) => spawnSync(c, a, { stdio: 'ignore' }).error === undefined
if (has('gcc', ['--version'])) {
  execFileSync('gcc', ['-O2', '-s', '-static', '-Wall', '-o', out, src, '-lole32', '-lshell32', '-ldxgi', '-ldxguid', '-lpdh'], { stdio: 'inherit' })
} else if (has('cl', [])) {
  execFileSync('cl', ['/nologo', '/O2', '/MT', `/Fe${out}`, src, 'ole32.lib', 'shell32.lib', 'dxgi.lib', 'dxguid.lib', 'pdh.lib'], { stdio: 'inherit' })
} else throw new Error('A C compiler (gcc or cl) is required to build the audio helper')
console.log(`built ${out}`)
