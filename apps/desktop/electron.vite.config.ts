import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'
import type { Plugin } from 'vite'

/** Strict content policy in the built app. The dev server needs inline scripts, so it is build-only. */
// Frames: only previews are ever shown. guardPreview in main/preview.ts stops a page that wants to go elsewhere. If this
// policy did it, the page would be replaced by an error as soon as someone clicks a link in it.
const contentPolicy: Plugin = {
  name: 'ensemble-content-policy',
  apply: 'build',
  transformIndexHtml: () => [{
    tag: 'meta',
    attrs: {
      'http-equiv': 'Content-Security-Policy',
      content: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: preview:; media-src preview:; frame-src preview: https: http:; base-uri 'none'; form-action 'none'"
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
