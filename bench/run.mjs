// Bundles a benchmark on every invocation, so that it always exercises the current engine source.
// Usage: node bench/run.mjs [segments] <options>; without a name, the live benchmark run.ts is used.
import { existsSync } from 'node:fs'
import { build } from 'vite'
import { spawnSync } from 'node:child_process'
const [first, ...rest] = process.argv.slice(2)
const named = first && !first.startsWith('-') && existsSync(`bench/${first}.ts`)
const name = named ? first : 'run'
await build({
  configFile: false,
  logLevel: 'error',
  build: { ssr: `bench/${name}.ts`, outDir: 'out/bench', target: 'node22', emptyOutDir: false, rollupOptions: { external: ['transcribe-cpp'], output: { entryFileNames: `${name}.mjs` } } }
})
process.exit(spawnSync(process.execPath, [`out/bench/${name}.mjs`, ...(named ? rest : process.argv.slice(2))], { stdio: 'inherit' }).status ?? 1)
