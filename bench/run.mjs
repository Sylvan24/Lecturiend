// Bundles run.ts on every invocation so that the benchmark always exercises the current engine source.
import { build } from 'vite'
import { spawnSync } from 'node:child_process'
await build({
  configFile: false,
  logLevel: 'error',
  build: { ssr: 'bench/run.ts', outDir: 'out/bench', target: 'node22', emptyOutDir: false, rollupOptions: { external: ['transcribe-cpp'], output: { entryFileNames: 'run.mjs' } } }
})
process.exit(spawnSync(process.execPath, ['out/bench/run.mjs', ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1)
