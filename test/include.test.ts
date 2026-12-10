import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify, stripVTControlCharacters } from 'node:util'
import { convert } from 'fontverter'
import * as hb from 'harfbuzzjs'
import { chromium } from 'playwright'
import { beforeAll, describe, expect, test } from 'vitest'
import subfont from '../dist/index.js'
import { resolveFile } from '../dist/scan.js'
import { subset } from '../dist/subset.js'

// Builds test/fixture-include, a page whose text only exists at runtime, with `scan: false`: the
// fonts keep the characters of `include` and `text`, and the originals stay as fallbacks.

const fixture = fileURLToPath(new URL('fixture-include/', import.meta.url))
const require = createRequire(import.meta.url)
const vite = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js')
const fontsource = (name: string) =>
  fs.readFile(require.resolve(`@fontsource-variable/inter/files/inter-${name}-wght-normal.woff2`))
const sfnt = async (buffer: Buffer) => new hb.Face(new hb.Blob(await convert(buffer, 'sfnt')))
const sorted = (cps: Iterable<number>) => [...cps].map((cp) => String.fromCodePoint(cp)).sort()

async function build(env: Record<string, string> = {}) {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [vite, 'build'], {
    cwd: fixture,
    // No browser to launch: the build must not need one.
    env: {
      ...process.env,
      PLAYWRIGHT_BROWSERS_PATH: path.join(os.tmpdir(), 'no-browsers'),
      ...env,
    },
  })
  return stripVTControlCharacters(stdout + stderr)
}

let output: string
/** The fonts in dist/assets by name without the hash: `inter-latin` → its files. */
let emitted: Map<string, string[]>
/** The characters of the included files and `text`. */
let included: Set<number>

const read = (file: string) => fs.readFile(path.join(fixture, 'dist/assets', file))
const css = async () => {
  const [file] = (await fs.readdir(path.join(fixture, 'dist/assets'))).filter((file) =>
    file.endsWith('.css'),
  )
  return (await read(file)).toString()
}
/** The emitted files of a font: [the subset, the original kept as a fallback]. */
async function pair(name: string) {
  const original = await fontsource(name)
  const files = emitted.get(`inter-${name}`)!
  expect(files).toHaveLength(2)
  const contents = await Promise.all(files.map(read))
  const index = contents.findIndex((content) => content.equals(original))
  expect(index).toBeGreaterThanOrEqual(0)
  return { subset: files[1 - index], full: files[index], original }
}

beforeAll(async () => {
  await fs.rm(path.join(fixture, 'dist'), { recursive: true, force: true })
  output = await build()
  emitted = new Map()
  for (const file of await fs.readdir(path.join(fixture, 'dist/assets'))) {
    const match = /^(.+)-wght-normal-[\w-]{8}\.woff2$/.exec(file)
    if (match) emitted.set(match[1], [...(emitted.get(match[1]) ?? []), file])
  }
  const sources = await Promise.all(
    ['src/main.js', 'src/messages.js'].map((file) => fs.readFile(path.join(fixture, file), 'utf8')),
  )
  // messages.js writes é as an escape.
  included = new Set([...sources.join(''), 'é', 'Xy，'].map((char) => char.codePointAt(0)!))
})

describe('include and text, without scanning', () => {
  test('logs a report', () => {
    expect(output).toContain('include and text: 2 files')
    expect(output).toMatch(/inter-latin-wght-normal\.woff2 .* → .*\(\d+ chars\)/)
    expect(output).toMatch(/inter-cyrillic-wght-normal\.woff2 .* → .*\(6 chars\)/)
  })

  test('keeps the characters of the included files and text that each font has', async () => {
    const latin = await pair('latin')
    const cmap = new Set((await sfnt(latin.original)).collectUnicodes())
    const expected = [...included].filter((cp) => cp >= 0x20 && cmap.has(cp))
    expect(expected).toContain('é'.codePointAt(0))
    expect(sorted((await sfnt(await read(latin.subset))).collectUnicodes())).toEqual(
      sorted(expected),
    )
    // In the Cyrillic font's unicode-range only.
    const cyrillic = await pair('cyrillic')
    expect(sorted((await sfnt(await read(cyrillic.subset))).collectUnicodes())).toEqual(
      [...'Привет'].sort(),
    )
  })

  test('keeps every axis whole, and the features the CSS turns on', async () => {
    const face = await sfnt(await read((await pair('latin')).subset))
    expect(face.getAxisInfos().wght).toMatchObject({ min: 100, max: 900 })
    const features = face.getTableFeatureTags('GSUB')
    expect(features).toContain('tnum')
    expect(features).not.toContain('ss01')
  })

  test('leaves the fonts without included characters alone', async () => {
    for (const name of ['greek', 'greek-ext', 'cyrillic-ext', 'vietnamese', 'latin-ext']) {
      const [file, ...others] = emitted.get(`inter-${name}`)!
      expect(others).toEqual([])
      expect(await read(file)).toEqual(await fontsource(name))
    }
  })

  test('reports the characters no web font has', () => {
    expect(output).toContain(
      'vite-plugin-subfont: no web font has these characters of `include` and `text`: ，\n',
    )
  })

  test('puts each original before its subset, under the characters it has', async () => {
    const { subset, full } = await pair('latin')
    const rules = (await css()).match(/@font-face\s*\{[^}]*\}/g)!
    const at = (file: string) => rules.findIndex((rule) => rule.includes(`/assets/${file}`))
    expect(at(full)).toBe(at(subset) - 1)
    const original = await fontsource('latin')
    const ranges = /unicode-range:([^;}]+)/.exec(rules[at(full)])![1]
    const covered = new Set(
      ranges.split(',').flatMap((range) => {
        const [from, to = from] = range.replace('U+', '').split('-')
        const cps = []
        for (let cp = parseInt(from, 16); cp <= parseInt(to, 16); cp++) cps.push(cp)
        return cps
      }),
    )
    // The original's characters within the rule's unicode-range: U+0000-00FF covers U+0000,
    // which Inter has, but not U+00AD, which it lacks.
    expect(covered.has(0x61)).toBe(true)
    expect(covered.has(0xad)).toBe(false)
    const cmap = new Set((await sfnt(original)).collectUnicodes())
    expect([...covered].filter((cp) => !cmap.has(cp))).toEqual([])
  })

  test('Chromium downloads the original only for characters its subset lacks', async () => {
    const { subset, full } = await pair('latin')
    const outDir = path.join(fixture, 'dist')
    const browser = await chromium.launch()
    try {
      const context = await browser.newContext()
      const requested: string[] = []
      await context.route('**/*', async (route) => {
        const { pathname } = new URL(route.request().url())
        requested.push(pathname)
        const file = await resolveFile(outDir, decodeURIComponent(pathname))
        return route.fulfill(file ? { path: file } : { status: 404 })
      })
      const page = await context.newPage()
      const cdp = await context.newCDPSession(page)
      await page.goto('http://fixture.test/', { waitUntil: 'networkidle' })
      await page.evaluate(() => document.fonts.ready)
      expect(requested).toContain(`/assets/${subset}`)
      expect(requested).not.toContain(`/assets/${full}`)

      // ¿ is in no included file.
      expect(included.has('¿'.codePointAt(0)!)).toBe(false)
      await page.evaluate(() => {
        const p = document.body.appendChild(document.createElement('p'))
        p.id = 'typed'
        p.textContent = '¿Qué?'
      })
      await page.waitForLoadState('networkidle')
      await page.evaluate(() => document.fonts.ready)
      expect(requested).toContain(`/assets/${full}`)
      await cdp.send('DOM.enable')
      await cdp.send('CSS.enable')
      const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
      const { nodeId } = await cdp.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: '#typed',
      })
      const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
      expect(fonts.map((font) => [font.familyName, font.isCustomFont])).toEqual([['Inter', true]])
    } finally {
      await browser.close()
    }
  })

  test('fails when a glob matches no file', async () => {
    await expect(
      build({ FIXTURE_MISSING: '1' }).catch((error) => {
        throw new Error(stripVTControlCharacters(String(error.stderr)))
      }),
    ).rejects.toThrow('vite-plugin-subfont: no file matches "missing/**" of `include`')
  })

  test('needs include or text without scanning', () => {
    expect(() => subfont({ scan: false })).toThrow('`scan: false`')
  })
})

describe('include, with the scan', () => {
  // A face whose file lacks the text drawn under its unicode-range is dropped, unless it has
  // characters of `include` or `text`.
  test.for([
    // The subset of a dropped face keeps its first character, see writeSubset.
    { text: '', drop: true, chars: ['\0'] },
    { text: 'Ā', drop: false, chars: ['Ā'] },
  ])(
    'drops a face that draws no character unless `text` has some of its own ($text)',
    async ({ text, drop, chars }) => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'subfont-'))
      try {
        const file = (name: string) =>
          require.resolve(`@fontsource-variable/inter/files/inter-${name}-wght-normal.woff2`)
        const faces = [
          { family: 'F', style: 'normal', weight: '100 900', unicodeRange: '', url: 'fill.woff2' },
          {
            family: 'F',
            style: 'normal',
            weight: '100 900',
            // Latin-ext has neither letter drawn.
            unicodeRange: 'U+41-7A, U+100-17F',
            url: 'ext.woff2',
          },
        ]
        const key = JSON.stringify([
          'F',
          '400',
          'normal',
          '16px',
          '100%',
          'auto',
          'normal',
          'normal',
          'normal',
        ])
        const results = await subset({
          faces,
          texts: new Map([[key, new Set('Hi')]]),
          extra: { chars: new Set([...text].map((c) => c.codePointAt(0)!)), faces, features: [] },
          sources: new Map([
            ['fill.woff2', [file('latin')]],
            ['ext.woff2', [file('latin-ext')]],
          ]),
          outDir: dir,
          dir,
          fallback: false,
          warn: () => {},
          info: () => {},
        })
        const ext = results.find((result) => result.sources[0] === file('latin-ext'))!
        expect(ext.drop).toBe(drop)
        const face = await sfnt(await fs.readFile(ext.subset))
        expect(sorted(face.collectUnicodes())).toEqual(chars)
        expect(face.getAxisInfos().wght).toMatchObject({ min: 100, max: 900 })
      } finally {
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
  )
})
