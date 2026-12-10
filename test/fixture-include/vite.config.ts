import { defineConfig } from 'vite'
import subfont from '../../dist/index.js'

// FIXTURE_MISSING adds a glob that matches no file.
export default defineConfig({
  // Not the default, the repository's node_modules/.vite, which the other fixtures use: the
  // plugin empties its folder in it, and vitest builds them at once.
  cacheDir: '.vite',
  // Keeps every subset a file, to inspect.
  build: { assetsInlineLimit: 0 },
  plugins: [
    subfont({
      scan: false,
      include: ['src/**/*.js', ...(process.env.FIXTURE_MISSING ? ['missing/**'] : [])],
      // No web font has the full-width comma.
      text: 'Xy，',
      fallback: true,
    }),
  ],
})
