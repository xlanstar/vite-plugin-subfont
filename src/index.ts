import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { InlineConfig, Plugin, ResolvedConfig } from 'vite'
import { parseCSS } from './css.js'
import { type IncludedText, type IncludeEntry, includeEntries, readIncludes } from './include.js'
import { type Face, type PageGroup, scan } from './scan.js'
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
  /**
   * Globs, relative to Vite's `root`, of files whose characters are kept in every font that has
   * them, at every weight and axis value: text the pages only show at runtime, like translations
   * or a date library's locale. Each glob (but `!` ones) must match a file. An entry can name the
   * families and weights its files and text are drawn in instead.
   */
  include?: string | IncludeEntry | (string | IncludeEntry)[]
  /** Characters kept like those of `include`'s files, such as what `Intl` formatting outputs. */
  text?: string
  /**
   * Whether to load the pages in Chromium and keep the text they draw (default `true`). With
   * `false`, Playwright isn't needed: the fonts keep the characters of `include` and `text` only,
   * in every @font-face rule of the built CSS.
   */
  scan?: boolean
  /**
   * Keeps each subset font's original too, as a fallback that browsers only download for the
   * characters it has and the subset lacks, like text users type.
   */
  fallback?: boolean
}

/**
 * Set for the build with the subsets: original font path → its subset, whether to drop its
 * @font-face rules, and the original's characters when it stays as a fallback, as JSON. Not
 * prefixed with VITE_, which Vite exposes to client code.
 */
const env = 'SUBFONT_SUBSETS'
interface Swap {
  subset: string
  drop: boolean
  /** The original's characters, as ranges: it is kept as a fallback. */
  fallback?: [number, number][]
}
type Swaps = Record<string, Swap>
const fontRE = /\.(woff2?|ttf|otf)$/i
/** The modules vite:css compiles. */
const cssRE = /\.(css|less|sass|scss|styl|stylus|pcss|postcss|sss)(?:$|\?)/

export function subfont(options: SubfontOptions = {}): Plugin[] {
  const subsets = process.env[env] && (JSON.parse(process.env[env]) as Swaps)
  const include = includeEntries(options.include, options.text)
  const scanPages = options.scan ?? true
  if (!scanPages && !include.length) {
    throw new Error(
      'vite-plugin-subfont: with `scan: false`, the fonts keep the characters of `include` and `text` only: set either.',
    )
  }
  /** Emitted font (relative to the base, like `assets/…`) → its source paths. */
  const sources = new Map<string, string[]>()
  /** Every font the client build emits, with or without a source. */
  const emitted = new Set<string>()
  /** Whether generateBundle ran for a client build, which then reaches buildApp. */
  let sawClient = false
  const rewritten = Object.entries(subsets || {}).filter(([, swap]) => swap.drop || swap.fallback)

  const plugin: Plugin = {
    name: 'vite-plugin-subfont',
    apply: 'build',
    enforce: 'post',
    // With a builder, each environment resolves the config again, with new instances of the
    // plugins but shared ones: the fonts the client build records must reach buildApp.
    sharedDuringBuild: true,
    config() {
      if (!subsets) return
      // CSS url()s only go through aliases, not plugin resolveId hooks.
      const alias = Object.entries(subsets).map(([source, { subset, drop, fallback }]) => ({
        find: new RegExp(`^(?:[^?]*/)?${escapeRegExp(path.basename(source))}(\\?.*)?$`),
        // Inlined, for rewriteFaces to find.
        replacement: drop || fallback ? `${subset}?inline` : `${subset}$1`,
      }))
      return { resolve: { alias } }
    },
    generateBundle(_, bundle) {
      const { config } = this.environment
      if (config.consumer !== 'client') return
      sawClient = true
      for (const file of Object.values(bundle)) {
        if (file.type !== 'asset' || !fontRE.test(file.fileName)) continue
        emitted.add(file.fileName)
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
        const warn = (message: string) => config.logger.warn(message)
        const info = (message: string) => config.logger.info(message)
        const extra = await readIncludes(config.root, include, warn)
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
        const { base } = client.config
        const groups: PageGroup[] = scanPages ? await scan(outDir, base, options.click) : []
        // Without characters to keep in every face, the build's CSS needn't be read.
        const css = extra.chars
          ? await parseCSS(config.root, outDir, base)
          : { faces: [], features: [] }
        // Once each: the groups of pages share most of them.
        const allFaces = [...groups.flatMap((group) => group.faces), ...css.faces]
        const faces = [...new Map(allFaces.map((face) => [JSON.stringify(face), face])).values()]
        checkFamilies(extra.texts, faces)
        warnUnbuilt(faces, emitted, warn)
        const dir = path.join(config.cacheDir, 'vite-plugin-subfont')
        await fs.rm(dir, { recursive: true, force: true })
        await fs.mkdir(dir, { recursive: true })
        const results = await subset({
          groups,
          extra: { texts: extra.texts, faces, features: css.features },
          sources,
          outDir,
          dir,
          fallback: !!options.fallback,
          warn,
          info,
        })
        if (!results.length) return

        const swaps: Swaps = Object.fromEntries(
          results.flatMap((r) =>
            r.sources.map((source) => [
              source,
              { subset: r.subset, drop: r.drop, ...(options.fallback && { fallback: r.ranges }) },
            ]),
          ),
        )
        await rebuild(config.root, inlineConfig, swaps)
        info('vite-plugin-subfont:')
        if (extra.chars) {
          info(`  include and text: ${extra.files} files, ${extra.chars} distinct characters`)
        }
        for (const r of results) info(r.summary)
        if (options.fallback) info('  (each original is kept as a fallback)')
      },
    },
  }
  return rewritten.length ? [plugin, rewriteFaces(rewritten)] : [plugin]
}

export default subfont
export type { IncludeEntry }

/** Fails on a family of `include` no @font-face rule has, whose characters would be lost. */
function checkFamilies(texts: IncludedText[], faces: Face[]) {
  const known = new Set(faces.map((face) => face.family.toLowerCase()))
  const missing = [...new Set(texts.flatMap(({ families = [] }) => families))].filter(
    (family) => !known.has(family.toLowerCase()),
  )
  if (missing.length) {
    const families = missing.map((family) => `"${family}"`).join(', ')
    throw new Error(
      `vite-plugin-subfont: no @font-face rule has the font-family ${families} of \`include\``,
    )
  }
}

/**
 * Warns of faces whose fonts Vite doesn't build, as in public/, without a unicode-range: left
 * whole, they are downloaded for any character the faces before them lack.
 */
function warnUnbuilt(faces: Face[], emitted: Set<string>, warn: (message: string) => void) {
  const warned = new Set<string>()
  for (const { url, family, unicodeRange } of faces) {
    if (emitted.has(url) || warned.has(url) || url.startsWith('data:')) continue
    if (unicodeRange && !/^U\+0*-10FFFF$/i.test(unicodeRange.trim())) continue
    warned.add(url)
    warn(
      `vite-plugin-subfont: ${url} ("${family}") is not built by Vite, so it is left whole, and has no unicode-range, ` +
        'so browsers download all of it for any character the fonts before it lack. ' +
        'See "Fonts in public/" in the README.',
    )
  }
}

/**
 * Rewrites the @font-face rules whose first url() is a subset the alias inlines: those of a
 * dropped font are removed, and those of a font kept as a fallback get a copy before them, of
 * the original under the characters it has, which browsers try after the subset. Not enforced
 * 'post' like the main plugin: it must see the CSS after vite:css has inlined its @imports and
 * resolved its url()s, and before vite:css-post takes it.
 */
function rewriteFaces(swaps: [source: string, Swap][]): Plugin {
  interface Entry extends Swap {
    source: string
    /** The subset in base64, as its data URL ends. */
    marker: string
    buffer: Buffer
  }
  let entries: Entry[] = []
  /** Per environment, the reference of each font emitted. */
  const references = new WeakMap<object, Map<string, string>>()
  return {
    name: 'vite-plugin-subfont:rewrite-faces',
    apply: 'build',
    async buildStart() {
      entries = await Promise.all(
        swaps.map(async ([source, swap]) => {
          const buffer = await fs.readFile(swap.subset)
          return { ...swap, source, buffer, marker: buffer.toString('base64') }
        }),
      )
    },
    async transform(code, id) {
      if (!cssRE.test(id)) return
      const found = entries.filter((entry) => code.includes(entry.marker))
      if (!found.length) return
      const { environment } = this
      // Fonts are only emitted for the client.
      const emit = environment.config.consumer === 'client'
      const refs = references.get(environment) ?? new Map<string, string>()
      references.set(environment, refs)
      /** A url() Vite replaces with the emitted file's URL. */
      const url = async (file: string, source?: Buffer) => {
        let ref = refs.get(file)
        if (!ref) {
          ref = this.emitFile({
            type: 'asset',
            name: path.basename(file),
            source: source ?? (await fs.readFile(file)),
          })
          refs.set(file, ref)
        }
        return `url(__VITE_ASSET__${ref}__)`
      }
      const rules = [...code.matchAll(/@font-face\s*\{[^{}]*\}/g)]
      let css = ''
      let last = 0
      for (const { 0: rule, index } of rules) {
        const first = /url\(\s*(["']?)([^"')]+)\1\s*\)/.exec(rule)
        const entry = first && found.find((entry) => first[2].endsWith(entry.marker))
        if (!entry) continue
        let replacement = entry.drop ? '' : rule
        if (entry.fallback && emit) {
          // Fonts no rule uses aren't emitted.
          const unicodeRange = fallbackRange(rule, entry.fallback)
          const full = unicodeRange
            ? swapURL(withRange(rule, unicodeRange), first[0], await url(entry.source))
            : ''
          if (!entry.drop && !inlined(environment.config.build.assetsInlineLimit, entry)) {
            replacement = swapURL(rule, first[0], await url(entry.subset, entry.buffer))
          }
          replacement = full + replacement
        }
        css += code.slice(last, index) + replacement
        last = index + rule.length
      }
      css += code.slice(last)
      // vite:css-post drops the CSS's map in builds.
      return { code: css, map: { mappings: '' } }
    },
  }
}

/** Replaces a url() in a rule; `$` in references isn't a replacement pattern. */
const swapURL = (rule: string, from: string, to: string) => rule.replace(from, () => to)

/** Whether Vite would inline the subset, under `build.assetsInlineLimit`. */
function inlined(
  limit: number | ((file: string, content: Buffer) => boolean | undefined),
  { subset, buffer }: { subset: string; buffer: Buffer },
) {
  return (
    (typeof limit === 'function' ? limit(subset, buffer) : undefined) ??
    buffer.length < (typeof limit === 'number' ? limit : 4096)
  )
}

const unicodeRangeRE = /unicode-range\s*:\s*([^;}]+)/i

/**
 * The unicode-range of a fallback's rule: the original's characters, within the rule's own, so
 * browsers only download it for characters it has. Empty when it has none of them.
 */
function fallbackRange(rule: string, chars: [number, number][]) {
  const declared = unicodeRangeRE.exec(rule)
  const within = declared
    ? merge(
        [...declared[1].matchAll(/U\+([\da-f?]+)(?:-([\da-f]+))?/gi)].map(([, from, to]) => [
          parseInt(from.replaceAll('?', '0'), 16),
          parseInt((to ?? from).replaceAll('?', 'f'), 16),
        ]),
      )
    : [[0, 0x10ffff] as [number, number]]
  const ranges: [number, number][] = []
  for (const [from, to] of chars) {
    for (const [min, max] of within) {
      if (from <= max && min <= to) ranges.push([Math.max(from, min), Math.min(to, max)])
    }
  }
  const hex = (n: number) => n.toString(16).toUpperCase()
  return merge(ranges)
    .map(([from, to]) => (from === to ? `U+${hex(from)}` : `U+${hex(from)}-${hex(to)}`))
    .join(',')
}

/** A rule with another unicode-range. */
const withRange = (rule: string, range: string) =>
  unicodeRangeRE.test(rule)
    ? rule.replace(unicodeRangeRE, `unicode-range:${range}`)
    : rule.replace(/;?\s*\}$/, `;unicode-range:${range}}`)

/** Sorted, merged ranges. */
function merge(ranges: [number, number][] | number[][]) {
  const merged: [number, number][] = []
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to)
    else merged.push([from, to])
  }
  return merged
}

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
async function rebuild(root: string, inlineConfig: InlineConfig, subsets: Swaps) {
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
