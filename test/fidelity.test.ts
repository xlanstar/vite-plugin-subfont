import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify, stripVTControlCharacters } from 'node:util'
import { convert } from 'fontverter'
import { type Browser, chromium } from 'playwright'
import { expect, test } from 'vitest'
import { resolveFile } from '../dist/scan.js'
import { folder, fontFile } from './helpers.js'

// Builds a page without and with the plugin, and compares what Chromium draws: every text must
// be drawn with the same fonts, at the same width.

const vite = path.join(
  path.dirname(createRequire(import.meta.url).resolve('vite/package.json')),
  'bin/vite.js',
)
const plugin = new URL('../dist/index.js', import.meta.url).href

const css = `
@font-face { font-family: 'Two Weights'; font-weight: normal; src: url(./sans.woff2) }
@font-face { font-family: 'Two Weights'; font-weight: bold; src: url(./serif.woff2) }
/* A variable font without font-weight, in a file with an upper case extension. */
@font-face { font-family: Variable; src: url(./Variable.TTF) }
@font-face { font-family: Widths; font-stretch: condensed; src: url(./narrow.woff2) }
@font-face { font-family: Widths; src: url(./wide.woff2) }
p, select, h2 { font: 20px 'Two Weights', monospace; margin: 4px }
.w300 { font-weight: 300 } .w500 { font-weight: 500 } .w600 { font-weight: 600 }
.any-case { font-family: 'two weights', monospace }
.variable { font-family: Variable, monospace } .variable b { font-weight: 800 }
.widths { font-family: Widths, monospace } .condensed { font-stretch: 80% }
.small-caps { font-variant: small-caps }
.ellipsis { width: 100px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis }
.hyphens { width: 60px }
.counter::before { counter-increment: c; content: counter(c, upper-roman) ') ' }
`
const body = `
<p class="w300">Light</p><p class="w500">Medium</p><p class="w600">Semibold</p>
<p class="any-case">Quick</p>
<p class="variable">Regular <b>Heavy</b></p>
<p class="widths">Wide</p><p class="widths condensed">Narrow</p>
<p class="small-caps">jump</p>
<p class="ellipsis">Overflowing text</p>
<p class="hyphens">extra&shy;ordinary</p>
<p class="counter">Counted</p>
<p><q>Quoted</q></p>
<select><option>Zebra</select>
`

/** The fonts and width of each element of a build with text of its own. */
async function drawn(browser: Browser, outDir: string) {
  const page = await browser.newPage()
  await page.route('**/*', async (route) => {
    const { pathname } = new URL(route.request().url())
    const file = await resolveFile(outDir, decodeURIComponent(pathname))
    return route.fulfill(file ? { path: file } : { status: 404 })
  })
  await page.goto('http://fidelity.test/', { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 })
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
    nodeId: root.nodeId,
    selector: 'p, b, q, select',
  })
  const texts = await page.locator('p, b, q, select').evaluateAll((elements) =>
    elements.map((el) => {
      const range = document.createRange()
      range.selectNodeContents(el)
      const { width } = (el instanceof HTMLSelectElement ? el : range).getBoundingClientRect()
      return { text: el.textContent!.trim(), width }
    }),
  )
  const result = []
  for (const [i, nodeId] of nodeIds.entries()) {
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
    result.push({
      ...texts[i],
      fonts: fonts
        .map((font) => `${font.familyName} ${font.isCustomFont} ${font.glyphCount}`)
        .sort(),
    })
  }
  await page.close()
  return result
}

test('Chromium draws the subsets like the originals', async () => {
  const font = (name: string) => fs.readFile(fontFile(name))
  const root = await folder({
    'index.html': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fidelity</title><link rel="stylesheet" href="./style.css"></head><body>${body}</body></html>`,
    'style.css': css,
    'sans.woff2': await font('inter-latin-wght-normal'),
    'serif.woff2': await font('source-serif-4-latin-wght-normal'),
    'Variable.TTF': await convert(await font('inter-latin-opsz-normal'), 'truetype'),
    'narrow.woff2': await font('source-serif-4-latin-opsz-normal'),
    'wide.woff2': await font('inter-latin-wght-italic'),
    'package.json': '{ "type": "module" }',
    'vite.config.js':
      `import subfont from ${JSON.stringify(plugin)}\n` +
      'const baseline = process.env.BASELINE\n' +
      'export default {\n' +
      // Not in node_modules, which is the repository's: the other tests use it at once.
      "  cacheDir: '.vite',\n" +
      "  build: { outDir: baseline ? 'baseline' : 'dist', assetsInlineLimit: 0 },\n" +
      '  plugins: baseline ? [] : [subfont()],\n' +
      '}\n',
  })
  // Where the second build finds Vite.
  const modules = fileURLToPath(new URL('../node_modules', import.meta.url))
  await fs.symlink(modules, path.join(root, 'node_modules'), 'junction')
  const build = async (env: Record<string, string>) => {
    const { stdout, stderr } = await promisify(execFile)(
      process.execPath,
      [vite, 'build', '--configLoader', 'native'],
      { cwd: root, env: { ...process.env, ...env } },
    )
    return stripVTControlCharacters(stdout + stderr)
  }
  await build({ BASELINE: '1' })
  const output = await build({ BASELINE: '' })
  for (const name of ['sans.woff2', 'serif.woff2', 'Variable.TTF', 'narrow.woff2', 'wide.woff2']) {
    expect(output).toContain(`  ${name}  `)
  }
  expect(output).not.toContain('is not built by Vite')
  expect(output).not.toContain('no web font has these characters')

  const browser = await chromium.launch()
  try {
    const original = await drawn(browser, path.join(root, 'baseline'))
    const subset = await drawn(browser, path.join(root, 'dist'))
    expect(original.length).toBeGreaterThan(10)
    expect(original.every(({ fonts }) => fonts.length && !fonts.join().includes('false'))).toBe(
      true,
    )
    expect(subset.map(({ text, fonts }) => ({ text, fonts }))).toEqual(
      original.map(({ text, fonts }) => ({ text, fonts })),
    )
    for (const [i, { width }] of subset.entries()) {
      // Narrowing an axis rounds the advances.
      expect(Math.abs(width - original[i].width)).toBeLessThan(0.5)
    }
  } finally {
    await browser.close()
  }
})
