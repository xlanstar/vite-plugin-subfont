import { describe, expect, test } from 'vitest'
import { baseURL, parseCSS, relativeURL } from '../dist/css.js'
import { folder } from './helpers.js'

/** Parses stylesheets, by their path in the build. */
const parse = async (files: Record<string, string>, base = '/') =>
  parseCSS(process.cwd(), await folder(files), base)
const face = (descriptors: string) => `@font-face{font-family:F;src:url(f.woff2);${descriptors}}`

describe('baseURL', () => {
  test.for([
    ['/', 'https://vite-plugin-subfont.test/'],
    ['/docs/', 'https://vite-plugin-subfont.test/docs/'],
    // Relative bases resolve against each page.
    ['', 'https://vite-plugin-subfont.test/'],
    ['./', 'https://vite-plugin-subfont.test/'],
    ['https://cdn.test/app/', 'https://cdn.test/app/'],
  ])('serves the base "%s" from %s', ([base, expected]) => {
    expect(baseURL(base).href).toBe(expected)
  })
})

describe('relativeURL', () => {
  const base = baseURL('/docs/')

  test('makes the URLs under the base relative to it, decoded and without a query', () => {
    expect(relativeURL(new URL('/docs/assets/a%20b.woff2?v=1#x', base), base)).toBe(
      'assets/a b.woff2',
    )
  })

  test('keeps the paths that are not well encoded as they are', () => {
    expect(relativeURL(new URL('/docs/100%.woff2', base), base)).toBe('100%.woff2')
  })

  test('keeps the other URLs whole', () => {
    expect(relativeURL(new URL('/other/a.woff2', base), base)).toBe(
      'https://vite-plugin-subfont.test/other/a.woff2',
    )
    expect(relativeURL(new URL('https://fonts.test/a.woff2?v=1', base), base)).toBe(
      'https://fonts.test/a.woff2',
    )
  })
})

describe('parseCSS', () => {
  test('reads the descriptors of a rule', async () => {
    const { faces } = await parse({
      'a.css': `@font-face{font-family:"My Font";font-style:italic;font-weight:200 700;src:local("My Font"),url(f.woff2) format("woff2"),url(f.ttf);unicode-range:U+41,U+61-7A,U+4??}`,
    })
    expect(faces).toMatchObject([
      {
        family: 'My Font',
        style: 'italic',
        weight: '200 700',
        unicodeRange: 'U+41, U+61-7A, U+400-4FF',
        url: 'f.woff2',
      },
    ])
  })

  test.for([
    ['normal', '400'],
    ['bold', '700'],
    ['350', '350'],
    ['normal bold', '400 700'],
    // Not a value of Lightning CSS's: like no font-weight.
    ['auto', 'auto'],
  ])('reads the font-weight "%s" as %s', async ([weight, expected]) => {
    const { faces } = await parse({ 'a.css': face(`font-weight:${weight}`) })
    expect(faces.map((face) => face.weight)).toEqual([expected])
  })

  test.for([
    ['condensed', 'condensed condensed'],
    ['62.5% 100%', '62.5% 100%'],
    ['auto', 'auto'],
  ])('reads the font-stretch "%s"', async ([stretch, expected]) => {
    const { faces } = await parse({ 'a.css': face(`font-stretch:${stretch}`) })
    expect(faces.map((face) => face.stretch)).toEqual([expected])
  })

  test.for([
    ['auto', 'normal'],
    ['italic', 'italic'],
    ['oblique', 'oblique 14deg 14deg'],
    ['oblique 5deg 0.25turn', 'oblique 5deg 0.25turn'],
  ])('reads the font-style "%s" as %s', async ([style, expected]) => {
    const { faces } = await parse({ 'a.css': face(`font-style:${style}`) })
    expect(faces.map((face) => face.style)).toEqual([expected])
  })

  test('the last declaration of a descriptor wins', async () => {
    const { faces } = await parse({ 'a.css': face('font-weight:400;font-weight:700') })
    expect(faces.map((face) => face.weight)).toEqual(['700'])
  })

  test('resolves URLs against their stylesheet and the base', async () => {
    const files = {
      'assets/a.css':
        '@font-face{font-family:A;src:url(./a.woff2)}' +
        '@font-face{font-family:B;src:url(/docs/b.woff2)}' +
        '@font-face{font-family:C;src:url(https://fonts.test/c.woff2)}' +
        '@font-face{font-family:D;src:url(data:font/woff2;base64,AAAA)}',
    }
    const { faces } = await parse(files, '/docs/')
    expect(faces.map((face) => face.url)).toEqual([
      'assets/a.woff2',
      'b.woff2',
      'https://fonts.test/c.woff2',
      'data:',
    ])
  })

  test('reads every stylesheet, nested rules included, and each face once', async () => {
    const { faces } = await parse({
      'a.css': face(''),
      'nested/deep/b.css': '@font-face{font-family:F;src:url(../../f.woff2)}',
      'c.css': `@supports (color:red){@layer x{${face('font-weight:700')}}}`,
      'd.txt': face('font-weight:900'),
    })
    expect(faces.map((face) => face.url)).toEqual(['f.woff2', 'f.woff2'])
  })

  test('leaves out the rules without a family or a url()', async () => {
    const { faces } = await parse({
      'a.css': '@font-face{src:url(a.woff2)}@font-face{font-family:F;src:local("F")}',
    })
    expect(faces).toEqual([])
  })

  test('reads what it can of a stylesheet with errors', async () => {
    const { faces } = await parse({ 'a.css': `a{color:;;}b{:::}?{}${face('')}` })
    expect(faces.map((face) => face.url)).toEqual(['f.woff2'])
  })

  test('lists the features the rules turn on', async () => {
    const { features } = await parse({
      'a.css': 'a{font-variant-numeric:tabular-nums slashed-zero}b{font:small-caps 1rem F}',
      'b.css':
        'a{font-variant:diagonal-fractions;font-feature-settings:"ss01","cv05" 2,"liga" 0,"kern" off}',
    })
    expect(features.sort()).toEqual(
      ['tnum', 'zero', 'smcp', 'frac', 'numr', 'dnom', 'ss01', 'cv05'].sort(),
    )
  })

  test.for([
    ['font-variant-east-asian:ruby jis78', ['ruby', 'jp78']],
    ['font-variant-alternates:historical-forms', ['hist']],
    ['font-variant-numeric:tabular-nums!important', ['tnum']],
    ['font-variant-numeric:slashed-zero ! important', ['zero']],
    ['font-feature-settings:"ss01"!important', ['ss01']],
    ['FONT-VARIANT:Small-Caps', ['smcp']],
    // Any custom property may be the value of one of these, like Tailwind's.
    ['--font-variant:small-caps', ['smcp']],
    [
      '--tw-numeric-spacing:tabular-nums;font-variant-numeric:var(--tw-ordinal,) var(--tw-numeric-spacing,)',
      ['tnum'],
    ],
    ['--Größe_1:"ss01","liga" 0;font-feature-settings:var(--Größe_1)', ['ss01']],
    ['font-variant-numeric:var(--x, slashed-zero)', ['zero']],
    ['font-variant-numeric:var(--x,tabular-nums)', ['tnum']],
    ['--color:red;font-variant:none', []],
  ] as const)('reads the features of `%s`', async ([declaration, expected]) => {
    const { features } = await parse({ 'a.css': `a{color:red;${declaration}}` })
    expect(features).toEqual(expected)
  })
})
