import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { convert } from 'fontverter'
import { type Browser, chromium } from 'playwright'
import { expect, test } from 'vitest'
import { folder, platformFonts, readFont, servedPage, viteBuild } from './helpers.js'

// Builds a page without and with the plugin, and compares what Chromium draws: every text must
// be drawn with the same fonts, at the same width.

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

/** The text of an element and its width, read in the page. */
function measure(this: Element) {
  const range = document.createRange()
  range.selectNodeContents(this)
  const { width } = (this instanceof HTMLSelectElement ? this : range).getBoundingClientRect()
  return { text: this.textContent.trim(), width }
}

/** The text, width and fonts of each element of a build with text of its own. */
async function drawn(browser: Browser, outDir: string) {
  const { page, cdp, visit } = await servedPage(browser, outDir)
  await visit('/')
  const elements = await platformFonts(cdp, ({ nodeName }) => /^(P|B|Q|SELECT)$/.test(nodeName))
  const result = []
  for (const { node, fonts } of elements) {
    const { object } = await cdp.send('DOM.resolveNode', { nodeId: node.nodeId })
    const { result: measured } = await cdp.send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: String(measure),
      returnByValue: true,
    })
    result.push({
      ...(measured.value as ReturnType<typeof measure>),
      fonts: fonts
        .map((font) => `${font.familyName} ${font.isCustomFont} ${font.glyphCount}`)
        .sort(),
    })
  }
  await page.close()
  return result
}

test('Chromium draws the subsets like the originals', async () => {
  const root = await folder({
    'index.html': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fidelity</title><link rel="stylesheet" href="./style.css"></head><body>${body}</body></html>`,
    'style.css': css,
    'sans.woff2': await readFont('inter-latin-wght-normal'),
    'serif.woff2': await readFont('source-serif-4-latin-wght-normal'),
    'Variable.TTF': await convert(await readFont('inter-latin-opsz-normal'), 'truetype'),
    'narrow.woff2': await readFont('source-serif-4-latin-opsz-normal'),
    'wide.woff2': await readFont('inter-latin-wght-italic'),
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
  const build = (BASELINE: string) =>
    viteBuild(root, { args: ['--configLoader', 'native'], env: { BASELINE } })
  await build('1')
  const output = await build('')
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
