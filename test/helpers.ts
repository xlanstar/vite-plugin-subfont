import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { promisify, stripVTControlCharacters } from 'node:util'
import { convert } from 'fontverter'
import * as hb from 'harfbuzzjs'
import type { Browser, CDPSession } from 'playwright'
import { onTestFinished } from 'vitest'
import { type FontProps, resolveFile } from '../dist/scan.js'

// Shared by the tests.

const require = createRequire(import.meta.url)

/** The path of a font of devDependencies, like `inter-latin-wght-normal`. */
export const fontFile = (name: string) =>
  require.resolve(
    `@fontsource-variable/${name.startsWith('inter') ? 'inter' : 'source-serif-4'}/files/${name}.woff2`,
  )

/** Its content. */
export const readFont = (name: string) => fs.readFile(fontFile(name))

type Files = Record<string, string | Buffer>

/**
 * Writes files to a new folder, removed when the test finishes, and returns its path. Not for
 * concurrent tests, as vitest may take another one as the current test: they use withFolder.
 */
export async function folder(files: Files = {}) {
  const dir = await temporaryFolder()
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))
  await writeFiles(dir, files)
  return dir
}

/** Calls `use` with a new folder of files, removed once it is done. */
export async function withFolder<T>(files: Files, use: (dir: string) => Promise<T>) {
  const dir = await temporaryFolder()
  try {
    await writeFiles(dir, files)
    return await use(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** Resolved, as macOS's temporary folder is a link. */
const temporaryFolder = async () =>
  fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'subfont-')))

async function writeFiles(dir: string, files: Files) {
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await fs.writeFile(path.join(dir, name), content)
  }
}

export const openFont = async (buffer: Buffer) =>
  new hb.Face(new hb.Blob(await convert(buffer, 'sfnt')))

/** A font's characters, sorted. */
export const charsOf = (face: hb.Face) =>
  sortedChars(String.fromCodePoint(...face.collectUnicodes()))

/** The distinct characters of a text, sorted. */
export const sortedChars = (text: string) => [...new Set(text)].sort().join('')

/** A font's axes, as [min, max]. */
export const axesOf = (face: hb.Face) =>
  Object.fromEntries(
    Object.entries(face.getAxisInfos()).map(([tag, { min, max }]) => [tag, [min, max]]),
  )

/** The key the scan gives text drawn with these computed font properties. */
export function fontProps({
  family = 'F',
  weight = '400',
  style = 'normal',
  size = '16px',
  stretch = '100%',
  opticalSizing = 'auto',
  variationSettings = 'normal',
  variant = 'normal',
  featureSettings = 'normal',
} = {}) {
  const props: FontProps = [
    ...[family, weight, style, size, stretch],
    ...[opticalSizing, variationSettings, variant, featureSettings],
  ] as unknown as FontProps
  return JSON.stringify(props)
}

/** Vite's CLI. */
export const viteBin = path.join(path.dirname(require.resolve('vite/package.json')), 'bin/vite.js')

/**
 * Builds the app in `root` with Vite's CLI, and returns what it logs: warnings go to stderr. Fails
 * with it when the build does.
 */
export async function viteBuild(
  root: string,
  { args = [], env = {} }: { args?: string[]; env?: Record<string, string> } = {},
) {
  const run = promisify(execFile)(process.execPath, [viteBin, 'build', ...args], {
    cwd: root,
    env: { ...process.env, ...env },
  })
  const { stdout, stderr } = await run.catch((error) => {
    throw new Error(stripVTControlCharacters(`${error.message}\n${error.stdout}`))
  })
  return stripVTControlCharacters(stdout + stderr)
}

/** The stylesheet of a build that has a single one. */
export async function builtCSS(outDir: string) {
  const assets = path.join(outDir, 'assets')
  const file = (await fs.readdir(assets)).find((file) => file.endsWith('.css'))!
  return fs.readFile(path.join(assets, file), 'utf8')
}

/** A new page that a build is served to, with the paths it requests and those not found. */
export async function servedPage(browser: Browser, outDir: string) {
  const page = await browser.newPage()
  const cdp = await page.context().newCDPSession(page)
  const requested: string[] = []
  const missing: string[] = []
  await page.route('**/*', async (route) => {
    const { pathname } = new URL(route.request().url())
    requested.push(pathname)
    const file = await resolveFile(outDir, decodeURIComponent(pathname))
    if (file) return route.fulfill({ path: file })
    missing.push(pathname)
    return route.fulfill({ status: 404 })
  })
  /** Loads a path, with its fonts. */
  const visit = async (pathname: string) => {
    await page.goto(`http://fixture.test${pathname}`, { waitUntil: 'networkidle' })
    await page.evaluate(() => document.fonts.ready)
  }
  return { page, cdp, requested, missing, visit }
}

type DOMNode = Awaited<ReturnType<typeof domRoot>>
const domRoot = async (cdp: CDPSession) =>
  (await cdp.send('DOM.getDocument', { depth: -1, pierce: true })).root

/** The text a node has of its own. */
const ownText = ({ children = [] }: DOMNode) =>
  children
    .filter((child) => child.nodeType === 3)
    .map((child) => child.nodeValue)
    .join('')
    .trim()

/** The elements with text of their own that a page may display. */
const hasText = (node: DOMNode) =>
  !['TITLE', 'SCRIPT', 'STYLE'].includes(node.nodeName) && !!ownText(node)

/** The elements of a page that `matches` takes, and the fonts Chromium draws their text with. */
export async function platformFonts(cdp: CDPSession, matches = hasText) {
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const elements: DOMNode[] = []
  const walk = (node: DOMNode) => {
    if (matches(node)) elements.push(node)
    const roots = node.shadowRoots?.filter((root) => root.shadowRootType === 'open') ?? []
    for (const child of [...roots, ...(node.children ?? [])]) walk(child)
  }
  walk(await domRoot(cdp))
  const result = []
  for (const node of elements) {
    const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId: node.nodeId })
    result.push({ node, text: ownText(node), fonts })
  }
  return result
}
