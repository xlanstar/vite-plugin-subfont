import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import subfont from '../../dist/index.js'

const page = (file: string) => fileURLToPath(new URL(file, import.meta.url))

// FIXTURE_BASELINE builds without the plugin, to compare against.
export default defineConfig({
  build: {
    outDir: process.env.FIXTURE_BASELINE ? 'dist-baseline' : 'dist',
    // Keeps every subset a file, to inspect.
    assetsInlineLimit: 0,
    rollupOptions: { input: [page('index.html'), page('about/index.html')] },
  },
  plugins: process.env.FIXTURE_BASELINE ? [] : [subfont({ click: '[aria-expanded]' })],
})
