import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify, stripVTControlCharacters } from 'node:util'
import { convert } from 'fontverter'
import * as hb from 'harfbuzzjs'
import { chromium } from 'playwright'
import { createBuilder } from 'vite'
import { beforeAll, describe, expect, test, vi } from 'vitest'
import subfont from '../dist/index.js'
import { resolveFile } from '../dist/scan.js'

// Builds test/fixture without and with the plugin (FIXTURE_BASELINE, see its vite.config.ts),
// and with Vite's builder (FIXTURE_BUILDER), and inspects what the plugin emitted.

const fixture = fileURLToPath(new URL('fixture/', import.meta.url))
const vite = path.join(
  path.dirname(createRequire(import.meta.url).resolve('vite/package.json')),
  'bin/vite.js',
)
const inter = 'inter-latin-wght-normal'
const serif = 'source-serif-4-latin-opsz-normal'

async function build(variant?: 'FIXTURE_BASELINE' | 'FIXTURE_BUILDER') {
  const { stdout, stderr } = await promisify(execFile)(process.execPath, [vite, 'build'], {
    cwd: fixture,
    env: {
      ...process.env,
      FIXTURE_BASELINE: '',
      FIXTURE_BUILDER: '',
      FIXTURE_WATCH: '',
      ...(variant && { [variant]: '1' }),
    },
  })
  // Vite logs warnings to stderr.
  return stripVTControlCharacters(stdout + stderr)
}

/** Emitted fonts by name without the hash: `inter-latin-wght-normal` → `assets/inter-…-Ab12Cd34.woff2`. */
async function fonts(outDir: string) {
  const files = await fs.readdir(path.join(fixture, outDir, 'assets'))
  return new Map(
    files
      .filter((file) => file.endsWith('.woff2'))
      .map((file) => [file.replace(/-[\w-]{8}\.woff2$/, ''), `assets/${file}`]),
  )
}

async function open(file: string) {
  const buffer = await fs.readFile(path.join(fixture, 'dist', file))
  return { size: buffer.length, face: new hb.Face(new hb.Blob(await convert(buffer, 'sfnt'))) }
}

const chars = (...texts: string[]) => [...new Set(texts.join(''))].sort()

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
      /source-serif-4-latin-opsz-normal\.woff2 .* → .*\(30 chars, wght 400–600, opsz 24–56\)/,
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
      expect((await open(subset.get(name)!)).size).toBeLessThan(original.size / 4)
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
    const sorted = (face: hb.Face) =>
      [...face.collectUnicodes()].map((cp) => String.fromCodePoint(cp)).sort()
    const { face: serifFace } = await open(subset.get(serif)!)
    expect(sorted(serifFace)).toEqual(
      chars('Hello', 'World', 'Quiz', 'One', 'Two', 'Dot', /* markers: */ '0123456789. •'),
    )
    const { face: interFace } = await open(subset.get(inter)!)
    expect(sorted(interFace)).toEqual(
      chars(
        ...['1234', 'Body text', 'Menu', 'About'],
        // Revealed by clicking [aria-expanded].
        'Zebra quux',
        // fillText.
        'Canvas',
      ),
    )
  })

  test('narrows the axes to the values drawn', async () => {
    const axes = (face: hb.Face) =>
      Object.fromEntries(
        Object.entries(face.getAxisInfos()).map(([tag, { min, max }]) => [tag, [min, max]]),
      )
    // h1 600 at 48px, 56px from 40rem; h2 and li 400 at 24px.
    expect(axes((await open(subset.get(serif)!)).face)).toEqual({
      wght: [400, 600],
      opsz: [24, 56],
    })
    // Text 400, canvas 700.
    expect(axes((await open(subset.get(inter)!)).face)).toEqual({ wght: [400, 700] })
  })

  test('keeps the features in use', async () => {
    // .num is tabular-nums; Inter's default figures are proportional.
    const features = (await open(subset.get(inter)!)).face.getTableFeatureTags('GSUB')
    expect(features).toContain('tnum')
    expect(features).not.toContain('pnum')
    expect(features).not.toContain('frac')
  })

  test('Chromium draws every text with the web fonts', async () => {
    const outDir = path.join(fixture, 'dist')
    const browser = await chromium.launch()
    try {
      const context = await browser.newContext()
      const missing: string[] = []
      await context.route('**/*', async (route) => {
        const { pathname } = new URL(route.request().url())
        const file = await resolveFile(outDir, decodeURIComponent(pathname))
        if (file) return route.fulfill({ path: file })
        missing.push(pathname)
        return route.fulfill({ status: 404 })
      })
      const page = await context.newPage()
      const cdp = await context.newCDPSession(page)
      const drawn: string[] = []
      const families = new Set<string>()
      for (const url of ['/', '/about']) {
        await page.goto(`http://fixture.test${url}`, { waitUntil: 'networkidle' })
        if (url === '/') await page.locator('[aria-expanded]').click()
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
        for (const node of elements) {
          if (['TITLE', 'SCRIPT'].includes(node.nodeName)) continue
          if (node.attributes?.includes('system')) continue
          const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId: node.nodeId })
          const text = node
            .children!.map((child) => child.nodeValue)
            .join('')
            .trim()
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
    const child = spawn(process.execPath, [vite, 'build', '--watch'], {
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
