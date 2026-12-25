import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const at = (p: string): string => resolve(import.meta.dirname, p)

/**
 * The development server injects inline scripts and uses a WebSocket. The production content security policy allows
 * neither.
 */
const strictPolicy = {
  name: 'strict-policy',
  apply: 'build' as const,
  transformIndexHtml: (html: string): string => {
    const strict = html.replace("connect-src 'self' ws://localhost:*; script-src 'self' 'unsafe-inline'", "connect-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'")
    if (strict === html) throw new Error('content security policy not found')
    return strict
  }
}

/**
 * Tests of the engine update use a local server and their own key. Both are compiled in, so that a published build
 * cannot be redirected by its environment. scripts/release-info.mjs rejects builds that contain them.
 */
const engineTest = process.env.LECTURIEND_ENGINE_TEST ? readFileSync(process.env.LECTURIEND_ENGINE_TEST, 'utf8') : 'null'

export default defineConfig({
  main: {
    define: { __ENGINE_TEST__: engineTest },
    build: {
      rollupOptions: {
        input: { index: at('src/main/index.ts'), engine: at('src/engine/index.ts'), recorder: at('src/recorder/index.ts'), probe: at('src/probe/index.ts') },
        output: { format: 'es', entryFileNames: '[name].js' }
      }
    }
  },
  preload: {
    build: {
      rollupOptions: { input: { index: at('src/preload/index.ts') }, output: { format: 'cjs', entryFileNames: '[name].cjs' } }
    }
  },
  renderer: {
    root: at('src/renderer'),
    plugins: [react(), strictPolicy],
    build: { rollupOptions: { input: { index: at('src/renderer/index.html'), overlay: at('src/renderer/overlay.html') } } }
  }
})
