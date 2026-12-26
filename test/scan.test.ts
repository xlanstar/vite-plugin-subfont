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
const textIn = ({ texts }: Scan, family: string) =>
  sortedChars(
    [...texts]
      .filter(([key]) => (JSON.parse(key) as FontProps)[0] === family)
      .flatMap(([, chars]) => [...chars])
      .join('')
      .replace(/\s/g, ''),
  )
/** The characters drawn in F by a page, sorted, without spaces. */
const drawn = async (body: string, css = '', click?: string) =>
  textIn(await scanFiles({ 'index.html': html(body, `body{font-family:F}${css}`) }, { click }), 'F')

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
    const { texts } = await scanFiles({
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
    expect(result.faces.map((face) => face.url)).toEqual(['css/f.woff2'])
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
    expect(await drawn('<p>ab</p>', 'p{font-variant:small-caps}')).toBe('ABab')
    expect(await drawn('<p>ab</p>', 'p{font-variant-caps:all-petite-caps}')).toBe('ABab')
  })

  test("changes the case like the text's language", async () => {
    const css = '.u{text-transform:uppercase}.l{text-transform:lowercase}'
    expect(await drawn('<p class="u" lang="tr">i</p>', css)).toBe(sortedChars('iİ'))
    expect(await drawn('<div lang="tr-TR"><p class="l">I</p></div>', css)).toBe(sortedChars('Iı'))
    expect(await drawn('<p class="u" lang="el">ά</p>', css)).toBe(sortedChars('άΑ'))
    // Not a language: like no lang.
    expect(await drawn('<p class="u" lang="not_a lang">i</p>', css)).toBe(sortedChars('iI'))
  })

  test('reads the content of ::before and ::after', async () => {
    const css =
      'a::before{content:"x\\201C\\"" attr(data-label)}a::after{content:"→"}b::before{content:none}'
    expect(await drawn('<a data-label="yz"></a><b></b>', css)).toBe(sortedChars('x“"yz→'))
  })

  test('keeps the characters of counters', async () => {
    const css = (value: string) => `p::before{content:${value}}`
    const digits = '0123456789'
    expect(await drawn('<p></p>', css('"§" counter(a) ")"'))).toBe(sortedChars(`§)${digits}`))
    expect(await drawn('<p></p>', css('counters(a, "-")'))).toBe(sortedChars(`-${digits}`))
    expect(await drawn('<p></p>', css('counters(a, "/", upper-roman)'))).toBe(
      sortedChars('/ivxlcdmIVXLCDM'),
    )
    // Inside a string, it is text.
    expect(await drawn('<p></p>', css('"counter(a)"'))).toBe(sortedChars('counter(a)'))
  })

  test('keeps the quotes of the language, or those of `quotes`', async () => {
    const quotes = (lang: string, css = '') => drawn(`<div lang="${lang}"><q></q></div>`, css)
    expect(await quotes('en')).toBe(sortedChars('“”‘’'))
    expect(await quotes('de-CH')).toBe(sortedChars('„“‚‘'))
    expect(await quotes('fr')).toBe(sortedChars('«»‹›'))
    expect(await quotes('zh-Hant')).toBe(sortedChars('「」『』'))
    expect(await quotes('en', 'q{quotes:"<" ">"}')).toBe('<>')
    expect(await quotes('en', 'q{quotes:none}')).toBe('')
  })

  test.for([
    ['disc', '•'],
    ['decimal', '0123456789.'],
    ['none', ''],
    ['"–"', '–'],
    ['upper-roman', 'ivxlcdmIVXLCDM.'],
    ['lower-greek', 'αβγδεζηθικλμνξοπρστυφχψω.'],
    ['lower-alpha', 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.'],
  ])('keeps the characters of %s markers', async ([type, expected]) => {
    expect(await drawn('<ul><li></li></ul>', `li{list-style-type:${type}}`)).toBe(
      sortedChars(expected),
    )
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

  test('reads the options of selects, which may be chosen', async () => {
    const body =
      '<select><option>a<option label="b">c<optgroup><option>d</optgroup></select>' +
      '<select hidden><option>e</select>'
    expect(await drawn(body, 'select{font-family:F}')).toBe('abd')
  })

  test('adds the ellipsis of cut text', async () => {
    expect(await drawn('<p>a</p>', 'p{text-overflow:ellipsis}')).toBe(sortedChars('a….'))
    const clamp = 'p{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}'
    expect(await drawn('<p>a</p>', clamp)).toBe(sortedChars('a….'))
  })

  test('adds the hyphens words are broken with', async () => {
    expect(await drawn('<p>a</p>', 'p{hyphens:auto}')).toBe(sortedChars('a‐-'))
    expect(await drawn('a&shy;b')).toBe(sortedChars('a\u00adb‐-'))
    expect(await drawn('<p>a&shy;b</p>', 'p{hyphens:none}')).toBe(sortedChars('a\u00adb'))
  })

  test('records the text drawn on canvases, with its font', async () => {
    const script =
      'const c=document.createElement("canvas").getContext("2d");' +
      'c.font="italic 700 20px F";c.fillText("a",0,0);c.strokeText(12,0,0)'
    const { texts } = await scanFiles({ 'index.html': html(`<script>${script}</script>`) })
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
    const { faces } = await scanFiles(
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

  test('goes on without the stylesheets of other origins', async () => {
    const link = '<link rel="stylesheet" href="https://fonts.test/css2?family=Inter">'
    const css =
      '@font-face{font-family:F;src:url(f.woff2)}body{font-family:F}' +
      'i{display:none}@media (width:700px){i{display:inline}}'
    const result = await scanFiles({ 'index.html': link + html('a<i>b</i>', css) })
    expect(result.faces.map((face) => face.url)).toEqual(['f.woff2'])
    expect(textIn(result, 'F')).toBe('ab')
  })

  test('goes on when a page requests a URL that is not well encoded', async () => {
    expect(await drawn('a<img src="/100%.png">')).toBe('a')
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
