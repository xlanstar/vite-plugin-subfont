import fs from 'node:fs/promises'
import path from 'node:path'
import type { Browser, Page, Route } from 'playwright'
import { baseURL as toBaseURL, decodePath, relativeURL } from './css.js'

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

/**
 * The predefined counter styles, but the Latin and Greek ones: the characters they write numbers
 * with, and what follows them in a list marker, as Chromium draws them. Those of the numbers up to
 * 999, longer than any list is likely to be: the CJK ones have others for thousands and up. The
 * styles that end sooner, like cjk-earthly-branch, go on as cjk-decimal.
 */
function predefinedCounters() {
  const from = (first: number, count: number) =>
    String.fromCodePoint(...Array.from({ length: count }, (_, i) => first + i))
  const cjk = '〇一二三四五六七八九'
  const chinese = '零一二三四五六七八九十百'
  const hiragana =
    'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわゐゑをん'
  const katakana = hiragana.replace(/./g, (kana) => from(kana.codePointAt(0)! + 0x60, 1))
  const styles: Record<string, [symbols: string, suffix: string]> = {
    'cjk-decimal': [cjk, '、'],
    'cjk-earthly-branch': [`子丑寅卯辰巳午未申酉戌亥${cjk}`, '、'],
    'cjk-heavenly-stem': [`甲乙丙丁戊己庚辛壬癸${cjk}`, '、'],
    'cjk-ideographic': [chinese, '、'],
    'trad-chinese-informal': [chinese, '、'],
    'simp-chinese-informal': [chinese, '、'],
    'trad-chinese-formal': ['零壹貳參肆伍陸柒捌玖拾佰', '、'],
    'simp-chinese-formal': ['零壹贰叁肆伍陆柒捌玖拾佰', '、'],
    'japanese-informal': [`${cjk}十百`, '、'],
    'japanese-formal': ['零壱弐参四伍六七八九拾百', '、'],
    'korean-hangul-formal': ['영일이삼사오육칠팔구십백', ', '],
    'korean-hanja-informal': [chinese, ', '],
    'korean-hanja-formal': ['零壹貳參四五六七八九拾百', ', '],
    hiragana: [hiragana, '、'],
    'hiragana-iroha': [hiragana.slice(0, -1), '、'],
    katakana: [katakana, '、'],
    'katakana-iroha': [katakana.slice(0, -1), '、'],
    hangul: ['가나다라마바사아자차카타파하', '. '],
    'hangul-consonant': ['ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ', '. '],
    hebrew: ['אבגדהוזחטיכלמנסעפצקרשת', '. '],
    armenian: [from(0x531, 27), '. '],
    'upper-armenian': [from(0x531, 27), '. '],
    'lower-armenian': [from(0x561, 27), '. '],
    georgian: ['აბგდევზჱთიკლმნჲოპჟრსტჳფქღყშ', '. '],
    'ethiopic-numeric': [from(0x1369, 19), '/ '],
  }
  // The styles with ten digits, by their zero.
  const zeros =
    'arabic-indic 660 persian 6f0 urdu 6f0 devanagari 966 bengali 9e6 gurmukhi a66 gujarati ae6 ' +
    'oriya b66 tamil be6 telugu c66 kannada ce6 malayalam d66 thai e50 lao ed0 tibetan f20 ' +
    'myanmar 1040 khmer 17e0 cambodian 17e0 mongolian 1810'
  for (const [, type, zero] of zeros.matchAll(/(\S+) (\S+)/g)) {
    styles[type] = [from(parseInt(zero, 16), 10), '. ']
  }
  return styles
}

// The functions below run in the page, so they only use what is defined inside them.

function recordCanvasText() {
  const drawn = new Set<string>()
  Object.defineProperty(window, '__subfontCanvas', { value: drawn })
  const proto = CanvasRenderingContext2D.prototype
  for (const name of ['fillText', 'strokeText'] as const) {
    const draw = proto[name]
    proto[name] = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof draw>) {
      drawn.add(JSON.stringify([this.font, String(args[0])]))
      return draw.apply(this, args)
    }
  }
}

function collectText(predefined: ReturnType<typeof predefinedCounters>): [string, string][] {
  const texts = new Map<string, Set<string>>()
  // The element whose box a node is drawn in, and whose styles and language it inherits: its
  // slot, or the host of its shadow root. Null when it isn't drawn: beside a shadow root without
  // a slot, or in a slot that has others.
  const parentOf = (node: Element | Text): Element | null => {
    if (node.assignedSlot) return node.assignedSlot
    const parent = node.parentNode
    if (parent instanceof ShadowRoot) return parent.host
    if (!(parent instanceof Element) || parent.shadowRoot) return null
    return parent instanceof HTMLSlotElement && parent.assignedNodes().length ? null : parent
  }
  const language = (el: Element | null): string =>
    el ? (el.getAttribute('lang')?.toLowerCase() ?? language(parentOf(el))) : ''
  // The case of some letters depends on the language, like Turkish i and Greek accents.
  const locale = (el: Element) => {
    try {
      return Intl.getCanonicalLocales(language(el))[0] ?? 'en'
    } catch {
      return 'en'
    }
  }
  const upperCase = (text: string, el: Element) => text.toLocaleUpperCase(locale(el))
  const lowerCase = (text: string, el: Element) => text.toLocaleLowerCase(locale(el))
  // The letters browsers may draw decomposed text with, like `composed` in include.ts.
  const composed = (text: string) => {
    let letters = ''
    for (const [jamo] of text.matchAll(/[\u1100-\u11ff]+/g)) letters += jamo.normalize('NFC')
    for (const [marked] of text.matchAll(/.\p{M}+/gsu)) {
      const parts = [...marked.normalize('NFD')]
      for (let count = 2; count <= parts.length; count++) {
        letters += parts.slice(0, count).join('').normalize('NFC')
      }
    }
    return letters
  }
  // Those of FontProps, and the others that change the characters drawn.
  const fontProps = [
    'fontFamily',
    'fontWeight',
    'fontStyle',
    'fontSize',
    'fontStretch',
    'fontOpticalSizing',
    'fontVariationSettings',
    'fontVariant',
    'fontFeatureSettings',
  ] as const
  const drawnProps = [...fontProps, 'textTransform', 'fontVariantCaps'] as const
  type DrawnStyle = Record<(typeof drawnProps)[number], string>
  const add = (style: DrawnStyle, text: string, el: Element) => {
    const transform = style.textTransform
    if (transform === 'uppercase' || transform === 'capitalize') text += upperCase(text, el)
    if (transform === 'lowercase') text += lowerCase(text, el)
    // Drawn as smaller capitals when the font has no small ones.
    if (/caps|unicase/.test(style.fontVariantCaps)) text += upperCase(text, el)
    text += composed(text)
    const key = JSON.stringify(fontProps.map((prop) => style[prop]))
    const chars = texts.get(key) ?? texts.set(key, new Set()).get(key)!
    for (const char of text) chars.add(char)
  }
  // An element without a box (`display: contents`) draws its text in its nearest ancestor's.
  const visible = (el: Element | null): boolean =>
    el && getComputedStyle(el).display === 'contents'
      ? visible(parentOf(el))
      : !!el?.checkVisibility()
  // The page and the open shadow roots in it, each after the one its host is in.
  const roots: (Document | ShadowRoot)[] = [document]
  const elements: Element[] = []
  for (const root of roots) {
    for (const el of root.querySelectorAll(root === document ? 'html, body, body *' : '*')) {
      elements.push(el)
      if (el.shadowRoot) roots.push(el.shadowRoot)
    }
  }
  const unescape = (string: string) =>
    string
      .replace(/\\([\da-f]{1,6})\s?/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/\\(.)/g, '$1')
  // The bullets counters draw with the font. The disclosure triangles are shapes.
  const bullets: Record<string, string> = {
    disc: '•',
    circle: '◦',
    square: '■',
    'disclosure-open': '',
    'disclosure-closed': '',
  }
  // The @counter-style rules that apply in a root, by name as computed styles write it. More than
  // one may have it, in cascade layers. Without symbols, they aren't valid.
  type CounterRules = Map<string, CSSCounterStyleRule[]>
  const addCounterRules = (counterRules: CounterRules, sheet: CSSStyleSheet | null) => {
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSCounterStyleRule) {
          const { name, system, symbols, additiveSymbols } = rule
          if (!symbols && !additiveSymbols && !system.startsWith('extends')) continue
          const key = CSS.escape(name)
          counterRules.set(key, [...(counterRules.get(key) ?? []), rule])
        } else if (rule instanceof CSSImportRule) addCounterRules(counterRules, rule.styleSheet)
        else if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue
        else if (rule instanceof CSSGroupingRule) walk(rule.cssRules)
      }
    }
    if (!sheet || !matchMedia(sheet.media.mediaText).matches) return
    try {
      walk(sheet.cssRules)
    } catch {
      // From another origin, see collectFaces.
    }
  }
  // Those of a shadow root come before those of the root its host is in.
  const counterRulesIn = new Map<Node, CounterRules>()
  for (const root of roots) {
    const own: CounterRules = new Map()
    for (const sheet of [...root.styleSheets, ...root.adoptedStyleSheets]) {
      addCounterRules(own, sheet)
    }
    const outer = root instanceof ShadowRoot ? counterRulesIn.get(root.host.getRootNode()) : []
    counterRulesIn.set(root, new Map([...(outer ?? []), ...own]))
  }
  // The strings and identifiers of a descriptor of @counter-style, without its numbers.
  const symbolsOf = (value: string) =>
    [...value.matchAll(/"((?:[^"\\]|\\.)*)"|([^\s",]+)/g)]
      .map(([, string, name = '']) => string ?? (/^\d+$/.test(name) ? '' : name))
      .map(unescape)
      .join('')
  // The characters a counter style writes numbers with, and those around them in a marker.
  interface Counter {
    symbols: string
    prefix: string
    suffix: string
  }
  const counter = (type: string, el: Element, seen: string[] = []): Counter => {
    const rules = seen.includes(type) ? [] : counterRulesIn.get(el.getRootNode())?.get(type)
    if (rules?.length) {
      const styles = rules.map((rule) => customCounter(rule, el, [...seen, type]))
      const all = (part: keyof Counter) => styles.map((style) => style[part]).join('')
      return { symbols: all('symbols'), prefix: all('prefix'), suffix: all('suffix') }
    }
    if (type === 'none') return { symbols: '', prefix: '', suffix: '' }
    const inline = /^symbols\((\w*)(.*)\)$/.exec(type)
    let [symbols, suffix] = predefined[type] ?? ['0123456789', '. ']
    if (type in bullets) [symbols, suffix] = [bullets[type], ' ']
    if (inline) {
      suffix = ' '
      symbols = symbolsOf(inline[2]) + (inline[1] === 'fixed' ? symbols : '')
    }
    // The letters of any number.
    if (/^(lower|upper)-roman$/.test(type)) symbols = 'ivxlcdmIVXLCDM'
    if (/^(lower|upper)-(alpha|latin)$/.test(type)) {
      symbols = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'
    }
    if (type === 'lower-greek') symbols = 'αβγδεζηθικλμνξοπρστυφχψω'
    return { symbols, prefix: '', suffix }
  }
  const customCounter = (rule: CSSCounterStyleRule, el: Element, seen: string[]): Counter => {
    const { system, symbols, additiveSymbols, negative, pad, range, fallback } = rule
    const extended = /^extends (.+)/.exec(system)?.[1]
    const base = counter(extended ?? 'decimal', el, seen)
    // It can't write every number of a list: the others are in its fallback.
    const partial =
      system.startsWith('fixed') ||
      (range && !/^(auto|(infinite|-\d+|0|1) infinite)$/.test(range)) ||
      (additiveSymbols && !/\b1 /.test(additiveSymbols))
    return {
      symbols:
        (extended ? base.symbols : '') +
        [symbols, additiveSymbols, negative, pad].map(symbolsOf).join('') +
        (partial ? counter(fallback || 'decimal', el, seen).symbols : ''),
      prefix: rule.prefix ? symbolsOf(rule.prefix) : base.prefix,
      suffix: rule.suffix ? symbolsOf(rule.suffix) : base.suffix,
    }
  }
  // The quotes Chromium draws under `quotes: auto`, by language.
  const autoQuotes: [RegExp, string][] = [
    [/^(fr|fa)\b/, '«»‹›'],
    [/^(de|cs|sk|hr|sl|et)\b/, '„“‚‘'],
    [/^(pl|ro|hu)\b/, '„”«»'],
    [/^(ru|uk)\b/, '«»„“'],
    [/^(bg|lt)\b/, '„“'],
    [/^sr\b/, '„”’'],
    [/^(it|el|ca|pt-pt)\b/, '«»“”'],
    [/^(nb|no)\b/, '«»‘’'],
    [/^(ja|zh-hant)\b/, '「」『』'],
  ]
  const quotes = (value: string, el: Element) => {
    if (value !== 'auto') return content(value, el)
    const lang = language(el)
    return autoQuotes.find(([languages]) => languages.test(lang))?.[1] ?? '“”‘’'
  }
  // CSS `content`: its strings, attr() values, counters and quotes, but not the strings of its
  // images nor its alternative text, after a slash.
  const content = (value: string, el: Element, quotesValue = 'none'): string =>
    [
      ...value.matchAll(
        /(?:url|type)\("(?:[^"\\]|\\.)*"\)|\/ (?:"|counter)[^]*|"((?:[^"\\]|\\.)*)"|attr\(\s*([\w-]+)\s*\)|counters?\(\s*[^\s,)]+\s*(?:,\s*"((?:[^"\\]|\\.)*)"\s*)?(?:,\s*(symbols\((?:"(?:[^"\\]|\\.)*"|[^")])*\)|[^\s,)]+)\s*)?\)|(?:open|close)-quote/g,
      ),
    ]
      .map(([token, string, attr, separator = '', type = 'decimal']) => {
        if (string !== undefined) return unescape(string)
        if (attr) return el.getAttribute(attr) ?? ''
        if (token.startsWith('counter')) return unescape(separator) + counter(type, el).symbols
        return token.endsWith('-quote') ? quotes(quotesValue, el) : ''
      })
      .join('')
  // List markers without `content`: a counter style, or a "string". The bullets are shapes here.
  const marker = (type: string, el: Element) => {
    if (type.startsWith('"')) return content(type, el)
    if (type in bullets) return ''
    const { symbols, prefix, suffix } = counter(type, el)
    return prefix + symbols + suffix
  }
  // The fields that show their value in another way, or not at all.
  const undrawnValues = ['checkbox', 'radio', 'range', 'color', 'file', 'image']
  const fieldText = (el: HTMLInputElement | HTMLTextAreaElement, style: CSSStyleDeclaration) => {
    if (undrawnValues.includes(el.type)) return ''
    // A bullet for each character of a password, typed ones too.
    const mask = bullets[style.getPropertyValue('-webkit-text-security')]
    if (mask) return mask
    // Chromium's labels, in the scan's language.
    if (el.type === 'submit' && !el.hasAttribute('value')) return 'Submit'
    if (el.type === 'reset' && !el.hasAttribute('value')) return 'Reset'
    return el.value
  }

  // The blocks ::first-letter and ::first-line apply to. Without a rule for them, they have the
  // style of the block, or of the element the first letter is in.
  const blockDisplay = /^(block|flow-root|list-item|inline-block|table-cell|table-caption)$/
  const inlineDisplay = /^(inline|contents|ruby|ruby-text)$/
  const drawnAlike = (a: DrawnStyle, b: DrawnStyle) =>
    drawnProps.every((prop) => a[prop] === b[prop])
  // The style of the first line an element may be in, and that of its block, when they differ.
  const firstLines = new Map<Element, [line: DrawnStyle, block: DrawnStyle] | undefined>()
  const firstLine = (el: Element): [line: DrawnStyle, block: DrawnStyle] | undefined => {
    if (firstLines.has(el)) return firstLines.get(el)
    const style = getComputedStyle(el)
    let styles: [DrawnStyle, DrawnStyle] | undefined
    if (inlineDisplay.test(style.display)) {
      const parent = parentOf(el)
      styles = parent ? firstLine(parent) : undefined
    } else if (blockDisplay.test(style.display)) {
      const line = getComputedStyle(el, '::first-line')
      if (!drawnAlike(line, style)) styles = [line, style]
    }
    firstLines.set(el, styles)
    return styles
  }
  // Adds text that may be in the first line of its block, whose elements inherit its style: the
  // properties they have like the block are taken as inherited, and other sizes as relative ones.
  const addInLine = (style: DrawnStyle, text: string, el: Element) => {
    add(style, text, el)
    const [line, block] = firstLine(el) ?? []
    if (!text || !line || !block) return
    const inLine = Object.fromEntries(
      drawnProps.map((prop) => [prop, style[prop] === block[prop] ? line[prop] : style[prop]]),
    ) as DrawnStyle
    const [size, lineSize, blockSize] = [style, line, block].map((s) => parseFloat(s.fontSize))
    if (size !== blockSize) inLine.fontSize = `${(size * lineSize) / blockSize}px`
    add(inLine, text, el)
  }
  // The text of ::before or ::after, and its style.
  const generated = (el: Element, pseudo: '::before' | '::after') => {
    const style = getComputedStyle(el, pseudo)
    return [style, content(style.content, el, style.quotes)] as const
  }
  // The first letter of an element with the punctuation around it in its text node, or the whole
  // ::before or ::after it is in.
  const firstLetter = (el: Element): string => {
    if (!visible(el)) return ''
    const [, before] = generated(el, '::before')
    if (before.trim()) return before
    const slotted = el instanceof HTMLSlotElement ? el.assignedNodes() : []
    for (const node of slotted.length ? slotted : (el.shadowRoot ?? el).childNodes) {
      if (node instanceof Element) {
        const { float, position } = getComputedStyle(node)
        // Out of the line.
        if (float !== 'none' || position === 'absolute' || position === 'fixed') continue
        const letter = firstLetter(node)
        if (letter) return letter
      } else if (node instanceof Text && node.data.trim()) {
        const [start] = /^[\s\p{P}]*/u.exec(node.data)!
        const rest = node.data.slice(start.length)
        const [letter] = new Intl.Segmenter().segment(rest)
        const end = /^(?:[\u2000-\u200a\u202f]*[\p{Pe}\p{Pi}\p{Pf}\p{Po}])*/u.exec(
          rest.slice(letter?.segment.length),
        )!
        return start.trim() + (letter?.segment ?? '') + end[0]
      }
    }
    return generated(el, '::after')[1]
  }

  const textNodes = roots.flatMap((root) => {
    const nodes: Text[] = []
    const start = root === document ? document.body : root
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) nodes.push(walker.currentNode as Text)
    return nodes
  })
  for (const node of textNodes) {
    const el = parentOf(node)
    if (!el || !visible(el)) continue
    const style = getComputedStyle(el)
    const text = node.data
    addInLine(style, text, el)
    // Broken with a hyphen, or a hyphen-minus when the font has none.
    const hyphenated = style.hyphens === 'auto' || text.includes('\u00ad')
    if (hyphenated && style.hyphens !== 'none') addInLine(style, '\u2010-', el)
  }
  for (const el of elements) {
    if (!visible(el)) continue
    const elStyle = getComputedStyle(el)
    const { display, textOverflow, webkitLineClamp } = elStyle
    // Cut with an ellipsis, or periods when the font has none.
    if (display !== 'contents' && (textOverflow === 'ellipsis' || webkitLineClamp !== 'none')) {
      addInLine(elStyle, '….', el)
    }
    for (const pseudo of ['::before', '::after'] as const) {
      addInLine(...generated(el, pseudo), el)
    }
    if (blockDisplay.test(display)) {
      const style = getComputedStyle(el, '::first-letter')
      if (!drawnAlike(style, elStyle)) add(style, firstLetter(el), el)
    }
    if (display.includes('list-item')) {
      const style = getComputedStyle(el, '::marker')
      add(
        style,
        style.content === 'normal' ? marker(style.listStyleType, el) : content(style.content, el),
        el,
      )
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      add(elStyle, fieldText(el, elStyle), el)
      add(getComputedStyle(el, '::placeholder'), el.placeholder, el)
    }
    // A closed select draws the option chosen in its own font, though options aren't visible.
    if (el instanceof HTMLSelectElement) {
      for (const option of el.options) add(elStyle, option.label, el)
    }
  }
  const probe = document.body.appendChild(document.createElement('span'))
  const canvas = (window as unknown as { __subfontCanvas: Set<string> }).__subfontCanvas
  for (const entry of canvas) {
    const [font, text] = JSON.parse(entry) as [string, string]
    probe.style.font = font
    add(getComputedStyle(probe), text, probe)
  }
  probe.remove()
  return [...texts].map(([key, chars]) => [key, [...chars].join('')])
}

function collectFaces(): Face[] {
  const faces: Face[] = []
  const unquote = (value: string) => value.replace(/(?:^["'])|(?:["']$)/g, '')
  const walk = (rules: CSSRuleList, base: string) => {
    for (const rule of rules) {
      if (rule instanceof CSSFontFaceRule) {
        const get = (name: string) => rule.style.getPropertyValue(name)
        const url = /url\(\s*["']?([^"')]+)/.exec(get('src'))?.[1]
        if (!url) continue
        const { origin, pathname, protocol } = new URL(url, base)
        faces.push({
          family: unquote(get('font-family')),
          style: get('font-style') || 'normal',
          weight: get('font-weight') || 'auto',
          stretch: get('font-stretch') || 'auto',
          unicodeRange: get('unicode-range'),
          // Inlined fonts are only told apart from the others.
          url: protocol === 'data:' ? 'data:' : origin + pathname,
        })
      } else if (rule instanceof CSSImportRule) {
        if (rule.styleSheet) walkSheet(rule.styleSheet, base)
      } else if (rule instanceof CSSGroupingRule) walk(rule.cssRules, base)
    }
  }
  const walkSheet = (sheet: CSSStyleSheet, base: string) => {
    try {
      walk(sheet.cssRules, sheet.href ?? base)
    } catch {
      // From another origin, which the scan doesn't load.
    }
  }
  // Not those of shadow roots, whose rules define no font.
  for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
    walkSheet(sheet, document.baseURI)
  }
  return faces
}

/** Widths on both sides of every width media query, plus a phone and a wide screen. */
function breakpoints() {
  const widths = new Set([320, 1920])
  // Chromium's own limit.
  const maxWidth = 10_000_000
  const add = (condition: string) => {
    if (!condition.includes('width')) return
    for (const [, n, unit] of condition.matchAll(/([\d.]+)(px|r?em)/g)) {
      const px = Math.ceil(Number(n) * (unit === 'px' ? 1 : 16))
      for (const width of [px - 1, px]) {
        if (width > 0 && width <= maxWidth) widths.add(width)
      }
    }
  }
  const walk = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule) add(rule.conditionText)
      if (rule instanceof CSSImportRule) {
        add(rule.media.mediaText)
        if (rule.styleSheet) walkSheet(rule.styleSheet)
      }
      // Style rules too, for the media queries nested in them.
      if (rule instanceof CSSGroupingRule || rule instanceof CSSStyleRule) walk(rule.cssRules)
    }
  }
  const walkSheet = (sheet: CSSStyleSheet) => {
    try {
      walk(sheet.cssRules)
    } catch {
      // From another origin, see collectFaces.
    }
  }
  const walkRoot = (root: Document | ShadowRoot) => {
    for (const sheet of [...root.styleSheets, ...root.adoptedStyleSheets]) walkSheet(sheet)
    for (const el of root.querySelectorAll('*')) {
      if (el.shadowRoot) walkRoot(el.shadowRoot)
    }
  }
  walkRoot(document)
  // Above the widest too, when it is wider than the wide screen.
  const widest = Math.max(...widths)
  if (widest > 1920 && widest < maxWidth) widths.add(widest + 1)
  return [...widths].sort((a, b) => a - b)
}
