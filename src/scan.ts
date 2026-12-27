import fs from 'node:fs/promises'
import path from 'node:path'
import type { Browser, Page, Route } from 'playwright'
import { baseURL as toBaseURL, decodePath, relativeURL } from './css.js'
import {
  breakpoints,
  collectFaces,
  collectText,
  predefinedCounters,
  recordCanvasText,
} from './page.js'

// Chromium loads every page of the build at each breakpoint and records the text it draws, by
// font properties, and the @font-face rules it can draw it with.

/** A computed style's font properties, as a key, and the characters drawn with them. */
export type Texts = Map<string, Set<string>>
export type FontProps = [
  family: string,
  weight: string,
  style: string,
  size: string,
  stretch: string,
  opticalSizing: string,
  variationSettings: string,
  variant: string,
  featureSettings: string,
]
export interface Face {
  family: string
  style: string
  /** One or two values; `auto` when the rule has none. */
  weight: string
  /** Like `weight`. */
  stretch: string
  unicodeRange: string
  /**
   * The font's URL, made relative to the build's base when it belongs to the build; `data:` for
   * an inlined font.
   */
  url: string
}
/** The pages with the same @font-face rules in the same order, and the text they draw. */
export interface PageGroup {
  faces: Face[]
  texts: Texts
}

/**
 * Returns the pages by group: the rules of one don't draw the text of another.
 *
 * @param base The build's `base`; pages and assets are served under it.
 * @param click Elements clicked one at a time at every width, so the text they reveal is scanned too.
 */
export async function scan(outDir: string, base: string, click?: string): Promise<PageGroup[]> {
  const baseURL = toBaseURL(base)
  const browser = await launch()
  try {
    // Reduced motion shows each animation's end state at once.
    // Service workers would answer the pages' requests before the route does.
    const context = await browser.newContext({ reducedMotion: 'reduce', serviceWorkers: 'block' })
    await context.route('**/*', (route) => serve(route, outDir, baseURL))
    await context.addInitScript(recordCanvasText)
    const page = await context.newPage()

    const groups = new Map<string, PageGroup>()
    const counters = predefinedCounters()
    const collect = async (texts: Texts) => {
      for (const [key, chars] of await page.evaluate(collectText, counters)) {
        const set = texts.get(key) ?? texts.set(key, new Set()).get(key)!
        for (const char of chars) set.add(char)
      }
    }

    for (const pathname of await pages(outDir)) {
      await page.goto(new URL(pathname, baseURL).href, { waitUntil: 'networkidle' })
      const faces = await page.evaluate(collectFaces)
      for (const face of faces) {
        if (face.url.startsWith(baseURL.href)) face.url = relativeURL(new URL(face.url), baseURL)
      }
      const key = JSON.stringify(faces)
      const { texts } = groups.get(key) ?? groups.set(key, { faces, texts: new Map() }).get(key)!
      for (const width of await page.evaluate(breakpoints)) {
        await page.setViewportSize({ width, height: 900 })
        await settle(page)
        await collect(texts)
        if (!click) continue
        // One per frame: a state only some clicks reach, like a middle tab, may draw text.
        const count = await page.locator(click).count()
        for (let i = 0; i < count; i++) {
          await page.evaluate(
            ([selector, i]) => document.querySelectorAll<HTMLElement>(selector)[i]?.click(),
            [click, i] as const,
          )
          await settle(page)
          await collect(texts)
        }
      }
    }
    return [...groups.values()]
  } finally {
    await browser.close()
  }
}

async function launch(): Promise<Browser> {
  let playwright: typeof import('playwright')
  try {
    playwright = await import('playwright')
  } catch (error) {
    throw new Error(
      'vite-plugin-subfont needs Playwright to scan the pages: install the `playwright` package, then run `npx playwright install chromium`. ' +
        'Or keep only the characters of `include` and `text`, with `scan: false`.',
      { cause: error },
    )
  }
  try {
    return await playwright.chromium.launch()
  } catch (error) {
    throw new Error(
      'vite-plugin-subfont could not launch Chromium. Install it with `npx playwright install chromium` ' +
        '(in Docker: `npx playwright install --with-deps --only-shell chromium`).\n' +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    )
  }
}

/** Serves the build like a static file server, without opening a port. */
async function serve(route: Route, outDir: string, baseURL: URL) {
  const url = new URL(route.request().url())
  if (url.origin !== baseURL.origin || !url.pathname.startsWith(baseURL.pathname)) {
    return route.abort()
  }
  const file = await resolveFile(outDir, decodePath(url.pathname.slice(baseURL.pathname.length)))
  if (!file) return route.fulfill({ status: 404 })
  // Without a charset, Chromium guesses that of a page with no `<meta charset>`.
  const contentType = file.endsWith('.html') ? 'text/html; charset=utf-8' : undefined
  return route.fulfill({ path: file, contentType })
}

/** The file in outDir a static file server answers a URL path with: `a`, `a/index.html` or `a.html`. */
export async function resolveFile(outDir: string, pathname: string): Promise<string | undefined> {
  for (const candidate of [pathname, path.join(pathname, 'index.html'), `${pathname}.html`]) {
    const file = path.join(outDir, candidate)
    if (file.startsWith(outDir + path.sep) && (await fs.stat(file).catch(() => null))?.isFile()) {
      return file
    }
  }
}

/**
 * Every HTML file, as an encoded URL path relative to the base: `a/index.html` → `a`, `a.html` →
 * `a`, or `a.html` when both are there.
 */
async function pages(outDir: string) {
  const files = new Set(
    (await fs.readdir(outDir, { recursive: true })).map((file) => file.split(path.sep).join('/')),
  )
  return [...files]
    .filter((file) => file.endsWith('.html'))
    .map((file) => {
      const folder = file.replace(/(^|\/)index\.html$/, '')
      if (folder !== file) return folder
      const name = file.replace(/\.html$/, '')
      return files.has(`${name}/index.html`) ? file : name
    })
    .map((file) => file.split('/').map(encodeURIComponent).join('/'))
}

/** Waits for layout, resize observers and the frame they schedule. */
function settle(page: Page) {
  return page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
}
