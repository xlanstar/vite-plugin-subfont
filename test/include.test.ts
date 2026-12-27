import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { beforeAll, describe, expect, test } from 'vitest'
import subfont from '../dist/index.js'
import {
  axesOf,
  builtCSS,
  charsOf,
  openFont,
  platformFonts,
  readFont,
  servedPage,
  sortedChars,
  viteBuild,
} from './helpers.js'

// Builds test/fixture-include, a page whose text only exists at runtime, with `scan: false`: the
// fonts keep the characters of `include` and `text`, and the originals stay as fallbacks.

const fixture = fileURLToPath(new URL('fixture-include/', import.meta.url))
const outDir = path.join(fixture, 'dist')
const build = (env: Record<string, string> = {}) =>
  viteBuild(fixture, {
    // No browser to launch: the build must not need one.
    env: { PLAYWRIGHT_BROWSERS_PATH: path.join(os.tmpdir(), 'no-browsers'), ...env },
  })

let output: string
/** The fonts in dist/assets by name without `-normal` and the hash: `inter-latin-wght` → its files. */
let emitted: Map<string, string[]>
/** The characters of the included files, for Inter. */
let included: Set<string>

const read = (file: string) => fs.readFile(path.join(outDir, 'assets', file))
/** The emitted files of a font: [the subset, the original kept as a fallback]. */
async function pair(name: string) {
  const original = await readFont(`${name}-normal`)
  const files = emitted.get(name)!
  expect(files).toHaveLength(2)
  const contents = await Promise.all(files.map(read))
  const index = contents.findIndex((content) => content.equals(original))
  expect(index).toBeGreaterThanOrEqual(0)
  return { subset: files[1 - index], full: files[index], original }
}

beforeAll(async () => {
  await fs.rm(outDir, { recursive: true, force: true })
  output = await build()
  emitted = new Map()
  for (const file of await fs.readdir(path.join(outDir, 'assets'))) {
    const match = /^(.+)-normal-[\w-]{8}\.woff2$/.exec(file)
    if (match) emitted.set(match[1], [...(emitted.get(match[1]) ?? []), file])
  }
  const sources = await Promise.all(
    ['src/main.js', 'src/messages.js'].map((file) => fs.readFile(path.join(fixture, file), 'utf8')),
  )
  // messages.js writes é as an escape.
  included = new Set(sources.join('') + 'é')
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
    const cmap = charsOf(await openFont(latin.original))
    const expected = [...included].filter((char) => char >= ' ' && cmap.includes(char))
    expect(expected).toContain('é')
    const kept = async (name: string) =>
      charsOf(await openFont(await read((await pair(name)).subset)))
    expect(await kept('inter-latin-wght')).toBe(sortedChars(expected.join('')))
    // Within each font's unicode-range, and those of `text` in every family.
    expect(await kept('inter-cyrillic-wght')).toBe(sortedChars('ПриветЖ'))
    expect(await kept('source-serif-4-latin-opsz')).toBe(sortedChars('Serif'))
    expect(await kept('source-serif-4-cyrillic-opsz')).toBe('Ж')
  })

  test("narrows wght to an entry's weights, and keeps the other axes whole", async () => {
    const axes = async (name: string) =>
      axesOf(await openFont(await read((await pair(name)).subset)))
    expect(await axes('inter-latin-wght')).toEqual({ wght: [400, 600] })
    // Pinned at 700, so wght is gone.
    expect(await axes('source-serif-4-latin-opsz')).toEqual({ opsz: [8, 60] })
    // `text` has no weight.
    expect(await axes('inter-cyrillic-wght')).toEqual({ wght: [100, 900] })
    expect(await axes('source-serif-4-cyrillic-opsz')).toEqual({ wght: [200, 900], opsz: [8, 60] })
  })

  test('keeps the features the CSS turns on', async () => {
    const face = await openFont(await read((await pair('inter-latin-wght')).subset))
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
      expect(await read(file)).toEqual(await readFont(`${name}-normal`))
    }
  })

  test('reports the characters no web font has', () => {
    expect(output).toContain(
      'vite-plugin-subfont: no web font has these characters of `include` and `text`: ，\n',
    )
  })

  test('puts each original before its subset, under the characters it has', async () => {
    const { subset, full } = await pair('inter-latin-wght')
    const rules = (await builtCSS(outDir)).match(/@font-face\s*\{[^}]*\}/g)!
    const at = (file: string) => rules.findIndex((rule) => rule.includes(`/assets/${file}`))
    expect(at(full)).toBe(at(subset) - 1)
    const original = await readFont('inter-latin-wght-normal')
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
    const cmap = new Set((await openFont(original)).collectUnicodes())
    expect([...covered].filter((cp) => !cmap.has(cp))).toEqual([])
  })

  test('Chromium downloads the original only for characters its subset lacks', async () => {
    const { subset, full } = await pair('inter-latin-wght')
    const browser = await chromium.launch()
    try {
      const { page, cdp, requested, visit } = await servedPage(browser, outDir)
      await visit('/')
      expect(requested).toContain(`/assets/${subset}`)
      expect(requested).not.toContain(`/assets/${full}`)

      // ¿ is in no included file.
      expect(included.has('¿')).toBe(false)
      await page.evaluate(() => {
        const p = document.body.appendChild(document.createElement('p'))
        p.textContent = '¿Qué?'
      })
      await page.waitForLoadState('networkidle')
      await page.evaluate(() => document.fonts.ready)
      expect(requested).toContain(`/assets/${full}`)
      const typed = (await platformFonts(cdp)).filter(({ text }) => text === '¿Qué?')
      expect(
        typed.map(({ fonts }) => fonts.map((font) => [font.familyName, font.isCustomFont])),
      ).toEqual([[['Inter', true]]])
    } finally {
      await browser.close()
    }
  })

  test('fails when a glob matches no file', async () => {
    await expect(build({ FIXTURE_MISSING: '1' })).rejects.toThrow(
      'vite-plugin-subfont: no file matches "missing/**" of `include`',
    )
  })

  test('fails when no @font-face rule has a family', async () => {
    await expect(build({ FIXTURE_MISSING_FAMILY: '1' })).rejects.toThrow(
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
