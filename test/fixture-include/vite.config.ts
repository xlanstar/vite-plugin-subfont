import { defineConfig } from 'vite'
import subfont from '../../dist/index.js'

// FIXTURE_MISSING adds a glob that matches no file, FIXTURE_MISSING_FAMILY a family no
// @font-face rule has, which only fails once the app is built: in its own outDir, as the tests
// inspect dist.
export default defineConfig({
  // Not the default, the repository's node_modules/.vite, which the other fixtures use: the
  // plugin empties its folder in it, and vitest builds them at once.
  cacheDir: '.vite',
  // Keeps every subset a file, to inspect.
  build: {
    outDir: process.env.FIXTURE_MISSING_FAMILY ? 'dist-missing-family' : 'dist',
    assetsInlineLimit: 0,
  },
  plugins: [
    subfont({
      scan: false,
      include: [
        // The app's text, set in Inter only, at 400 to 600.
        { files: 'src/**/*.js', family: 'Inter Variable', weight: [400, 600] },
        // A heading, set in Source Serif 4 at 700. Family names match case-insensitively.
        { text: 'Serif', family: 'source serif 4 variable', weight: 700 },
        ...(process.env.FIXTURE_MISSING ? ['missing/**'] : []),
        ...(process.env.FIXTURE_MISSING_FAMILY ? [{ text: 'a', family: 'Nope' }] : []),
      ],
      // In every family, at every weight. No web font has the full-width comma.
      text: 'Ж，',
      fallback: true,
    }),
  ],
})
