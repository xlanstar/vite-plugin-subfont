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
/** A font by its file name without `-normal.woff2`, like `inter-latin-wght`. */
const fontsource = (name: string) =>
  fs.readFile(
    require.resolve(
      `@fontsource-variable/${name.startsWith('inter') ? 'inter' : 'source-serif-4'}/files/${name}-normal.woff2`,
    ),
  )
const sfnt = async (buffer: Buffer) => new hb.Face(new hb.Blob(await convert(buffer, 'sfnt')))
const codePoints = (text: string) => new Set([...text].map((char) => char.codePointAt(0)!))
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
/** The fonts in dist/assets by name without `-normal` and the hash: `inter-latin-wght` → its files. */
let emitted: Map<string, string[]>
/** The characters of the included files, for Inter. */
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
  const files = emitted.get(name)!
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
    const match = /^(.+)-normal-[\w-]{8}\.woff2$/.exec(file)
    if (match) emitted.set(match[1], [...(emitted.get(match[1]) ?? []), file])
  }
  const sources = await Promise.all(
    ['src/main.js', 'src/messages.js'].map((file) => fs.readFile(path.join(fixture, file), 'utf8')),
  )
  // messages.js writes é as an escape.
  included = new Set([...sources.join(''), 'é'].map((char) => char.codePointAt(0)!))
})

describe('include and text, without scanning', () => {
  test('logs a report', () => {
    expect(output).toContain('include and text: 2 files')
    expect(output).toMatch(/inter-latin-wght-normal\.woff2 .* → .*\(\d+ chars, wght 400–600\)/)
    expect(output).toMatch(/inter-cyrillic-wght-normal\.woff2 .* → .*\(7 chars\)/)
    expect(output).toMatch(/source-serif-4-latin-opsz-normal\.woff2 .* → .*\(5 chars, wght 700\)/)
  })

  test('keeps the characters of each entry in the fonts of its families that have them', async () => {
    const latin = await pair('inter-latin-wght')
    const cmap = new Set((await sfnt(latin.original)).collectUnicodes())
    const expected = [...included].filter((cp) => cp >= 0x20 && cmap.has(cp))
    expect(expected).toContain('é'.codePointAt(0))
    expect(sorted((await sfnt(await read(latin.subset))).collectUnicodes())).toEqual(
      sorted(expected),
    )
    // Within each font's unicode-range, and those of `text` in every family.
    const cyrillic = await pair('inter-cyrillic-wght')
    expect(sorted((await sfnt(await read(cyrillic.subset))).collectUnicodes())).toEqual(
      [...'ПриветЖ'].sort(),
    )
    const serif = await pair('source-serif-4-latin-opsz')
    expect(sorted((await sfnt(await read(serif.subset))).collectUnicodes())).toEqual(
      [...'Serif'].sort(),
    )
    const serifCyrillic = await pair('source-serif-4-cyrillic-opsz')
    expect(sorted((await sfnt(await read(serifCyrillic.subset))).collectUnicodes())).toEqual(['Ж'])
  })

  test("narrows wght to an entry's weights, and keeps the other axes whole", async () => {
    const axes = async (name: string) =>
      Object.fromEntries(
        Object.entries((await sfnt(await read((await pair(name)).subset))).getAxisInfos()).map(
          ([tag, { min, max }]) => [tag, [min, max]],
        ),
      )
    expect(await axes('inter-latin-wght')).toEqual({ wght: [400, 600] })
    // Pinned at 700, so wght is gone.
    expect(await axes('source-serif-4-latin-opsz')).toEqual({ opsz: [8, 60] })
    // `text` has no weight.
    expect(await axes('inter-cyrillic-wght')).toEqual({ wght: [100, 900] })
    expect(await axes('source-serif-4-cyrillic-opsz')).toEqual({ wght: [200, 900], opsz: [8, 60] })
  })

  test('keeps the features the CSS turns on', async () => {
    const face = await sfnt(await read((await pair('inter-latin-wght')).subset))
    const features = face.getTableFeatureTags('GSUB')
    expect(features).toContain('tnum')
    expect(features).not.toContain('ss01')
  })

  test('leaves the fonts without included characters alone', async () => {
    for (const name of [
      ...['greek', 'greek-ext', 'cyrillic-ext', 'vietnamese', 'latin-ext'].map(
        (subset) => `inter-${subset}-wght`,
      ),
      ...['greek', 'cyrillic-ext', 'vietnamese', 'latin-ext'].map(
        (subset) => `source-serif-4-${subset}-opsz`,
      ),
    ]) {
      const [file, ...others] = emitted.get(name)!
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
    const { subset, full } = await pair('inter-latin-wght')
    const rules = (await css()).match(/@font-face\s*\{[^}]*\}/g)!
    const at = (file: string) => rules.findIndex((rule) => rule.includes(`/assets/${file}`))
    expect(at(full)).toBe(at(subset) - 1)
    const original = await fontsource('inter-latin-wght')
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
    const { subset, full } = await pair('inter-latin-wght')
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

  test('fails when no @font-face rule has a family', async () => {
    await expect(
      build({ FIXTURE_MISSING_FAMILY: '1' }).catch((error) => {
        throw new Error(stripVTControlCharacters(String(error.stderr)))
      }),
    ).rejects.toThrow(
      'vite-plugin-subfont: no @font-face rule has the font-family "Nope" of `include`',
    )
  })

  test('needs include or text without scanning', () => {
    expect(() => subfont({ scan: false })).toThrow('`scan: false`')
    expect(() => subfont({ scan: false, include: [] })).toThrow('`scan: false`')
  })

  test('validates the entries of include', () => {
    expect(() => subfont({ include: [{ family: 'F' }] })).toThrow('needs `files` or `text`')
    expect(() => subfont({ include: [{ text: 'a', weight: [0, 400] }] })).toThrow(
      'weights are from 1 to 1000',
    )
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
          {
            family: 'F',
            style: 'normal',
            weight: '100 900',
            stretch: 'auto',
            unicodeRange: '',
            url: 'fill.woff2',
          },
          {
            family: 'F',
            style: 'normal',
            weight: '100 900',
            stretch: 'auto',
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
          extra: { texts: [{ chars: codePoints(text) }], faces, features: [] },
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

describe('include entries with weights', () => {
  // Faces by their descriptors. Those of the entry's weights keep its characters, as do the ones
  // browsers draw its other weights with, in each style and width: it says neither.
  test.for([
    { weight: [700, 700], faces: '400, 700', kept: '700' },
    { weight: [500, 500], faces: '400, 700', kept: '400' },
    { weight: [600, 600], faces: '400, 700', kept: '700' },
    { weight: [400, 700], faces: '400, 900', kept: '400, 900' },
    { weight: [400, 700], faces: '300, 500, 600, 800, 900', kept: '500, 600, 800' },
    { weight: [700, 700], faces: '400, 700, 400 italic', kept: '400 italic, 700' },
    { weight: [700, 700], faces: '400, 700, 400 normal 75%', kept: '400 normal 75%, 700' },
  ] as const)('keeps the characters at $weight of $faces in $kept', async (entry) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'subfont-'))
    try {
      const fonts = path.join(dir, 'fonts')
      await fs.mkdir(fonts)
      const inter =
        require.resolve('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2')
      const faces = entry.faces.split(', ').map((name) => {
        const [weight, style = 'normal', stretch = 'auto'] = name.split(' ')
        return { family: 'F', style, weight, stretch, unicodeRange: '', url: `${name}.woff2` }
      })
      for (const { url } of faces) await fs.copyFile(inter, path.join(fonts, url))
      const results = await subset({
        faces: [],
        texts: new Map(),
        extra: {
          texts: [{ chars: codePoints('Ab'), families: ['f'], weight: entry.weight }],
          faces,
          features: [],
        },
        sources: new Map(faces.map(({ url }) => [url, [path.join(fonts, url)]])),
        outDir: dir,
        dir,
        fallback: false,
        warn: () => {},
        info: () => {},
      })
      expect(
        results
          .map((result) => path.basename(result.subset, '.woff2'))
          .sort()
          .join(', '),
      ).toBe(entry.kept)
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
