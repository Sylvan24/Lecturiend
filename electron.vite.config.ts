import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'

const at = (p: string): string => resolve(import.meta.dirname, p)

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: { index: at('src/main/index.ts'), engine: at('src/engine/index.ts'), recorder: at('src/recorder/index.ts') },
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
    plugins: [react()],
    build: { rollupOptions: { input: { index: at('src/renderer/index.html'), overlay: at('src/renderer/overlay.html') } } }
  }
})
