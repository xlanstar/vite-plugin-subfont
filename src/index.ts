import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { InlineConfig, Plugin, ResolvedConfig } from 'vite'
import { scan } from './scan.js'
import { subset } from './subset.js'

// Shrinks each font Vite emits to the characters, weights and optical sizes the pages render
// them at. After the build, Chromium loads every HTML page at each breakpoint and records the
// text it draws, then the app builds again with the subsets in place of the originals, so Vite
// names them by content and every reference follows.

export interface SubfontOptions {
  /**
   * CSS selector of elements clicked one at a time at every width, so the text they reveal
   * (tabs, menus, disclosures) is kept too. For example `'[role="tab"], [aria-expanded]'`.
   */
  click?: string
}

/**
 * Set for the build with the subsets: original font path → its subset, as JSON. Not prefixed
 * with VITE_, which Vite exposes to client code.
 */
const env = 'SUBFONT_SUBSETS'
const fontRE = /\.(woff2?|ttf|otf)$/

export function subfont(options: SubfontOptions = {}): Plugin {
  const subsets = process.env[env] && (JSON.parse(process.env[env]) as Record<string, string>)
  /** Emitted font (relative to the base, like `assets/…`) → its source paths. */
  const sources = new Map<string, string[]>()
  /** Whether generateBundle ran for a client build, which then reaches buildApp. */
  let sawClient = false

  return {
    name: 'vite-plugin-subfont',
    apply: 'build',
    enforce: 'post',
    // With a builder, each environment resolves the config again, with new instances of the
    // plugins but shared ones: the fonts the client build records must reach buildApp.
    sharedDuringBuild: true,
    config() {
      if (!subsets) return
      // CSS url()s only go through aliases, not plugin resolveId hooks.
      const alias = Object.entries(subsets).map(([source, subset]) => ({
        find: new RegExp(`^(?:[^?]*/)?${escapeRegExp(path.basename(source))}(\\?.*)?$`),
        replacement: `${subset}$1`,
      }))
      return { resolve: { alias } }
    },
    generateBundle(_, bundle) {
      const { config } = this.environment
      if (config.consumer !== 'client') return
      sawClient = true
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset' || !fontRE.test(file.fileName)) continue
        // Fonts a plugin emits without a source file can't be swapped.
        if (!file.originalFileNames.length) continue
        // Identical files are emitted once, from all their paths, in no set order: sorted, as the
        // subset is named after the first.
        const paths = file.originalFileNames.map((name) => path.resolve(config.root, name)).sort()
        for (const source of paths) {
          if (subsets && source in subsets) this.error(`${source} was not replaced by its subset`)
        }
        sources.set(file.fileName, paths)
      }
    },
    buildApp: {
      order: 'post',
      async handler(builder) {
        if (subsets) return
        // Not configResolved's: shared, the plugin gets each environment's config there.
        const { config } = builder
        const environments = Object.values(builder.environments)
        // A watch build returns before its first bundle and never finishes, nor would the build
        // with the subsets.
        if (
          config.build.watch ||
          environments.some((environment) => environment.config.build.watch)
        ) {
          config.logger.warn('vite-plugin-subfont: skipped in watch mode')
          return
        }
        const inlineConfig = rebuildConfig(config)
        // Unless a framework's builder.buildApp built them, Vite builds every environment after
        // the post hooks; build them now, the way it would.
        if (environments.every((environment) => !environment.isBuilt)) {
          for (const environment of environments) await builder.build(environment)
        }
        const client =
          builder.environments.client ??
          environments.find((environment) => environment.config.consumer === 'client')
        if (!client) return
        if (client.isBuilt && !sawClient) {
          config.logger.warn(
            `vite-plugin-subfont: no font was subset, as the ${client.name} build didn't share this instance of the plugin`,
          )
          return
        }
        const outDir = path.resolve(config.root, client.config.build.outDir)
        const { faces, texts } = await scan(outDir, client.config.base, options.click)
        const dir = path.join(config.cacheDir, 'vite-plugin-subfont')
        await fs.rm(dir, { recursive: true, force: true })
        await fs.mkdir(dir, { recursive: true })
        const results = await subset(faces, texts, sources, dir, (message) =>
          config.logger.warn(message),
        )
        if (!results.length) return

        const swaps = Object.fromEntries(
          results.flatMap((r) => r.sources.map((source) => [source, r.subset])),
        )
        await rebuild(config.root, inlineConfig, swaps)
        config.logger.info('vite-plugin-subfont:')
        for (const r of results) config.logger.info(r.summary)
      },
    },
  }
}

export default subfont

/** The inline config of the build with the subsets: the same as this build's, from the same file. */
function rebuildConfig(config: ResolvedConfig): InlineConfig {
  if (!config.configFile) {
    throw new Error(
      'vite-plugin-subfont needs a Vite config file: it builds again in a new process, which loads the plugins from it.',
    )
  }
  assertPlainData(config.inlineConfig, 'inlineConfig')
  return {
    ...config.inlineConfig,
    // `vite build --watch` passes it there; the build with the subsets must finish.
    build: { ...config.inlineConfig.build, watch: undefined },
    configFile: config.configFile,
    mode: config.mode,
    logLevel:
      config.logLevel === 'error' || config.logLevel === 'silent' ? config.logLevel : 'warn',
  }
}

/**
 * Builds again in a new process: building here again would reuse modules Node cached, like the
 * server bundle a prerender imports. The child creates the builder the way `vite build` does,
 * without the CLI's build lock this build holds.
 */
async function rebuild(root: string, inlineConfig: InlineConfig, subsets: Record<string, string>) {
  const script = fileURLToPath(new URL('./rebuild.js', import.meta.url))
  const child = spawn(process.execPath, [script, root, JSON.stringify(inlineConfig)], {
    env: { ...process.env, [env]: JSON.stringify(subsets) },
    stdio: 'inherit',
  })
  const [code] = await once(child, 'close')
  if (code !== 0)
    throw new Error(`vite-plugin-subfont: the build with the subsets exited with ${code}`)
}

/** The inline config reaches the new process as JSON, so it can only hold plain data. */
function assertPlainData(value: unknown, at: string) {
  if (value === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof value)) return
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertPlainData(item, `${at}[${i}]`))
    return
  }
  const proto = typeof value === 'object' && Object.getPrototypeOf(value)
  if (proto === Object.prototype || proto === null) {
    for (const [key, item] of Object.entries(value as object)) assertPlainData(item, `${at}.${key}`)
    return
  }
  throw new Error(
    `vite-plugin-subfont builds again in a new process, which cannot receive \`${at}\` (not plain data). Move it to the config file.`,
  )
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
