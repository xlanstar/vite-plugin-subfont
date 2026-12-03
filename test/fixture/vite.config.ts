import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import subfont from '../../dist/index.js'

const page = (file: string) => fileURLToPath(new URL(file, import.meta.url))
const pages = [page('index.html'), page('about/index.html')]
const builder = !!process.env.FIXTURE_BUILDER
const watch = !!process.env.FIXTURE_WATCH

// FIXTURE_BASELINE builds without the plugin, to compare against. FIXTURE_BUILDER builds with
// Vite's builder, which resolves the config again per environment, and a server environment.
// FIXTURE_WATCH is for `vite build --watch`.
export default defineConfig({
  // Not the default, which the plain build uses: the plugin empties its folder in it, and vitest
  // builds both at once.
  cacheDir: builder ? '.vite-builder' : watch ? '.vite-watch' : undefined,
  build: {
    outDir: process.env.FIXTURE_BASELINE
      ? 'dist-baseline'
      : builder
        ? 'dist-builder'
        : watch
          ? 'dist-watch'
          : 'dist',
    // Keeps every subset a file, to inspect.
    assetsInlineLimit: 0,
    rollupOptions: { input: builder ? undefined : pages },
  },
  ...(builder && {
    builder: {},
    environments: {
      client: { build: { rollupOptions: { input: pages } } },
      ssr: { build: { outDir: 'dist-builder-ssr', rollupOptions: { input: page('main.js') } } },
    },
  }),
  plugins: process.env.FIXTURE_BASELINE ? [] : [subfont({ click: '[aria-expanded]' })],
})
