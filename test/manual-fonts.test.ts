import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify, stripVTControlCharacters } from 'node:util'
import { convert } from 'fontverter'
import * as hb from 'harfbuzzjs'
import { chromium } from 'playwright'
import subsetFont from 'subset-font'
import { beforeAll, describe, expect, test } from 'vitest'
import { resolveFile } from '../dist/scan.js'

// Builds test/fixture-manual, whose own CSS declares @font-face rules for font files in its
// source tree: one per format the plugin subsets, then edge cases. The fonts are generated here
// from the OFL fonts in devDependencies, so no font file is committed.

const fixture = fileURLToPath(new URL('fixture-manual/', import.meta.url))
const require = createRequire(import.meta.url)
const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js')

const fontsource = (file: string) =>
  fs.readFile(require.resolve(`@fontsource-variable/${file}.woff2`))
const sfnt = async (buffer: Buffer) => new hb.Face(new hb.Blob(await convert(buffer, 'sfnt')))

/** A static font: the variable font pinned at `axes`, with all its characters. */
async function instance(buffer: Buffer, axes: Record<string, number>) {
  const text = String.fromCodePoint(...(await sfnt(buffer)).collectUnicodes())
  return subsetFont(buffer, text, { variationAxes: axes })
}

/**
 * The fixture's font files (relative to it) and their contents. Vite emits identical files once,
 * so each differs, but for the same-* and twin pairs that test it.
 */
async function generate(): Promise<Record<string, Buffer>> {
  const inter = await fontsource('inter/files/inter-latin-wght-normal')
  const serif = await fontsource('source-serif-4/files/source-serif-4-latin-opsz-normal')
  const interOpsz = await fontsource('inter/files/inter-latin-opsz-normal')
  const same = await fontsource('inter/files/inter-latin-opsz-italic')
  return {
    // Inter, wght 100–900.
    'fonts/manual.ttf': await convert(inter, 'truetype'),
    // Source Serif 4, wght 200–900 and opsz 8–60. node_modules has no CFF-flavoured ('OTTO')
    // font to build it from, so it is TrueType outlines named .otf; the plugin, HarfBuzz and
    // Chromium go by the contents, not the extension.
    'fonts/manual.otf': await convert(serif, 'truetype'),
    'fonts/manual.woff': await convert(await instance(inter, { wght: 400 }), 'woff'),
    'fonts/manual.woff2': await fontsource('source-serif-4/files/source-serif-4-latin-wght-normal'),
    'fonts/fallback.woff2': interOpsz,
    'fonts/fallback.ttf': await convert(interOpsz, 'truetype'),
    'public/fonts/public.woff2': inter,
    'fonts/a/dup.woff2': await fontsource('inter/files/inter-latin-wght-italic'),
    'fonts/b/dup.woff2': await fontsource('source-serif-4/files/source-serif-4-latin-wght-italic'),
    'fonts/query.woff2': await fontsource('source-serif-4/files/source-serif-4-latin-opsz-italic'),
    'fonts/same-a.woff2': same,
    'fonts/same-b.woff2': same,
    'fonts/a/twin.woff2': serif,
    'fonts/b/twin.woff2': serif,
    // empty and heavy are Cyrillic only, under a unicode-range of Latin letters.
    'fonts/empty-fill.woff': await convert(inter, 'woff'),
    'fonts/empty.woff2': await fontsource('inter/files/inter-cyrillic-wght-normal'),
    'fonts/heavy-fill.woff': await convert(serif, 'woff'),
    'fonts/heavy.woff2': await fontsource(
      'source-serif-4/files/source-serif-4-cyrillic-wght-normal',
    ),
  }
}

/** Per format: its file, signature, the texts drawn with it, and its axes [min, max] before and after. */
const formats = [
  {
    file: 'manual.ttf',
    signature: '\x00\x01\x00\x00',
    texts: ['Truetype ', 'Bold'],
    sourceAxes: { wght: [100, 900] },
    // Text 400, <b> 700.
    axes: { wght: [400, 700] },
    summary: '12 chars, wght 400–700',
  },
  {
    // TrueType outlines, see generate(); a CFF font would stay 'OTTO', as hb-subset keeps the
    // outline format and subset-font writes the format it was given.
    file: 'manual.otf',
    signature: '\x00\x01\x00\x00',
    texts: ['Opentype', 'Small otf'],
    sourceAxes: { wght: [200, 900], opsz: [8, 60] },
    // h1 600 at 40px, p 400 at 16px.
    axes: { wght: [400, 600], opsz: [16, 40] },
    summary: '13 chars, wght 400–600, opsz 16–40',
  },
  {
    // Static from the start.
    file: 'manual.woff',
    signature: 'wOFF',
    // And 'Heavy', which falls back to it.
    texts: ['Woff static', 'Heavy'],
    sourceAxes: {},
    axes: {},
    summary: '13 chars',
  },
  {
    // Drawn at a single weight, so wght is pinned and the subset is static.
    file: 'manual.woff2',
    signature: 'wOF2',
    texts: ['Woff2 pinned'],
    sourceAxes: { wght: [200, 900] },
    axes: {},
    summary: '10 chars, wght 500',
  },
]

/** Fonts in dist/assets by name without the hash: `manual.ttf` → [`manual-Ab12Cd34.ttf`]. */
const byName = (files: string[]) => {
  const names = new Map<string, string[]>()
  for (const file of files) {
    const match = /^(.+)-[\w-]{8}(\.(?:woff2?|ttf|otf))$/.exec(file)
    if (!match) continue
    const name = match[1] + match[2]
    names.set(name, [...(names.get(name) ?? []), file])
  }
  return names
}

const signature = (buffer: Buffer) => buffer.toString('latin1', 0, 4)
const sorted = (face: hb.Face) =>
  [...face.collectUnicodes()].map((cp) => String.fromCodePoint(cp)).sort()
const axes = (face: hb.Face) =>
  Object.fromEntries(
    Object.entries(face.getAxisInfos()).map(([tag, { min, max }]) => [tag, [min, max]]),
  )

let sources: Record<string, Buffer>
/** Both streams of the build: Vite logs warnings to stderr. */
let output: string
/** The first build's fonts, listed in its report, by name. */
let original: Map<string, string[]>
/** The fonts the build with the subsets emitted, by name. */
let emitted: Map<string, string[]>

const read = (file: string) => fs.readFile(path.join(fixture, 'dist/assets', file))
const css = async () => {
  const [file] = (await fs.readdir(path.join(fixture, 'dist/assets'))).filter((file) =>
    file.endsWith('.css'),
  )
  return (await read(file)).toString()
}

beforeAll(async () => {
  for (const dir of ['dist', 'fonts', 'public']) {
    await fs.rm(path.join(fixture, dir), { recursive: true, force: true })
  }
  sources = await generate()
  for (const [file, buffer] of Object.entries(sources)) {
    await fs.mkdir(path.dirname(path.join(fixture, file)), { recursive: true })
    await fs.writeFile(path.join(fixture, file), buffer)
  }
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [vite, 'build'], {
    cwd: fixture,
  })
  output = stripVTControlCharacters(stdout + stderr)
  // The build with the subsets logs warnings only, so the files listed are the first build's.
  original = byName([...output.matchAll(/dist\/assets\/(\S+)/g)].map(([, file]) => file))
  emitted = byName(await fs.readdir(path.join(fixture, 'dist/assets')))
})

describe('manually declared fonts', () => {
  test.for(formats)('logs a report for $file', ({ file, summary }) => {
    expect(output).toMatch(new RegExp(`${file.replace('.', '\\.')} .* → .*\\(${summary}\\)`))
  })

  test.for(formats)(
    'replaces $file with a smaller one of the same format, under a new name',
    async ({ file, signature: expected }) => {
      const source = sources[`fonts/${file}`]
      expect(signature(source)).toBe(expected)
      expect(original.get(file)).toHaveLength(1)
      expect(emitted.get(file)).toHaveLength(1)
      expect(emitted.get(file)).not.toEqual(original.get(file))
      const subset = await read(emitted.get(file)![0])
      expect(subset.length).toBeLessThan(source.length / 4)
      expect(signature(subset)).toBe(expected)
    },
  )

  test.for(formats)('keeps exactly the characters drawn with $file', async ({ file, texts }) => {
    const face = await sfnt(await read(emitted.get(file)![0]))
    expect(sorted(face)).toEqual([...new Set(texts.join(''))].sort())
  })

  test.for(formats)(
    'narrows the axes of $file to the values drawn',
    async ({ file, sourceAxes, axes: expected }) => {
      expect(axes(await sfnt(sources[`fonts/${file}`]))).toEqual(sourceAxes)
      expect(axes(await sfnt(await read(emitted.get(file)![0])))).toEqual(expected)
    },
  )

  test('subsets only the first url() of a src list, and leaves the fallbacks after it', async () => {
    const [woff2] = emitted.get('fallback.woff2')!
    expect(woff2).not.toBe(original.get('fallback.woff2')![0])
    expect(sorted(await sfnt(await read(woff2)))).toEqual([...new Set('Fallback')].sort())
    // Emitted as it was: the same name and bytes.
    expect(emitted.get('fallback.ttf')).toEqual(original.get('fallback.ttf'))
    expect(await read(emitted.get('fallback.ttf')![0])).toEqual(sources['fonts/fallback.ttf'])
    expect(output).not.toMatch(/fallback\.ttf .* → /)
  })

  test('leaves the fonts in public/ alone, and warns of those without a unicode-range', async () => {
    expect(await fs.readFile(path.join(fixture, 'dist/fonts/public.woff2'))).toEqual(
      sources['public/fonts/public.woff2'],
    )
    expect(await css()).toContain('url(/fonts/public.woff2)')
    expect(output).not.toMatch(/public\.woff2 .* → /)
    expect(output).toContain(
      'vite-plugin-subfont: fonts/public.woff2 ("Public") is not built by Vite, so it is left whole, and has no unicode-range',
    )
    // Fonts with a unicode-range, or that Vite builds, aren't warned of.
    expect(output.match(/is not built by Vite/g)).toHaveLength(1)
  })

  test('keeps two fonts with the same file name whole, with a warning', async () => {
    const files = original.get('dup.woff2')!
    expect(files).toHaveLength(2)
    for (const file of files) {
      expect(output).toContain(
        `vite-plugin-subfont: kept assets/${file} whole, as another font is also named dup.woff2`,
      )
    }
    expect([...emitted.get('dup.woff2')!].sort()).toEqual([...files].sort())
    const contents = await Promise.all(files.map(read))
    expect(contents).toEqual(
      expect.arrayContaining([sources['fonts/a/dup.woff2'], sources['fonts/b/dup.woff2']]),
    )
  })

  test('subsets a font whose url has a query string, and keeps the query', async () => {
    const [file] = emitted.get('query.woff2')!
    expect(file).not.toBe(original.get('query.woff2')![0])
    expect(sorted(await sfnt(await read(file)))).toEqual([...new Set('Query')].sort())
    expect(await css()).toContain(`url(/assets/${file}?v=1)`)
  })

  test.for([
    { names: ['same-a.woff2', 'same-b.woff2'], texts: ['Same A', 'Same B'] },
    { names: ['twin.woff2'], texts: ['Twin A', 'Twin B'] },
  ])(
    'subsets identical fonts at $names once, to the characters of both',
    async ({ names, texts }) => {
      // Named after the first path, whichever order Rolldown lists them in.
      expect(emitted.get(names[0])).toHaveLength(1)
      const [before, ...rest] = names.flatMap((name) => original.get(name) ?? [])
      expect(before).toBeDefined()
      expect(rest).toEqual([])
      const [file, ...others] = names.flatMap((name) => emitted.get(name) ?? [])
      expect(others).toEqual([])
      expect(file).not.toBe(before)
      expect(sorted(await sfnt(await read(file)))).toEqual([...new Set(texts.join(''))].sort())
      for (const name of names) expect(output).not.toContain(`also named ${name}`)
      // Every reference follows the subset, none the original.
      const dist = path.join(fixture, 'dist')
      for (const entry of await fs.readdir(dist, { recursive: true })) {
        if (!/\.(html|css|js)$/.test(entry)) continue
        expect(await fs.readFile(path.join(dist, entry), 'utf8')).not.toContain(before)
      }
    },
  )

  test('drops a font that draws no character, with its @font-face rule', async () => {
    expect(output).toMatch(/ empty\.woff2 .* → @font-face removed {2}\(0 chars\)/)
    expect(original.get('empty.woff2')).toHaveLength(1)
    expect(emitted.get('empty.woff2')).toBeUndefined()
    const rules = (await css()).match(/@font-face\s*\{[^}]*\}/g)!
    const empty = rules.filter((rule) => rule.includes('Empty'))
    expect(empty).toHaveLength(1)
    expect(empty[0]).toContain(`/assets/${emitted.get('empty-fill.woff')![0]}`)
    expect(await css()).not.toContain('data:')
    // The rule left draws the text.
    const [fill] = emitted.get('empty-fill.woff')!
    expect(fill).not.toBe(original.get('empty-fill.woff')![0])
    expect(sorted(await sfnt(await read(fill)))).toEqual([...new Set('Empty')].sort())
  })

  test('keeps a font that draws no character when its family would draw the text without it', async () => {
    expect(output).toMatch(/ heavy\.woff2 .* → .*\(0 chars\)/)
    const [heavy] = emitted.get('heavy.woff2')!
    expect(heavy).not.toBe(original.get('heavy.woff2')![0])
    const rules = (await css()).match(/@font-face\s*\{[^}]*\}/g)!
    expect(rules.filter((rule) => rule.includes('Heavy'))).toHaveLength(2)
    // Never downloaded: no other weight is drawn.
    expect(emitted.get('heavy-fill.woff')).toEqual(original.get('heavy-fill.woff'))
    expect(output).not.toMatch(/heavy-fill\.woff .* → /)
  })

  test('Chromium draws every text with its web font', async () => {
    // The family each text's font file names, so a text drawn with another's file fails.
    const families: Record<string, string> = {
      Truetype: 'Inter',
      Bold: 'Inter',
      Opentype: 'Source Serif 4',
      'Small otf': 'Source Serif 4',
      'Woff static': 'Inter',
      'Woff2 pinned': 'Source Serif 4',
      Fallback: 'Inter',
      Public: 'Inter',
      'Dup A': 'Inter',
      'Dup B': 'Source Serif 4',
      Query: 'Source Serif 4',
      'Same A': 'Inter',
      'Same B': 'Inter',
      'Twin A': 'Source Serif 4',
      'Twin B': 'Source Serif 4',
      Empty: 'Inter',
      // Manual WOFF.
      Heavy: 'Inter',
    }
    const outDir = path.join(fixture, 'dist')
    const browser = await chromium.launch()
    try {
      const context = await browser.newContext()
      const missing: string[] = []
      const requested: string[] = []
      await context.route('**/*', async (route) => {
        const { pathname } = new URL(route.request().url())
        requested.push(pathname)
        const file = await resolveFile(outDir, decodeURIComponent(pathname))
        if (file) return route.fulfill({ path: file })
        missing.push(pathname)
        return route.fulfill({ status: 404 })
      })
      const page = await context.newPage()
      const cdp = await context.newCDPSession(page)
      await page.goto('http://fixture.test/', { waitUntil: 'networkidle' })
      await page.evaluate(() => document.fonts.ready)
      await cdp.send('DOM.enable')
      await cdp.send('CSS.enable')
      const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
      const elements: (typeof root)[] = []
      const walk = (node: typeof root) => {
        const children = node.children ?? []
        if (children.some((child) => child.nodeType === 3 && child.nodeValue.trim())) {
          elements.push(node)
        }
        children.forEach(walk)
      }
      walk(root)
      const drawn: string[] = []
      for (const node of elements) {
        if (node.nodeName === 'TITLE') continue
        const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId: node.nodeId })
        const text = node
          .children!.map((child) => child.nodeValue)
          .join('')
          .trim()
        drawn.push(text)
        expect(fonts.length, `${text}: fonts`).toBeGreaterThan(0)
        for (const font of fonts) {
          expect(font.isCustomFont, `${text}: ${font.familyName}`).toBe(true)
          expect(font.familyName, `${text}: family`).toBe(families[text])
        }
      }
      expect(drawn.sort()).toEqual(Object.keys(families).sort())
      // The first url() it supports: the woff2.
      expect(requested).toContain(`/assets/${emitted.get('fallback.woff2')![0]}`)
      expect(requested).not.toContain(`/assets/${emitted.get('fallback.ttf')![0]}`)
      expect(missing).toEqual([])
    } finally {
      await browser.close()
    }
  })
})
