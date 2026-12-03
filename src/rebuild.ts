// The build with the subsets, run in a new process by rebuild() in index.ts. It builds like
// `vite build` does, with the project's own Vite.
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { InlineConfig } from 'vite'

const [root, inlineConfig] = process.argv.slice(2)
const entry = createRequire(path.join(root, 'package.json')).resolve('vite')
const vite: typeof import('vite') = await import(pathToFileURL(entry).href)
const builder = await vite.createBuilder(JSON.parse(inlineConfig) as InlineConfig, null)
await builder.buildApp()
