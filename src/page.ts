import type { Face } from './scan.js'

// The functions the scan runs in the page. Playwright sends each as its source, from toString(),
// so they can only use their arguments and what is defined inside them, not each other nor this
// module's: that is why collectText holds all of its helpers. Types are erased, so they are shared.

/** Records what canvases draw, before the page's scripts run, for collectText. */
export function recordCanvasText() {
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

/**
 * The text the page draws now, by font properties: each key and its characters.
 *
 * @param predefined See predefinedCounters.
 */
export function collectText(
  predefined: ReturnType<typeof predefinedCounters>,
): [key: string, chars: string][] {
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
  // The bullets counters draw with the font. The disclosure triangles are shapes.
  const bullets: Record<string, string> = {
    disc: '•',
    circle: '◦',
    square: '■',
    'disclosure-open': '',
    'disclosure-closed': '',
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
  // The fields that show their value in another way, or not at all.
  const undrawnValues = ['checkbox', 'radio', 'range', 'color', 'file', 'image']
  // The blocks ::first-letter and ::first-line apply to. Without a rule for them, they have the
  // style of the block, or of the element the first letter is in.
  const blockDisplay = /^(block|flow-root|list-item|inline-block|table-cell|table-caption)$/
  const inlineDisplay = /^(inline|contents|ruby|ruby-text)$/

  const texts = new Map<string, Set<string>>()
  const { roots, elements } = openRoots()
  const counterRulesIn = new Map<Node, CounterRules>()
  /** The style of the first line an element may be in, and that of its block, when they differ. */
  type FirstLine = [line: DrawnStyle, block: DrawnStyle] | undefined
  const firstLines = new Map<Element, FirstLine>()

  // What these call is defined below, by topic.
  roots.forEach(readCounterRules)
  roots.flatMap(textNodesIn).forEach(addTextNode)
  elements.forEach(addElement)
  addCanvasText()
  return [...texts].map(([key, chars]) => [key, [...chars].join('')])

  // The tree.

  /** The page and the open shadow roots in it, each after the one its host is in. */
  function openRoots() {
    const roots: (Document | ShadowRoot)[] = [document]
    const elements: Element[] = []
    for (const root of roots) {
      for (const el of root.querySelectorAll(root === document ? 'html, body, body *' : '*')) {
        elements.push(el)
        if (el.shadowRoot) roots.push(el.shadowRoot)
      }
    }
    return { roots, elements }
  }

  function textNodesIn(root: Document | ShadowRoot) {
    const nodes: Text[] = []
    const start = root === document ? document.body : root
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_TEXT)
    while (walker.nextNode()) nodes.push(walker.currentNode as Text)
    return nodes
  }

  /**
   * The element whose box a node is drawn in, and whose styles and language it inherits: its slot,
   * or the host of its shadow root. Null when it isn't drawn: beside a shadow root without a slot,
   * or in a slot that has others.
   */
  function parentOf(node: Element | Text): Element | null {
    if (node.assignedSlot) return node.assignedSlot
    const parent = node.parentNode
    if (parent instanceof ShadowRoot) return parent.host
    if (!(parent instanceof Element) || parent.shadowRoot) return null
    return parent instanceof HTMLSlotElement && parent.assignedNodes().length ? null : parent
  }

  /** An element without a box (`display: contents`) draws its text in its nearest ancestor's. */
  function visible(el: Element | null): boolean {
    return el && getComputedStyle(el).display === 'contents'
      ? visible(parentOf(el))
      : !!el?.checkVisibility()
  }

  function language(el: Element | null): string {
    return el ? (el.getAttribute('lang')?.toLowerCase() ?? language(parentOf(el))) : ''
  }

  // The characters drawn.

  function add(style: DrawnStyle, text: string, el: Element) {
    const key = JSON.stringify(fontProps.map((prop) => style[prop]))
    const chars = texts.get(key) ?? texts.set(key, new Set()).get(key)!
    const cased = text + otherCases(style, text, el)
    for (const char of cased + composed(cased)) chars.add(char)
  }

  /** The letters a text is drawn with in another case. */
  function otherCases(style: DrawnStyle, text: string, el: Element) {
    const transform = style.textTransform
    let letters = ''
    if (transform === 'uppercase' || transform === 'capitalize') letters += upperCase(text, el)
    if (transform === 'lowercase') letters += text.toLocaleLowerCase(locale(el))
    // Drawn as smaller capitals when the font has no small ones.
    if (/caps|unicase/.test(style.fontVariantCaps)) letters += upperCase(text + letters, el)
    return letters
  }

  function upperCase(text: string, el: Element) {
    return text.toLocaleUpperCase(locale(el))
  }

  /** The case of some letters depends on the language, like Turkish i and Greek accents. */
  function locale(el: Element) {
    try {
      return Intl.getCanonicalLocales(language(el))[0] ?? 'en'
    } catch {
      return 'en'
    }
  }

  /** The letters browsers may draw decomposed text with, like `composed` in include.ts. */
  function composed(text: string) {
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

  /**
   * Adds text that may be in the first line of its block, whose elements inherit its style: the
   * properties they have like the block are taken as inherited, and other sizes as relative ones.
   */
  function addInLine(style: DrawnStyle, text: string, el: Element) {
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

  function firstLine(el: Element): FirstLine {
    if (firstLines.has(el)) return firstLines.get(el)
    const style = getComputedStyle(el)
    let styles: FirstLine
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

  function drawnAlike(a: DrawnStyle, b: DrawnStyle) {
    return drawnProps.every((prop) => a[prop] === b[prop])
  }

  // What the page draws.

  function addTextNode(node: Text) {
    const el = parentOf(node)
    if (!el || !visible(el)) return
    const style = getComputedStyle(el)
    const text = node.data
    addInLine(style, text, el)
    // Broken with a hyphen, or a hyphen-minus when the font has none.
    const hyphenated = style.hyphens === 'auto' || text.includes('\u00ad')
    if (hyphenated && style.hyphens !== 'none') addInLine(style, '\u2010-', el)
  }

  /** Adds what an element draws besides its text nodes. */
  function addElement(el: Element) {
    if (!visible(el)) return
    const style = getComputedStyle(el)
    const { display, textOverflow, webkitLineClamp } = style
    // Cut with an ellipsis, or periods when the font has none.
    if (display !== 'contents' && (textOverflow === 'ellipsis' || webkitLineClamp !== 'none')) {
      addInLine(style, '….', el)
    }
    addInLine(...generated(el, '::before'), el)
    addInLine(...generated(el, '::after'), el)
    if (blockDisplay.test(display)) {
      const letterStyle = getComputedStyle(el, '::first-letter')
      if (!drawnAlike(letterStyle, style)) add(letterStyle, firstLetter(el), el)
    }
    if (display.includes('list-item')) addMarker(el)
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      add(style, fieldText(el, style), el)
      add(getComputedStyle(el, '::placeholder'), el.placeholder, el)
    }
    // A closed select draws the option chosen in its own font, though options aren't visible.
    if (el instanceof HTMLSelectElement) {
      for (const option of el.options) add(style, option.label, el)
    }
  }

  function addCanvasText() {
    const probe = document.body.appendChild(document.createElement('span'))
    const canvas = (window as unknown as { __subfontCanvas: Set<string> }).__subfontCanvas
    for (const entry of canvas) {
      const [font, text] = JSON.parse(entry) as [string, string]
      probe.style.font = font
      add(getComputedStyle(probe), text, probe)
    }
    probe.remove()
  }

  function fieldText(el: HTMLInputElement | HTMLTextAreaElement, style: CSSStyleDeclaration) {
    if (undrawnValues.includes(el.type)) return ''
    // A bullet for each character of a password, typed ones too.
    const mask = bullets[style.getPropertyValue('-webkit-text-security')]
    if (mask) return mask
    // Chromium's labels, in the scan's language.
    if (el.type === 'submit' && !el.hasAttribute('value')) return 'Submit'
    if (el.type === 'reset' && !el.hasAttribute('value')) return 'Reset'
    return el.value
  }

  // The first letter.

  /**
   * The first letter of an element with the punctuation around it in its text node, or the whole
   * ::before or ::after it is in.
   */
  function firstLetter(el: Element): string {
    if (!visible(el)) return ''
    const [, before] = generated(el, '::before')
    if (before.trim()) return before
    const slotted = el instanceof HTMLSlotElement ? el.assignedNodes() : []
    for (const node of slotted.length ? slotted : (el.shadowRoot ?? el).childNodes) {
      const letter = firstLetterIn(node)
      if (letter) return letter
    }
    return generated(el, '::after')[1]
  }

  function firstLetterIn(node: Node) {
    if (node instanceof Text) return node.data.trim() && firstLetterOf(node.data)
    if (!(node instanceof Element)) return ''
    const { float, position } = getComputedStyle(node)
    // Out of the line.
    if (float !== 'none' || position === 'absolute' || position === 'fixed') return ''
    return firstLetter(node)
  }

  function firstLetterOf(text: string) {
    const [start] = /^[\s\p{P}]*/u.exec(text)!
    const rest = text.slice(start.length)
    const [letter] = new Intl.Segmenter().segment(rest)
    const end = /^(?:[\u2000-\u200a\u202f]*[\p{Pe}\p{Pi}\p{Pf}\p{Po}])*/u.exec(
      rest.slice(letter?.segment.length),
    )!
    return start.trim() + (letter?.segment ?? '') + end[0]
  }

  // Generated content.

  /** The style of ::before or ::after, and its text. */
  function generated(el: Element, pseudo: '::before' | '::after') {
    const style = getComputedStyle(el, pseudo)
    return [style, content(style.content, el, style.quotes)] as const
  }

  /**
   * CSS `content`: its strings, attr() values, counters and quotes, but not the strings of its
   * images nor its alternative text, after a slash.
   */
  function content(value: string, el: Element, quotesValue = 'none'): string {
    return [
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
  }

  function unescape(string: string) {
    return string
      .replace(/\\([\da-f]{1,6})\s?/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/\\(.)/g, '$1')
  }

  function quotes(value: string, el: Element) {
    if (value !== 'auto') return content(value, el)
    const lang = language(el)
    return autoQuotes.find(([languages]) => languages.test(lang))?.[1] ?? '“”‘’'
  }

  // List markers and counters.

  function addMarker(el: Element) {
    const style = getComputedStyle(el, '::marker')
    const text =
      style.content === 'normal' ? marker(style.listStyleType, el) : content(style.content, el)
    add(style, text, el)
  }

  /** Markers without `content`: a counter style, or a "string". The bullets are shapes here. */
  function marker(type: string, el: Element) {
    if (type.startsWith('"')) return content(type, el)
    if (Object.hasOwn(bullets, type)) return ''
    const { symbols, prefix, suffix } = counter(type, el)
    return prefix + symbols + suffix
  }

  function counter(type: string, el: Element, seen: string[] = []): Counter {
    const rules = seen.includes(type) ? [] : counterRulesIn.get(el.getRootNode())?.get(type)
    if (!rules?.length) return builtInCounter(type)
    const styles = rules.map((rule) => customCounter(rule, el, [...seen, type]))
    const all = (part: keyof Counter) => styles.map((style) => style[part]).join('')
    return { symbols: all('symbols'), prefix: all('prefix'), suffix: all('suffix') }
  }

  function builtInCounter(type: string): Counter {
    if (type === 'none') return { symbols: '', prefix: '', suffix: '' }
    const inline = /^symbols\((\w*)(.*)\)$/.exec(type)
    let [symbols, suffix] = Object.hasOwn(predefined, type)
      ? predefined[type]
      : ['0123456789', '. ']
    if (Object.hasOwn(bullets, type)) [symbols, suffix] = [bullets[type], ' ']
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

  function customCounter(rule: CSSCounterStyleRule, el: Element, seen: string[]): Counter {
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

  /** The strings and identifiers of a descriptor of @counter-style, without its numbers. */
  function symbolsOf(value: string) {
    return [...value.matchAll(/"((?:[^"\\]|\\.)*)"|([^\s",]+)/g)]
      .map(([, string, name = '']) => string ?? (/^\d+$/.test(name) ? '' : name))
      .map(unescape)
      .join('')
  }

  /**
   * Reads the @counter-style rules that apply in a root. Those of a shadow root come before those
   * of the root its host is in.
   */
  function readCounterRules(root: Document | ShadowRoot) {
    const own: CounterRules = new Map()
    for (const sheet of [...root.styleSheets, ...root.adoptedStyleSheets]) {
      addCounterRules(own, sheet)
    }
    const outer = root instanceof ShadowRoot ? counterRulesIn.get(root.host.getRootNode()) : []
    counterRulesIn.set(root, new Map([...(outer ?? []), ...own]))
  }

  function addCounterRules(counterRules: CounterRules, sheet: CSSStyleSheet | null) {
    if (!sheet || !matchMedia(sheet.media.mediaText).matches) return
    const walk = (rules: CSSRuleList) => {
      for (const rule of rules) {
        if (rule instanceof CSSCounterStyleRule) addCounterRule(counterRules, rule)
        else if (rule instanceof CSSImportRule) addCounterRules(counterRules, rule.styleSheet)
        else if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue
        else if (rule instanceof CSSGroupingRule) walk(rule.cssRules)
      }
    }
    try {
      walk(sheet.cssRules)
    } catch {
      // From another origin, see collectFaces.
    }
  }

  function addCounterRule(counterRules: CounterRules, rule: CSSCounterStyleRule) {
    const { name, system, symbols, additiveSymbols } = rule
    // Not valid without symbols.
    if (!symbols && !additiveSymbols && !system.startsWith('extends')) return
    const key = CSS.escape(name)
    counterRules.set(key, [...(counterRules.get(key) ?? []), rule])
  }
}

/** The characters a counter style writes numbers with, and those around them in a marker. */
interface Counter {
  symbols: string
  prefix: string
  suffix: string
}
/**
 * @counter-style rules by name, as computed styles write it. More than one may have it, in
 * cascade layers.
 */
type CounterRules = Map<string, CSSCounterStyleRule[]>

/** The @font-face rules of the page, in order. */
export function collectFaces(): Face[] {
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
export function breakpoints() {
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

/**
 * The predefined counter styles, but the Latin and Greek ones: the characters they write numbers
 * with, and what follows them in a list marker, as Chromium draws them. Those of the numbers up to
 * 999, longer than any list is likely to be: the CJK ones have others for thousands and up. The
 * styles that end sooner, like cjk-earthly-branch, go on as cjk-decimal.
 *
 * Built in Node, once for all pages, and passed to collectText.
 */
export function predefinedCounters() {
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
