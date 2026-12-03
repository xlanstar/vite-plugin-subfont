import { defineConfig } from 'vite'
import subfont from '../../dist/index.js'

export default defineConfig({
  // Not the default, the repository's node_modules/.vite, which test/fixture uses: the plugin
  // empties its folder in it, and vitest builds both fixtures at once.
  cacheDir: '.vite',
  // Keeps every subset a file, to inspect.
  build: { assetsInlineLimit: 0 },
  plugins: [subfont()],
})
