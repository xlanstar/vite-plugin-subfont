import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { chromium } from 'playwright'
import { createBuilder } from 'vite'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import subfont from '../dist/index.js'
import {
  axesOf,
  charsOf,
  openFont,
  platformFonts,
  servedPage,
  sortedChars,
  viteBin,
  viteBuild,
} from './helpers.js'

// Builds test/fixture without and with the plugin (FIXTURE_BASELINE, see its vite.config.ts),
// and with Vite's builder (FIXTURE_BUILDER), and inspects what the plugin emitted.

const fixture = fileURLToPath(new URL('fixture/', import.meta.url))
const inter = 'inter-latin-wght-normal'
const serif = 'source-serif-4-latin-opsz-normal'

const build = (variant?: 'FIXTURE_BASELINE' | 'FIXTURE_BUILDER') =>
  viteBuild(fixture, {
    env: {
      FIXTURE_BASELINE: '',
      FIXTURE_BUILDER: '',
      FIXTURE_WATCH: '',
      ...(variant && { [variant]: '1' }),
    },
  })

/** Emitted fonts by name without the hash: `inter-latin-wght-normal` → `assets/inter-…-Ab12Cd34.woff2`. */
async function fonts(outDir: string) {
  const files = await fs.readdir(path.join(fixture, outDir, 'assets'))
  return new Map(
    files
      .filter((file) => file.endsWith('.woff2'))
      .map((file) => [file.replace(/-[\w-]{8}\.woff2$/, ''), `assets/${file}`]),
  )
}

/** A font of dist, by its path. */
const read = (file: string) => fs.readFile(path.join(fixture, 'dist', file))
const open = async (file: string) => openFont(await read(file))

let report: string
let builderReport: string
let baseline: Map<string, string>
let subset: Map<string, string>

beforeAll(async () => {
  for (const outDir of ['dist', 'dist-baseline', 'dist-builder', 'dist-builder-ssr']) {
    await fs.rm(path.join(fixture, outDir), { recursive: true, force: true })
  }
  // The builder's build has its own cacheDir and outDirs, so it runs alongside the others.
  const builds = await Promise.all([
    build('FIXTURE_BASELINE').then(() => build()),
    build('FIXTURE_BUILDER'),
  ])
  report = builds[0]
  builderReport = builds[1]
  baseline = await fonts('dist-baseline')
  subset = await fonts('dist')
})

describe('subfont', () => {
  test('logs a report per subset font', () => {
    expect(report).toContain('vite-plugin-subfont:')
    expect(report).toMatch(/inter-latin-wght-normal\.woff2 .* → .*\(24 chars, wght 400–700\)/)
    expect(report).toMatch(
      /source-serif-4-latin-opsz-normal\.woff2 .* → .*\(29 chars, wght 400–600, opsz 24–56\)/,
    )
  })

  test('reports the characters no web font has, by font-family', () => {
    expect(report).toContain(
      'vite-plugin-subfont: no web font has these characters, so browsers draw them with a system font:\n' +
        '  "Inter Variable", sans-serif: 中 ，\n',
    )
  })

  test('replaces the rendered fonts with smaller ones under new names', async () => {
    for (const name of [inter, serif]) {
      expect(baseline.get(name)).toBeDefined()
      expect(subset.get(name)).not.toBe(baseline.get(name))
      const original = await fs.stat(path.join(fixture, 'dist-baseline', baseline.get(name)!))
      expect((await read(subset.get(name)!)).length).toBeLessThan(original.size / 4)
    }
    const emitted = await fs.readdir(path.join(fixture, 'dist', 'assets'))
    for (const name of [inter, serif]) {
      expect(emitted).not.toContain(path.basename(baseline.get(name)!))
    }
    // Unused unicode-range subsets are never downloaded, so they stay as they were.
    expect(baseline.get('inter-cyrillic-wght-normal')).toBeDefined()
    expect(subset.get('inter-cyrillic-wght-normal')).toBe(
      baseline.get('inter-cyrillic-wght-normal'),
    )
  })

  test('keeps exactly the characters drawn, clicked open, in markers and on canvas', async () => {
    expect(charsOf(await open(subset.get(serif)!))).toBe(
      sortedChars('Hello World Quiz One Two Dot' + /* markers: */ '0123456789. '),
    )
    expect(charsOf(await open(subset.get(inter)!))).toBe(
      sortedChars(
        '1234 Body text Menu About' +
          // Revealed by clicking [aria-expanded].
          'Zebra quux' +
          // fillText.
          'Canvas',
      ),
    )
  })

  test('narrows the axes to the values drawn', async () => {
    // h1 600 at 48px, 56px from 40rem; h2 and li 400 at 24px.
    expect(axesOf(await open(subset.get(serif)!))).toEqual({
      wght: [400, 600],
      opsz: [24, 56],
    })
    // Text 400, canvas 700.
    expect(axesOf(await open(subset.get(inter)!))).toEqual({ wght: [400, 700] })
  })

  test('keeps the features in use', async () => {
    // .num is tabular-nums; Inter's default figures are proportional.
    const features = (await open(subset.get(inter)!)).getTableFeatureTags('GSUB')
    expect(features).toContain('tnum')
    expect(features).not.toContain('pnum')
    expect(features).not.toContain('frac')
  })

  test('Chromium draws every text with the web fonts', async () => {
    const browser = await chromium.launch()
    try {
      const { page, cdp, missing, visit } = await servedPage(browser, path.join(fixture, 'dist'))
      const drawn: string[] = []
      const families = new Set<string>()
      for (const url of ['/', '/about']) {
        await visit(url)
        if (url === '/') await page.locator('[aria-expanded]').click()
        await page.evaluate(() => document.fonts.ready)
        for (const { node, text, fonts } of await platformFonts(cdp)) {
          if (node.attributes?.includes('system')) continue
          drawn.push(text)
          expect(fonts.length, `${text}: fonts`).toBeGreaterThan(0)
          for (const font of fonts) {
            expect(font.isCustomFont, `${text}: ${font.familyName}`).toBe(true)
            families.add(font.familyName)
          }
        }
      }
      expect(drawn).toContain('Zebra quux')
      expect(drawn).toContain('Quiz')
      expect([...families].sort()).toEqual(['Inter', 'Source Serif 4'])
      expect(missing).toEqual([])
    } finally {
      await browser.close()
    }
  })

  test('subsets the fonts with a builder, whose environments resolve the config again', async () => {
    expect(builderReport).toMatch(
      /inter-latin-wght-normal\.woff2 .* → .*\(24 chars, wght 400–700\)/,
    )
    const fromBuilder = await fonts('dist-builder')
    expect(fromBuilder.get(inter)).not.toBe(baseline.get(inter))
    expect(fromBuilder).toEqual(subset)
    // The server environment was built too.
    await fs.access(path.join(fixture, 'dist-builder-ssr/main.js'))
  })

  test('skips watch builds, which never finish', async () => {
    await fs.rm(path.join(fixture, 'dist-watch'), { recursive: true, force: true })
    const child = spawn(process.execPath, [viteBin, 'build', '--watch'], {
      cwd: fixture,
      env: { ...process.env, FIXTURE_BASELINE: '', FIXTURE_BUILDER: '', FIXTURE_WATCH: '1' },
    })
    let output = ''
    child.stdout.on('data', (data) => (output += data))
    child.stderr.on('data', (data) => (output += data))
    const closed = once(child, 'close')
    try {
      // Logged when the first build is written.
      await vi.waitFor(() => expect(output).toContain('built in'), {
        timeout: 30_000,
        interval: 100,
      })
    } finally {
      child.kill()
      const kill = setTimeout(() => child.kill('SIGKILL'), 10_000)
      await closed
      clearTimeout(kill)
    }
    output = stripVTControlCharacters(output)
    expect(output).toContain('vite-plugin-subfont: skipped in watch mode')
    expect(output).not.toContain('→')
    expect(await fonts('dist-watch')).toEqual(baseline)
  })

  test('fails before building without a config file', async () => {
    const builder = await createBuilder(
      { root: fixture, configFile: false, logLevel: 'silent', plugins: [subfont()] },
      null,
    )
    await expect(builder.buildApp()).rejects.toThrow('vite-plugin-subfont needs a Vite config file')
  })
})
