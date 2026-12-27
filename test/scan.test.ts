import path from 'node:path'
import { chromium } from 'playwright'
import { describe, expect, test } from 'vitest'
import { type FontProps, resolveFile, scan } from '../dist/scan.js'
import { folder, sortedChars, withFolder } from './helpers.js'

// Scans small builds, written to temporary folders.

const html = (body: string, css = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`

const scanFiles = (
  files: Record<string, string>,
  { base = '/', click }: { base?: string; click?: string } = {},
) => withFolder(files, (dir) => scan(dir, base, click))

type Scan = Awaited<ReturnType<typeof scan>>
/** The characters drawn in a font-family, sorted, without spaces. */
const textIn = (groups: Scan, family: string) =>
  sortedChars(
    groups
      .flatMap(({ texts }) => [...texts])
      .filter(([key]) => (JSON.parse(key) as FontProps)[0] === family)
      .flatMap(([, chars]) => [...chars])
      .join('')
      .replace(/\s/g, ''),
  )
/** The characters drawn in F by a page, sorted, without spaces. */
const drawn = async (body: string, css = '', click?: string) =>
  textIn(await scanFiles({ 'index.html': html(body, `body{font-family:F}${css}`) }, { click }), 'F')

/** The same for several pages, in one scan; or those drawn in G, the font `var(--g)` names. */
async function drawnEach(cases: { body: string; css?: string }[], family: 'F' | 'G' = 'F') {
  const pages = cases.map(({ body, css = '' }, i) => [
    `${i}.html`,
    html(body, `:root{--g:G${i}}body{font-family:F${i}}${css}`),
  ])
  const result = await scanFiles(Object.fromEntries(pages))
  return cases.map((_, i) => textIn(result, `${family}${i}`))
}

/**
 * The same for cases with style rules only, in one page: each in an element of its own font, whose
 * rule theirs are nested in.
 */
async function drawnTogether(cases: { body: string; css?: string }[]) {
  const bodies = cases.map(({ body }, i) => `<div class="c${i}">${body}</div>`)
  const rules = cases.map(({ css = '' }, i) => `.c${i}{font-family:F${i};${css}}`)
  const result = await scanFiles({ 'index.html': html(bodies.join(''), rules.join('')) })
  return cases.map((_, i) => textIn(result, `F${i}`))
}

describe('resolveFile', () => {
  test('answers a path like a static file server', async () => {
    const dir = await folder({
      'index.html': '',
      'about.html': '',
      'blog/index.html': '',
      'assets/a.css': '',
    })
    const resolved = async (pathname: string) => {
      const file = await resolveFile(dir, pathname)
      return file && path.relative(dir, file).split(path.sep).join('/')
    }
    expect(await resolved('')).toBe('index.html')
    expect(await resolved('about')).toBe('about.html')
    expect(await resolved('blog')).toBe('blog/index.html')
    expect(await resolved('blog/')).toBe('blog/index.html')
    expect(await resolved('assets/a.css')).toBe('assets/a.css')
    expect(await resolved('assets')).toBeUndefined()
    expect(await resolved('missing')).toBeUndefined()
  })

  test('answers nothing outside of the folder', async () => {
    const dir = await folder({ 'dist/index.html': '', 'secret.html': '', 'dist-other/a.html': '' })
    expect(await resolveFile(path.join(dir, 'dist'), '../secret.html')).toBeUndefined()
    expect(await resolveFile(path.join(dir, 'dist'), '../dist-other/a.html')).toBeUndefined()
  })
})

// Mostly waiting for the network of each page to be idle.
describe.concurrent('scan', () => {
  test('records the font properties of the text', async () => {
    const [{ texts }] = await scanFiles({
      'index.html': html(
        '<p>ab</p>',
        'p{font:italic 700 20px "My Font",serif;font-stretch:75%;font-optical-sizing:none;' +
          'font-variation-settings:"wght" 650;font-variant-numeric:tabular-nums;font-feature-settings:"ss01"}',
      ),
    })
    const props = [
      ...['"My Font", serif', '700', 'italic', '20px', '75%', 'none'],
      ...['"wght" 650', 'tabular-nums', '"ss01"'],
    ]
    expect(texts.get(JSON.stringify(props))).toEqual(new Set('ab'))
  })

  test('leaves out the text that is not displayed', async () => {
    expect(await drawn('<p>a</p><p hidden>b</p><script>"c"</script><template>d</template>')).toBe(
      'a',
    )
  })

  test('reads the text of elements without a box, unless an ancestor is not displayed', async () => {
    const css =
      '.c{display:contents}.c::before{content:"<"}.c::after{content:">"}[hidden]{display:none}'
    expect(
      await drawnEach([
        { body: '<span class="c">a</span>', css },
        { body: '<div class="c"><div class="c">a<b>b</b></div></div>', css },
        { body: 'a<div hidden><i><span class="c">b</span></i></div>', css },
        { body: 'a<div hidden><div class="c"><span class="c">b</span></div></div>', css },
        { body: 'a<div class="c"><p hidden>b</p></div>', css },
        // Fields can't lose their box: they aren't displayed.
        { body: 'a<input class="c" value="b">', css },
        // Nothing to cut.
        { body: '<p class="c">a</p>', css: 'p{display:contents;text-overflow:ellipsis}' },
      ]),
    ).toEqual(['<>a', '<>ab', 'a', 'a', '<>a', 'a', 'a'])
  })

  test('scans every page, under the base', async () => {
    const css = 'body{font-family:F}'
    const result = await scanFiles(
      {
        'index.html': `<link rel="stylesheet" href="/docs/a.css">${html('a')}`,
        'about.html': html('b', css),
        'blog/index.html': html('c', css),
        'blog/post.html': html('d', css),
        'a.css': css,
      },
      { base: '/docs/' },
    )
    expect(textIn(result, 'F')).toBe('abcd')
  })

  test('scans both sides of each width media query', async () => {
    const css =
      'i{display:none}' +
      // One pixel wide each, but the last: only drawn at the breakpoints themselves.
      '@media (width: 599px){.a{display:inline}}' +
      '@media (width: 600px){.b{display:inline}}' +
      '@supports (color:red){@media (min-width:50em) and (max-width:50em){.c{display:inline}}}' +
      '@media (min-width: 1000px){.d{display:inline}}'
    const body = '<i class="a">a</i><i class="b">b</i><i class="c">c</i><i class="d">d</i>'
    expect(await drawn(body, css)).toBe('abcd')
  })

  test('scans the media queries nested in style rules, and those of @imports', async () => {
    const result = await scanFiles({
      'index.html':
        '<link rel="stylesheet" href="/css/a.css">' +
        html(
          '<i class="a">a</i><i class="b">b</i><i class="c">c</i>',
          'body{font-family:F}i{display:none;&.a{@media (width:700px){display:inline}}}',
        ),
      'css/a.css': '@import "./b.css";@import "./c.css" (width:900px);',
      'css/b.css':
        '@font-face{font-family:F;src:url(f.woff2)}@media (width:800px){.b{display:inline!important}}',
      'css/c.css': '.c{display:inline!important}',
    })
    expect(textIn(result, 'F')).toBe('abc')
    expect(result.flatMap(({ faces }) => faces).map((face) => face.url)).toEqual(['css/f.woff2'])
  })

  test('skips the widths no screen has, like those below a min-width of 0', async () => {
    const css =
      'i{display:none}@media (min-width:0px){.a{display:inline}}' +
      '@media (width:1px){.b{display:inline}}@media (max-width:99999999px){.c{display:inline}}'
    expect(await drawn('<i class="a">a</i><i class="b">b</i><i class="c">c</i>', css)).toBe('abc')
  })

  test('scans above the widest media query, on screens wider than 1920px', async () => {
    const css = 'i{display:none}@media (max-width:2000px){b{display:none}i{display:inline}}'
    expect(await drawn('<i>a</i><b>b</b>', css)).toBe('ab')
  })

  test('adds the letters text-transform draws', async () => {
    const css =
      '.u{text-transform:uppercase}.l{text-transform:lowercase}.c{text-transform:capitalize}'
    const result = await drawn('<p class="u">aß</p><p class="l">B</p><p class="c">d</p>', css)
    expect(result).toBe(sortedChars('aßASS' + 'Bb' + 'dD'))
  })

  test('adds the capitals small caps are drawn with when the font has none', async () => {
    const variants = ['font-variant:small-caps', 'font-variant-caps:all-petite-caps']
    expect(await drawnEach(variants.map((css) => ({ body: 'ab', css: `body{${css}}` })))).toEqual([
      'ABab',
      'ABab',
    ])
  })

  test("changes the case like the text's language", async () => {
    const css = '.u{text-transform:uppercase}.l{text-transform:lowercase}'
    expect(
      await drawnEach([
        { body: '<p class="u" lang="tr">i</p>', css },
        { body: '<div lang="tr-TR"><p class="l">I</p></div>', css },
        { body: '<p class="u" lang="el">ά</p>', css },
        // Not a language: like no lang.
        { body: '<p class="u" lang="not_a lang">i</p>', css },
      ]),
    ).toEqual(['iİ', 'Iı', 'άΑ', 'iI'].map(sortedChars))
  })

  test('adds the composed letters decomposed text may be drawn with', async () => {
    expect(
      await drawnEach([
        { body: 'e\u0301' },
        { body: 'e\u0301', css: 'body{text-transform:uppercase}' },
        // One mark at a time, in their canonical order.
        { body: 'o\u0302\u0323' },
        { body: '\u1112\u1161\u11ab' },
        { body: 'か\u3099' },
        // Not a letter with this mark, nor characters fonts draw as they are.
        { body: 'q\u0303\u2126\uf900' },
      ]),
    ).toEqual(
      [
        'e\u0301é',
        'e\u0301éEÉ',
        'o\u0302\u0323ọộ',
        '\u1112\u1161\u11ab한',
        'か\u3099が',
        'q\u0303\u2126\uf900',
      ].map(sortedChars),
    )
  })

  test('reads the content of ::before and ::after', async () => {
    const css =
      'a::before{content:"x\\201C\\"" attr(data-label)}a::after{content:"→"}b::before{content:none}'
    expect(await drawn('<a data-label="yz"></a><b></b>', css)).toBe(sortedChars('x“"yz→'))
  })

  test('reads the ::before and ::after of the page itself', async () => {
    const css =
      'html{font-family:F}html::before{content:"a"}html::after{content:"b"}' +
      'body::before{content:"c"}body::after{content:"d"}'
    expect(await drawn('', css)).toBe('abcd')
  })

  // Each case as measured in Chromium, but for the last ones.
  test('reads the first letter ::first-letter draws in another font', async () => {
    const css = 'p::first-letter{font-family:var(--g)}'
    const cases: [body: string, expected: string, css?: string][] = [
      ['<p>Abc</p><p>def</p>', 'Ad'],
      // With the punctuation around it, but for a dash after it.
      ['<p>«\u202fA\u202f», b</p>', '«A»,'],
      ['<p>—A-b</p>', '—A'],
      ['<p>$5</p>', '$'],
      ['<p>e\u0301a</p>', 'e\u0301é'],
      // Only that of its text node.
      ['<p>“<b>A</b></p>', '“'],
      // Inside other elements, after the ones out of the line.
      ['<p> <i hidden>x</i><i> </i><b><i>A</i>b</b></p>', 'A'],
      ['<p><i>x</i><b>y</b>Ab</p>', 'A', 'i{float:left}b{position:absolute}'],
      ['<p><b>Ab</b></p>', 'A', 'b{display:contents}'],
      ['<div><h6>Ab</h6></div>', 'A', 'div{@}'],
      ['<p>Ab</p>', '“', 'p::before{content:"“"}'],
      ['<p><b>Ab</b></p>', '§', 'b::before{content:"§"}'],
      ['<p>ab</p>', 'aA', 'p::first-letter{text-transform:uppercase}'],
      // They don't apply to it.
      ['<p>Ab</p>', '', 'p{display:flex}'],
      ['<span>Ab</span>', '', 'span{@}'],
    ]
    expect(
      await drawnEach(
        cases.map(([body, , more = '']) => ({
          body,
          css: css + more.replace(/(\w+)\{@\}/, '$1::first-letter{font-family:var(--g)}'),
        })),
        'G',
      ),
    ).toEqual(cases.map(([, expected]) => sortedChars(expected)))
  })

  test('reads the text ::first-line may draw in another font', async () => {
    const css = 'p::first-line{font-family:var(--g)}'
    const cases: [body: string, expected: string, css?: string][] = [
      // It isn't known where the line ends.
      ['<p>a <b>b<i>c</i></b><br>d</p>', 'abcd'],
      // Inherited by the first line of a block inside.
      ['<div><h6>a</h6><h6>b</h6></div>', 'a', 'div{@}'],
      ['<p><b>a</b></p>', '<>a', 'p::before{content:"<"}b::after{content:">"}'],
      // In a font of their own, or in a block of theirs.
      ['<p>a<b>b</b><i>c</i></p>', 'a', 'b{font-family:B}i{display:inline-block}'],
      // They don't apply to it.
      ['<p>a</p>', '', 'p{display:flex}'],
      ['<span>a</span>', '', 'span{@}'],
    ]
    expect(
      await drawnEach(
        cases.map(([body, , more = '']) => ({
          body,
          css: css + more.replace(/(\w+)\{@\}/, '$1::first-line{font-family:var(--g)}'),
        })),
        'G',
      ),
    ).toEqual(cases.map(([, expected]) => sortedChars(expected)))
  })

  test('records ::first-letter and ::first-line with their other font properties', async () => {
    const [{ texts }] = await scanFiles({
      'index.html': html(
        '<p>Ab<small>c</small></p><h1>D</h1><h2>e</h2>',
        'body{font:16px F}h1,h2{font:inherit}small{font-size:8px}p::first-letter{font-size:300%}' +
          'p::first-line{font-weight:700;font-size:20px}h1::first-letter{color:red}' +
          // The same font, but another case.
          'h2::first-letter{text-transform:uppercase}',
      ),
    })
    const drawnAt = [...texts].flatMap(([key, chars]) => {
      const [family, weight, , size] = JSON.parse(key) as FontProps
      return family === 'F' ? [[`${weight} ${size}`, sortedChars([...chars].join(''))]] : []
    })
    expect(Object.fromEntries(drawnAt)).toEqual({
      '400 16px': 'ADEbe',
      '400 8px': 'c',
      '700 20px': 'Ab',
      // As large in the line as in the block.
      '700 10px': 'c',
      '700 60px': 'A',
    })
  })

  test('leaves out the images of `content`, and the alternative text', async () => {
    const cases = {
      'url(icon.svg) "a"': 'a',
      [String.raw`url("i\"c).svg") "a"`]: 'a',
      'image-set("b.png" 1x type("image/png")) "a"': 'a',
      'linear-gradient(color(srgb 1 0 0 / 0.5), red) "a"': 'a',
      '"★" / "star"': '★',
      '"★" / counter(a) "star"': '★',
      '"★" / ""': '★',
      // Inside a string, they are text.
      '"/" "url(b)" / "c"': '/url(b)',
    }
    expect(
      await drawnTogether(
        Object.keys(cases).map((content) => ({
          body: '<p></p>',
          css: `p::before{content:${content}}`,
        })),
      ),
    ).toEqual(Object.values(cases).map(sortedChars))
  })

  test('keeps the characters of counters', async () => {
    const cases = {
      '"§" counter(a) ")"': '§)0123456789',
      'counters(a, "-")': '-0123456789',
      'counters(a, "/", upper-roman)': '/ivxlcdmIVXLCDM',
      // Drawn with the font, unlike the same list markers, but for the disclosure triangles.
      'counter(a, disc)': '•',
      'counters(a, "/", circle)': '/◦',
      'counter(a, square)': '■',
      'counter(a, disclosure-open)': '',
      'counter(a, none)': '',
      // Not a style, but a property every object has.
      'counter(a, constructor)': '0123456789',
      // Inside a string, it is text.
      '"counter(a)"': 'counter(a)',
    }
    expect(
      await drawnTogether(
        Object.keys(cases).map((content) => ({
          body: '<p></p>',
          css: `p::before{content:${content}}`,
        })),
      ),
    ).toEqual(Object.values(cases).map(sortedChars))
  })

  test('keeps the quotes of the language, or those of `quotes`', async () => {
    const quotes: [lang: string, expected: string, css?: string][] = [
      ['en', '“”‘’'],
      ['de-CH', '„“‚‘'],
      ['fr', '«»‹›'],
      ['zh-Hant', '「」『』'],
      ['en', '<>', 'q{quotes:"<" ">"}'],
      ['en', '', 'q{quotes:none}'],
    ]
    expect(
      await drawnTogether(
        quotes.map(([lang, , css]) => ({ body: `<div lang="${lang}"><q></q></div>`, css })),
      ),
    ).toEqual(quotes.map(([, expected]) => sortedChars(expected)))
  })

  test('keeps the characters of list markers', async () => {
    const markers = {
      // Drawn as shapes, not with the font.
      disc: '',
      circle: '',
      square: '',
      'disclosure-open': '',
      'disclosure-closed': '',
      decimal: '0123456789.',
      none: '',
      '"–"': '–',
      'upper-roman': 'ivxlcdmIVXLCDM.',
      'lower-greek': 'αβγδεζηθικλμνξοπρστυφχψω.',
      'lower-alpha': 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.',
    }
    expect(
      await drawnTogether(
        Object.keys(markers).map((type) => ({
          body: '<ul><li></li></ul>',
          css: `li{list-style-type:${type}}`,
        })),
      ),
    ).toEqual(Object.values(markers).map(sortedChars))
  })

  test('keeps the characters of list markers and counters in other scripts', async () => {
    const styles = {
      'cjk-decimal': '〇一二三四五六七八九',
      // To 999, past which they need 千, 萬 and 億.
      'cjk-ideographic': '零一二三四五六七八九十百',
      'simp-chinese-formal': '零壹贰叁肆伍陆柒捌玖拾佰',
      'japanese-formal': '零壱弐参四伍六七八九拾百',
      // Then as cjk-decimal.
      'cjk-heavenly-stem': '甲乙丙丁戊己庚辛壬癸〇一二三四五六七八九',
      thai: '๐๑๒๓๔๕๖๗๘๙',
    }
    const counters = Object.keys(styles).map((type) => ({
      body: '<p></p>',
      css: `p::before{content:counter(a, ${type})}`,
    }))
    const markers = Object.keys(styles).map((type) => ({
      body: '<ul><li></li></ul>',
      css: `li{list-style-type:${type}}`,
    }))
    const suffixes = ['、', '、', '、', '、', '、', '.']
    expect(await drawnTogether([...counters, ...markers])).toEqual(
      [
        ...Object.values(styles),
        ...Object.values(styles).map((chars, i) => chars + suffixes[i]),
      ].map(sortedChars),
    )
  })

  test('keeps those Chromium draws in list markers, in the styles it has', async () => {
    const styles = [
      ...['decimal', 'cjk-decimal', 'cjk-ideographic', 'cjk-earthly-branch', 'cjk-heavenly-stem'],
      ...['trad-chinese-informal', 'trad-chinese-formal', 'simp-chinese-informal'],
      ...['simp-chinese-formal', 'japanese-informal', 'japanese-formal', 'korean-hangul-formal'],
      ...['korean-hanja-informal', 'korean-hanja-formal', 'hiragana', 'hiragana-iroha'],
      ...['katakana', 'katakana-iroha', 'hangul', 'hangul-consonant', 'hebrew', 'armenian'],
      ...['upper-armenian', 'lower-armenian', 'georgian', 'ethiopic-numeric', 'arabic-indic'],
      ...['persian', 'urdu', 'bengali', 'cambodian', 'khmer', 'devanagari', 'gujarati'],
      ...['gurmukhi', 'kannada', 'lao', 'malayalam', 'mongolian', 'myanmar', 'oriya', 'tamil'],
      ...['telugu', 'thai', 'tibetan'],
    ]
    const numbers = Array.from({ length: 48 }, (_, i) => i + 1)
    numbers.push(...[50, 60, 70, 80, 90, 101, 200, 300, 400, 500, 600, 700, 800, 900])
    // Without the zeros.
    const chars = (text: string) => sortedChars(text.replace(/[\s0〇零영]/g, ''))
    const drawn: string[] = []
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage()
      const cdp = await page.context().newCDPSession(page)
      const items = numbers.map((n) => `<li value="${n}">x</li>`).join('')
      const list = (type: string) => `<ol style="list-style-type:${type}">${items}</ol>`
      await page.setContent(styles.map(list).join(''))
      const { nodes } = await cdp.send('Accessibility.getFullAXTree')
      const markers = nodes.flatMap(({ role, name }) =>
        role?.value === 'ListMarker' ? [String(name?.value)] : [],
      )
      for (const i of styles.keys()) {
        drawn.push(chars(markers.slice(i * numbers.length, (i + 1) * numbers.length).join('')))
      }
    } finally {
      await browser.close()
    }
    const markup = (type: string, i: number) =>
      `<ul style="font-family:F${i};list-style-type:${type}"><li></li></ul>`
    const result = await scanFiles({ 'index.html': html(styles.map(markup).join('')) })
    const scanned = styles.map((_, i) => textIn(result, `F${i}`))
    const byStyle = (texts: string[]) =>
      Object.fromEntries(texts.map((text, i) => [styles[i], chars(text)]))
    expect(byStyle(scanned)).toEqual(byStyle(drawn))
  })

  // As measured in Chromium, but for the negative sign.
  test('reads the @counter-style rules', async () => {
    const digits = '0123456789'
    const cases: [rules: string, marker: string, counter: string][] = [
      ['x{system:cyclic;symbols:"①" \\4e19 b;prefix:"第";suffix:"章"}', '第①丙b章', '①丙b'],
      ['x{system:cyclic;symbols:"a" "\\"\\\\"}', 'a"\\.', 'a"\\'],
      ['x{system:additive;additive-symbols:10 "X", 1 "I"}', 'XI.', 'XI'],
      ['x{system:numeric;symbols:"a" "b";negative:"(" ")";pad:3 "c"}', 'ab()c.', 'ab()c'],
      // The numbers out of its range, by default as decimal.
      ['x{system:fixed;symbols:"a";fallback:cjk-decimal}', 'a〇一二三四五六七八九.', ''],
      ['x{system:cyclic;symbols:"a";range:1 2}', `a${digits}.`, ''],
      ['x{system:cyclic;symbols:"a";range:1 infinite}', 'a.', ''],
      ['x{system:extends y;suffix:")"}y{symbols:"a";prefix:"<"}', '<a)', 'a'],
      ['x{system:extends trad-chinese-formal}', '零壹貳參肆伍陸柒捌玖拾佰、', ''],
      ['x{system:extends y;prefix:"<"}y{system:extends x}', `<${digits}.`, digits],
      ['x{symbols:"a"}@media print{@counter-style x{symbols:"b"}}', 'a.', ''],
      ['x{symbols:"a"}@media screen{@counter-style x{symbols:"b"}}', 'ab.', ''],
      ['lower-roman{symbols:"R"}', 'R.', ''],
      // Not valid, or not there.
      ['x{system:cyclic}', `${digits}.`, digits],
      ['y{symbols:"a"}', `${digits}.`, digits],
    ]
    const rules = (css: string) => `@counter-style ${css.replace(/\}y/g, '}@counter-style y')}`
    const name = (css: string) => (css.startsWith('lower') ? 'lower-roman' : 'x')
    expect(
      await drawnEach(
        cases.map(([css]) => ({
          body: '<ul><li></li></ul>',
          css: `${rules(css)}li{list-style-type:${name(css)}}`,
        })),
      ),
    ).toEqual(cases.map(([, marker]) => sortedChars(marker)))
    const counters = cases.filter(([, , counter]) => counter)
    expect(
      await drawnEach(
        counters.map(([css]) => ({
          body: '<p></p>',
          css: `${rules(css)}p::before{content:counter(a, ${name(css)})}`,
        })),
      ),
    ).toEqual(counters.map(([, , counter]) => sortedChars(counter)))
  })

  test('reads the counter styles with names of any characters, and symbols()', async () => {
    const css =
      '@counter-style 甲乙{symbols:"a"}@counter-style a\\.b{symbols:"b"}' +
      'i::before{content:counters(x, "-", 甲乙)}b::before{content:counter(x, a\\.b)}'
    expect(
      await drawnEach([
        { body: '<i></i><b></b>', css },
        {
          body: '<ul><li></li></ul><b></b>',
          css: 'li{list-style-type:symbols(cyclic "*" ")")}b::before{content:counter(x, symbols("†" ")"))"‡"}',
        },
      ]),
    ).toEqual(['-ab', ')*†‡'].map(sortedChars))
  })

  test('reads the content of ::marker', async () => {
    expect(await drawn('<ul><li></li></ul>', 'li::marker{content:"§"}')).toBe('§')
  })

  test('reads the values and placeholders of fields', async () => {
    const css = 'input,textarea{font-family:F}input::placeholder{font-family:P}'
    const result = await scanFiles({
      'index.html': html('<input value="a"><input placeholder="b"><textarea>c</textarea>', css),
    })
    expect(textIn(result, 'F')).toBe('ac')
    expect(textIn(result, 'P')).toBe('b')
  })

  test('reads what fields draw rather than their value', async () => {
    const undrawn = ['checkbox', 'radio', 'range', 'color', 'hidden', 'image']
    const cases: [body: string, expected: string][] = [
      [undrawn.map((type) => `<input type="${type}">`).join(''), ''],
      [undrawn.map((type) => `<input type="${type}" value="7">`).join(''), ''],
      // The ellipsis that may cut a file's name.
      ['<input type="file">', '….'],
      ['<input type="submit">', 'Submit'],
      ['<input type="reset">', 'Reset'],
      ['<input type="submit" value="ab"><input type="reset" value="">', 'ab'],
      ['<input type="button" value="ab"><input type="button">', 'ab'],
      // Bullets, also for the text users will type, but not for the placeholder.
      ['<input type="password" value="ab">', '•'],
      ['<input type="password" placeholder="ab">', 'ab•'],
    ]
    const css = 'input{font-family:inherit}'
    expect(await drawnTogether(cases.map(([body]) => ({ body, css })))).toEqual(
      cases.map(([, expected]) => sortedChars(expected)),
    )
  })

  test('reads the options of selects, which may be chosen', async () => {
    const body =
      '<select><option>a<option label="b">c<optgroup><option>d</optgroup></select>' +
      '<select hidden><option>e</select>'
    expect(await drawn(body, 'select{font-family:F}')).toBe('abd')
  })

  test('adds the ellipsis of cut text, and the hyphens words are broken with', async () => {
    expect(
      await drawnEach([
        { body: '<p>a</p>', css: 'p{text-overflow:ellipsis}' },
        {
          body: '<p>a</p>',
          css: 'p{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}',
        },
        { body: '<p>a</p>', css: 'p{hyphens:auto}' },
        { body: 'a&shy;b' },
        { body: 'a&shy;b', css: 'body{hyphens:none}' },
      ]),
    ).toEqual(['a….', 'a….', 'a‐-', 'a\u00adb‐-', 'a\u00adb'].map(sortedChars))
  })

  test('reads the open shadow roots', async () => {
    const root = (content: string) => `<template shadowrootmode="open">${content}</template>`
    const cases: [body: string, expected: string, css?: string][] = [
      ['<div>x<b>x</b><template shadowrootmode="open">a<b>b</b></template></div>', 'ab'],
      [
        `<div>${root('<style>p::before{content:"b"}</style><p>a</p><input value="c" style="font:inherit">')}</div>`,
        'abc',
      ],
      [`<div>${root(`<i>a</i><div>${root('<b>b</b>')}</div>`)}</div>`, 'ab'],
      [`<div hidden>${root('<b>x</b>')}</div>a`, 'a'],
      // Without boxes up to the page.
      [`<div>${root('a<i>b</i>')}</div>`, 'ab', 'div{display:contents}'],
      // Slots draw their own content only when nothing is slotted.
      [`<div>a<b>b</b>${root('<slot>x<i>x</i></slot>')}</div>`, 'ab'],
      [
        `<div><i slot="s">a</i><i>x</i>${root('<slot name="s"></slot><slot name="t">b</slot>')}</div>`,
        'ab',
      ],
      [`<div>x${root('<slot style="display:none"></slot>')}</div>`, ''],
      [`<div lang="tr">${root('<p style="text-transform:uppercase">i</p>')}</div>`, 'iİ'],
      [`<div lang="fr">${root('<q></q>')}</div>`, '«»‹›'],
      // The @counter-style rules of a root are its own, those of the page are for all.
      [
        '<ul><li></li></ul><div>' +
          root(
            '<style>@counter-style lower-roman{symbols:"a"}ul{list-style-type:lower-roman}</style><ul><li></li></ul>',
          ) +
          '</div>',
        'aivxlcdmIVXLCDM.',
        'li{list-style-type:lower-roman}',
      ],
      [
        `<div>${root('<ul style="list-style-type:x"><li></li></ul>')}</div>`,
        'a.',
        '@counter-style x{symbols:"a"}',
      ],
    ]
    expect(await drawnEach(cases.map(([body, , css]) => ({ body, css })))).toEqual(
      cases.map(([, expected]) => sortedChars(expected)),
    )
  })

  test('reads slotted text in the font of its slot', async () => {
    const shadow =
      '<template shadowrootmode="open"><b style="font-family:G"><slot></slot></b></template>'
    const css = 'body{font-family:F}i{font-family:I}p::first-letter{font-family:L}'
    const result = await scanFiles({
      'index.html': html(`<div>ab<i>c</i>${shadow}</div><p><span>de${shadow}</span></p>`, css),
    })
    expect(['F', 'G', 'I', 'L'].map((family) => textIn(result, family))).toEqual([
      '',
      'abde',
      'c',
      'd',
    ])
  })

  // As measured in Chromium, the @font-face rules of shadow roots define no font.
  test('reads the stylesheets of shadow roots, and the adopted ones', async () => {
    const script =
      'const adopt = (root, css) => { const sheet = new CSSStyleSheet(); sheet.replaceSync(css);' +
      'root.adoptedStyleSheets = [sheet] };' +
      'adopt(document, "@font-face{font-family:F;src:url(/page.woff2)}' +
      "@media (width:700px){.a{display:inline!important}}@counter-style x{symbols:'x'}\");" +
      'const root = document.querySelector("div").attachShadow({ mode: "open" });' +
      'root.innerHTML = "<style>i{display:none}@font-face{font-family:F;src:url(/root.woff2)}' +
      '@media (width:800px){.b{display:inline}}</style><i class=b>b</i><i class=c>c</i>";' +
      'adopt(root, "@font-face{font-family:F;src:url(/adopted.woff2)}' +
      '@media (width:900px){.c{display:inline}}")'
    const css = 'body{font-family:F}i{display:none}p::before{content:counter(a, x)}'
    const [group] = await scanFiles({
      'index.html': html(`<i class="a">a</i><p></p><div></div><script>${script}</script>`, css),
    })
    expect(textIn([group], 'F')).toBe('abcx')
    expect(group.faces.map((face) => face.url)).toEqual(['page.woff2'])
  })

  test('records the text drawn on canvases, with its font', async () => {
    const script =
      'const c=document.createElement("canvas").getContext("2d");' +
      'c.font="italic 700 20px F";c.fillText("a",0,0);c.strokeText(12,0,0)'
    const [{ texts }] = await scanFiles({ 'index.html': html(`<script>${script}</script>`) })
    const [key, chars] = [...texts].find(([key]) => (JSON.parse(key) as FontProps)[0] === 'F')!
    expect(JSON.parse(key).slice(0, 4)).toEqual(['F', '700', 'italic', '20px'])
    expect(chars).toEqual(new Set('a12'))
  })

  test('clicks the elements one at a time, and records each state', async () => {
    const body =
      '<p id="p">a</p><button>b</button><button>c</button><button>d</button>' +
      '<script>for (const b of document.querySelectorAll("button")) ' +
      'b.onclick = () => { p.textContent = b.textContent.toUpperCase() }</script>'
    expect(await drawn(body, '', 'button')).toBe('BCDa')
    expect(await drawn(body)).toBe('a')
  })

  test('sees the end state of animations under reduced motion', async () => {
    const css =
      'i{display:none}@media (prefers-reduced-motion:reduce){i{display:inline}b{display:none}}'
    expect(await drawn('<i>a</i><b>b</b>', css)).toBe('a')
  })

  test('lists the @font-face rules, nested ones included, relative to the base', async () => {
    const [{ faces }] = await scanFiles(
      {
        'index.html': `<link rel="stylesheet" href="/docs/assets/a.css">${html(
          '',
          '@font-face{font-family:Inlined;src:url(data:font/woff2;base64,AAAA)}' +
            '@font-face{font-family:Local;src:local("Arial")}',
        )}`,
        'assets/a.css':
          '@media screen{@font-face{font-family:"My Font";font-style:italic;font-weight:200 700;font-stretch:75% 100%;' +
          'src:local("x"),url("./a%20b.woff2?v=1") format("woff2"),url(c.ttf);unicode-range:U+41-5A}}' +
          '@font-face{font-family:Remote;src:url(https://fonts.test/a.woff2)}',
      },
      { base: '/docs/' },
    )
    const urls = Object.fromEntries(faces.map((face) => [face.family, face.url]))
    expect(urls).toEqual({
      'My Font': 'assets/a b.woff2',
      Remote: 'https://fonts.test/a.woff2',
      Inlined: 'data:',
    })
    expect(faces.find((face) => face.family === 'My Font')).toMatchObject({
      style: 'italic',
      weight: '200 700',
      stretch: '75% 100%',
      unicodeRange: 'U+41-5A',
    })
    expect(faces.find((face) => face.family === 'Remote')).toMatchObject({
      style: 'normal',
      weight: 'auto',
      stretch: 'auto',
      unicodeRange: '',
    })
  })

  test('groups the pages with the same @font-face rules, in the same order', async () => {
    const rule = (name: string) => `@font-face{font-family:F;src:url(/${name}.woff2)}`
    const css = 'body{font-family:F}'
    const groups = await scanFiles({
      'a.html': html('a', rule('x') + rule('y') + css),
      'b.html': html('b', rule('x') + css),
      'c.html': html('c', rule('x') + rule('y') + 'p{color:red}' + css),
      'd.html': html('d', rule('y') + rule('x') + css),
      'e.html': html('e', css),
    })
    const summary = groups.map((group) => [
      group.faces.map((face) => face.url).join(' '),
      textIn([group], 'F'),
    ])
    expect(Object.fromEntries(summary)).toEqual({
      'x.woff2 y.woff2': 'ac',
      'x.woff2': 'b',
      'y.woff2 x.woff2': 'd',
      '': 'e',
    })
  })

  test('goes on without the stylesheets of other origins', async () => {
    const link = '<link rel="stylesheet" href="https://fonts.test/css2?family=Inter">'
    const css =
      '@font-face{font-family:F;src:url(f.woff2)}body{font-family:F}' +
      'i{display:none}@media (width:700px){i{display:inline}}'
    const result = await scanFiles({ 'index.html': link + html('a<i>b</i>', css) })
    expect(result.flatMap(({ faces }) => faces).map((face) => face.url)).toEqual(['f.woff2'])
    expect(textIn(result, 'F')).toBe('ab')
  })

  test('loads the pages in a secure context, as they are once deployed', async () => {
    const script = 'crypto.randomUUID();document.body.append(isSecureContext?"a":"b")'
    expect(await drawn(`<script>${script}</script>`)).toBe('a')
  })

  test('loads the pages from the build, not from their service worker', async () => {
    const css = 'body{font-family:F}'
    const result = await scanFiles({
      // Draws "c" once the worker controls the pages, had it been registered.
      'index.html': html(
        '<script>navigator.serviceWorker.register("/sw.js").then(async (worker) => {' +
          'if (worker) { await navigator.serviceWorker.ready; document.body.append("c") }' +
          '})</script>a',
        css,
      ),
      'page.html': html('b', css),
      'sw.js':
        'onactivate = (event) => event.waitUntil(clients.claim());' +
        'onfetch = (event) => event.respondWith(new Response("<body style=font-family:F>d", ' +
        '{ headers: { "content-type": "text/html" } }))',
    })
    expect(textIn(result, 'F')).toBe('ab')
  })

  test('goes on when a page requests a URL that is not well encoded', async () => {
    expect(await drawn('a<img src="/100%.png">')).toBe('a')
  })

  test('reads the pages without a charset as UTF-8, with their stylesheets', async () => {
    const page = '<link rel="stylesheet" href="/a.css"><body>關於'
    const css = 'body{font-family:F}p::before{content:"→"}'
    const result = await scanFiles({ 'index.html': `${page}<p>`, 'a.css': css })
    expect(textIn(result, 'F')).toBe(sortedChars('關於→'))
  })

  test('scans the pages whose names need encoding, or are also a folder', async () => {
    const css = 'body{font-family:F}'
    const result = await scanFiles({
      'tags/c#/index.html': html('a', css),
      'what?.html': html('b', css),
      '100%.html': html('c', css),
      '關於 我們.html': html('d', css),
      'blog.html': html('e', css),
      'blog/index.html': html('f', css),
    })
    expect(textIn(result, 'F')).toBe('abcdef')
  })
})
