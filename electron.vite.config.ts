import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

// Everything is bundled, so the installer ships no node_modules folder.
export default defineConfig({
  main: { build: { externalizeDeps: false, rollupOptions: { input: 'src/main/index.ts', external: ['electron'] } } },
  preload: {
    build: {
      externalizeDeps: false,
      // Sandboxed preload scripts must be CommonJS.
      rollupOptions: { input: 'src/preload/index.ts', external: ['electron'], output: { format: 'cjs', entryFileNames: 'index.cjs' } }
    }
  },
  renderer: { root: 'src/renderer', plugins: [react()], build: { rollupOptions: { input: 'src/renderer/index.html' } } }
})
