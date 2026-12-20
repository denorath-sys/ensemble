import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

/** Strict content policy in the built app. The dev server needs inline scripts, so it is build-only. */
const contentPolicy: Plugin = {
  name: 'ensemble-content-policy',
  apply: 'build',
  transformIndexHtml: () => [{
    tag: 'meta',
    attrs: {
      'http-equiv': 'Content-Security-Policy',
      content: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'"
    },
    injectTo: 'head-prepend'
  }]
}

export default defineConfig({
  main: {},
  preload: {
    build: {
      // A sandboxed preload script has to be CommonJS.
      rollupOptions: { output: { format: 'cjs', entryFileNames: 'index.cjs' } }
    }
  },
  renderer: { plugins: [react(), contentPolicy] }
})
