import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { type FontProps, resolveFile, scan } from '../dist/scan.js'
import { folder, sortedChars } from './helpers.js'

// Scans small builds, written to temporary folders.

const html = (body: string, css = '') =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body>${body}</body></html>`

const scanFiles = async (
  files: Record<string, string>,
  { base = '/', click }: { base?: string; click?: string } = {},
) => scan(await folder(files), base, click)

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

describe('scan', () => {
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
      await drawnEach(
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
      // Inside a string, it is text.
      '"counter(a)"': 'counter(a)',
    }
    expect(
      await drawnEach(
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
      await drawnEach(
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
      await drawnEach(
        Object.keys(markers).map((type) => ({
          body: '<ul><li></li></ul>',
          css: `li{list-style-type:${type}}`,
        })),
      ),
    ).toEqual(Object.values(markers).map(sortedChars))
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
    expect(await drawnEach(cases.map(([body]) => ({ body, css })))).toEqual(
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
