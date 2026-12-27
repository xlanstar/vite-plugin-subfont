import fs from 'node:fs/promises'
import path from 'node:path'
import subsetFont from 'subset-font'
import { describe, expect, test } from 'vitest'
import type { Face, PageGroup } from '../dist/scan.js'
import { type SubsetOptions, featureTags, subset } from '../dist/subset.js'
import { axesOf, charsOf, folder, fontProps, openFont, readFont } from './helpers.js'

// Subsets fonts for faces and texts given as the scan would.

const latin = 'inter-latin-wght-normal'
const cyrillic = 'inter-cyrillic-wght-normal'
const vietnamese = 'inter-vietnamese-wght-normal'
const serifOpsz = 'source-serif-4-latin-opsz-normal'

const face = (url: string, descriptors: Partial<Face> = {}): Face => ({
  family: 'F',
  style: 'normal',
  weight: '100 900',
  stretch: 'auto',
  unicodeRange: '',
  url,
  ...descriptors,
})

const codePoints = (text: string) => new Set([...text].map((char) => char.codePointAt(0)!))

type Props = NonNullable<Parameters<typeof fontProps>[0]>

/** Pages with some faces, and the texts they draw with some font properties. */
interface Pages {
  faces?: Face[]
  texts?: [Props, string][]
}

/**
 * Subsets `fonts`, the font (or its name in devDependencies) each URL of the faces has, for the
 * texts of the `groups` of pages, or of a single one. Returns the characters and axes each URL
 * keeps, the messages, and the results.
 */
async function run({
  fonts,
  faces,
  texts,
  groups = [{ faces, texts }],
  ...options
}: {
  fonts: Record<string, string | Buffer>
  groups?: Pages[]
} & Pages &
  Partial<Omit<SubsetOptions, 'groups'>>) {
  const root = await folder({ 'out/.keep': '', 'subsets/.keep': '' })
  const sources = new Map<string, string[]>()
  for (const [url, font] of Object.entries(fonts)) {
    const source = path.join(root, 'src', url)
    await fs.mkdir(path.dirname(source), { recursive: true })
    await fs.writeFile(source, typeof font === 'string' ? await readFont(font) : font)
    sources.set(url, [source])
  }
  const warnings: string[] = []
  const infos: string[] = []
  const results = await subset({
    groups: groups.map(({ faces = [], texts = [] }): PageGroup => ({
      faces,
      texts: new Map(texts.map(([props, text]) => [fontProps(props), new Set(text)])),
    })),
    extra: { texts: [], faces: [], features: [] },
    sources,
    outDir: path.join(root, 'out'),
    dir: path.join(root, 'subsets'),
    fallback: false,
    warn: (message) => warnings.push(message),
    info: (message) => infos.push(message),
    ...options,
  })
  const kept: Record<string, string> = {}
  const axes: Record<string, Record<string, number[]>> = {}
  const features: Record<string, string[]> = {}
  for (const result of results) {
    const url = path.relative(path.join(root, 'src'), result.sources[0]).split(path.sep).join('/')
    const font = await openFont(await fs.readFile(result.subset))
    kept[url] = result.drop ? '(dropped)' : charsOf(font)
    axes[url] = axesOf(font)
    features[url] = font.getTableFeatureTags('GSUB')
  }
  return { results, kept, axes, features, warnings, infos }
}

describe('featureTags', () => {
  test('maps font-variant values to features', () => {
    expect(featureTags('normal', 'normal')).toEqual([])
    expect(featureTags('all-small-caps tabular-nums unknown', 'normal')).toEqual([
      'smcp',
      'c2sc',
      'tnum',
    ])
  })

  test('reads the features font-feature-settings turns on', () => {
    expect(
      featureTags('normal', `"ss01", 'cv05' 3, "zero" on, "liga" 0, "calt" off, "toolong"`),
    ).toEqual(['ss01', 'cv05', 'zero'])
  })
})

describe('subset, attributing text to faces', () => {
  test('goes through the families in order, for the characters each has', async () => {
    const { kept } = await run({
      fonts: { 'a.woff2': latin, 'b.woff2': cyrillic },
      faces: [face('a.woff2', { family: 'A' }), face('b.woff2', { family: 'My B' })],
      texts: [[{ family: 'Missing, A, "My B", serif' }, 'xЖ']],
    })
    expect(kept).toEqual({ 'a.woff2': 'x', 'b.woff2': 'Ж' })
  })

  test('matches family names in any case, with commas and quotes in them', async () => {
    const { kept, warnings } = await run({
      fonts: { 'a.woff2': latin, 'b.woff2': serifOpsz, 'c.woff2': cyrillic },
      faces: [
        face('a.woff2', { family: 'My Font' }),
        face('b.woff2', { family: 'B, "C"' }),
        face('c.woff2', { family: 'Ж' }),
      ],
      texts: [
        [{ family: '"my font", serif' }, 'a'],
        [{ family: String.raw`"b, \"c\"", serif` }, 'b'],
        [{ family: 'ж,serif' }, 'Ж'],
      ],
    })
    expect(kept).toEqual({ 'a.woff2': 'a', 'b.woff2': 'b', 'c.woff2': 'Ж' })
    expect(warnings).toEqual([])
  })

  test("tries a family's later rules first, within their unicode-range", async () => {
    const { kept } = await run({
      fonts: { 'a.woff2': latin, 'b.woff2': serifOpsz },
      faces: [face('a.woff2'), face('b.woff2', { unicodeRange: 'U+61-62, U+004?' })],
      texts: [[{}, 'abcAP']],
    })
    expect(kept).toEqual({ 'a.woff2': 'Pc', 'b.woff2': 'Aab' })
  })

  test('matches the style, and falls back to the other when the family lacks it', async () => {
    const fonts = { 'normal.woff2': latin, 'italic.woff2': serifOpsz }
    const faces = [face('normal.woff2'), face('italic.woff2', { style: 'italic' })]
    const texts: [Props, string][] = [
      [{}, 'a'],
      [{ style: 'italic' }, 'b'],
      [{ style: 'oblique' }, 'c'],
    ]
    expect((await run({ fonts, faces, texts })).kept).toEqual({
      'normal.woff2': 'a',
      'italic.woff2': 'bc',
    })
    expect((await run({ fonts, faces: [faces[0]], texts })).kept).toEqual({ 'normal.woff2': 'abc' })
  })

  // As measured in Chromium, where italic is 14 degrees.
  test('matches oblique text and faces by their angle', async () => {
    const styles = {
      n: 'normal',
      5: 'oblique 5deg',
      d: 'oblique 13deg',
      e: 'oblique 14deg',
      o: 'oblique',
      i: 'italic',
      k: 'oblique 20deg',
    }
    const kept = async (...faceStyles: [string, string]) =>
      (
        await run({
          fonts: { 'a.woff2': latin, 'b.woff2': serifOpsz },
          faces: [
            face('a.woff2', { style: faceStyles[0] }),
            face('b.woff2', { style: faceStyles[1] }),
          ],
          texts: Object.entries(styles).map(([char, style]) => [{ style }, char]),
        })
      ).kept
    expect(await kept('normal', 'italic')).toEqual({ 'a.woff2': '5dn', 'b.woff2': 'eiko' })
    expect(await kept('italic', 'auto')).toEqual({ 'a.woff2': 'eiko', 'b.woff2': '5dn' })
    expect(await kept('oblique 5deg', 'oblique 20deg')).toEqual({
      'a.woff2': '5dn',
      'b.woff2': 'eiko',
    })
    expect(await kept('italic', 'oblique 20deg 0.05turn')).toEqual({
      'a.woff2': '5deino',
      'b.woff2': 'k',
    })
    // Normal text matches both, see the ties below.
    expect(await kept('normal', 'oblique 0deg 10deg')).toEqual({
      'a.woff2': 'n',
      'b.woff2': '5deikno',
    })
  })

  test('matches the weight', async () => {
    const { kept } = await run({
      fonts: { 'light.woff2': latin, 'bold.woff2': serifOpsz },
      faces: [face('light.woff2', { weight: '100 500' }), face('bold.woff2', { weight: '700' })],
      texts: [
        [{ weight: '400' }, 'a'],
        [{ weight: '700' }, 'b'],
      ],
    })
    expect(kept).toEqual({ 'light.woff2': 'a', 'bold.woff2': 'b' })
  })

  test('matches weights given as keywords, in any order or not given', async () => {
    const kept = async (...weights: [string, string]) =>
      (
        await run({
          fonts: { 'a.woff2': latin, 'b.woff2': serifOpsz },
          faces: [face('a.woff2', { weight: weights[0] }), face('b.woff2', { weight: weights[1] })],
          texts: [
            [{ weight: '400' }, 'r'],
            [{ weight: '700' }, 'b'],
          ],
        })
      ).kept
    expect(await kept('normal', 'bold')).toEqual({ 'a.woff2': 'r', 'b.woff2': 'b' })
    expect(await kept('bold', 'normal')).toEqual({ 'a.woff2': 'b', 'b.woff2': 'r' })
    expect(await kept('500 100', '900 600')).toEqual({ 'a.woff2': 'r', 'b.woff2': 'b' })
    // Matched as 400.
    expect(await kept('bold', 'auto')).toEqual({ 'a.woff2': 'b', 'b.woff2': 'r' })
  })

  test('looks for the nearest weight like browsers', async () => {
    // One font per weight, whichever order the rules are in.
    const weights = ['400', '700']
    const nearest = async (weight: string, order: string[]) => {
      const { kept } = await run({
        fonts: { '400.woff2': latin, '700.woff2': serifOpsz },
        faces: order.map((weight) => face(`${weight}.woff2`, { weight })),
        texts: [[{ weight }, 'a']],
      })
      return Object.keys(kept)
    }
    for (const order of [weights, [...weights].reverse()]) {
      const drawn: Record<string, string[]> = {}
      for (const weight of ['100', '300', '450', '500', '501', '600', '900']) {
        const [url] = await nearest(weight, order)
        drawn[url] = [...(drawn[url] ?? []), weight]
      }
      expect(drawn).toEqual({
        '400.woff2': ['100', '300', '450', '500'],
        '700.woff2': ['501', '600', '900'],
      })
    }
  })

  test('from 400 to 500, looks up to 500, then lighter, then bolder', async () => {
    const nearest = async (weight: string, ...weights: string[]) => {
      const names = [latin, serifOpsz]
      const { kept } = await run({
        fonts: Object.fromEntries(weights.map((weight, i) => [`${weight}.woff2`, names[i]])),
        faces: weights.map((weight) => face(`${weight}.woff2`, { weight })),
        texts: [[{ weight }, 'a']],
      })
      return Object.keys(kept)
    }
    expect(await nearest('400', '300', '500')).toEqual(['500.woff2'])
    expect(await nearest('400', '100', '501')).toEqual(['100.woff2'])
    expect(await nearest('300', '200', '350')).toEqual(['200.woff2'])
    expect(await nearest('600', '500', '900')).toEqual(['900.woff2'])
  })

  test('matches the width first, narrower ones up to 100% and wider ones above', async () => {
    const kept = async (...stretches: [string, string]) =>
      (
        await run({
          fonts: { 'a.woff2': latin, 'b.woff2': serifOpsz },
          faces: [
            face('a.woff2', { stretch: stretches[0], style: 'italic' }),
            face('b.woff2', { stretch: stretches[1] }),
          ],
          texts: [
            [{ stretch: '50%' }, '1'],
            [{ stretch: '90%' }, '2'],
            [{ stretch: '100%' }, '3'],
            [{ stretch: '110%' }, '4'],
          ],
        })
      ).kept
    expect(await kept('condensed', '125%')).toEqual({ 'a.woff2': '123', 'b.woff2': '4' })
    expect(await kept('50% 80%', 'auto')).toEqual({ 'a.woff2': '12', 'b.woff2': '34' })
    expect(await kept('100% 200%', 'semi-condensed')).toEqual({ 'a.woff2': '34', 'b.woff2': '12' })
  })

  test("goes to the next family, not to the family's other weights", async () => {
    const { kept } = await run({
      fonts: { 'regular.woff2': latin, 'bold.woff2': serifOpsz, 'next.woff2': latin },
      faces: [
        face('regular.woff2', { weight: '400' }),
        face('bold.woff2', { weight: '700', unicodeRange: 'U+41-5A' }),
        face('next.woff2', { family: 'G' }),
      ],
      texts: [[{ family: 'F, G', weight: '700' }, 'Aa']],
    })
    expect(kept).toEqual({ 'bold.woff2': 'A', 'next.woff2': 'a' })
  })

  // The browser takes the faces with the same descriptors together, and which it prefers of those
  // that match as well depends on neither their order nor their ranges.
  test('keeps text in each of the faces that match it as well with other descriptors', async () => {
    const { kept } = await run({
      fonts: { 'a.woff2': latin, 'b.woff2': serifOpsz },
      faces: [face('a.woff2', { weight: '300 500' }), face('b.woff2', { weight: '400 700' })],
      texts: [
        [{ weight: '450' }, 'a'],
        [{ weight: '600' }, 'b'],
      ],
    })
    expect(kept).toEqual({ 'a.woff2': 'a', 'b.woff2': 'ab' })
  })

  test('and in the next family when one of them lacks it', async () => {
    const tied = async (weight: string, unicodeRange: string, text: string) =>
      (
        await run({
          fonts: { 'a.woff2': latin, 'b.woff2': serifOpsz, 'next.woff2': latin },
          faces: [
            face('a.woff2', { weight: '400 900' }),
            face('b.woff2', { weight, unicodeRange }),
            face('next.woff2', { family: 'G' }),
          ],
          texts: [[{ family: 'F, G' }, text]],
        })
      ).kept
    expect(await tied('400', 'U+26', '&a')).toEqual({
      'a.woff2': '&a',
      'b.woff2': '&',
      'next.woff2': 'a',
    })
    // Without b.woff2, which draws nothing, `a` would never be drawn with the next family.
    expect(await tied('400', 'U+4E00-9FFF', 'a中')).toEqual({
      'a.woff2': 'a',
      'b.woff2': '',
      'next.woff2': 'a',
    })
    // The same descriptors, whichever way they are written.
    expect(await tied('900 400', 'U+26', '&a')).toEqual({ 'a.woff2': 'a', 'b.woff2': '&' })
  })

  // Dropping the bold face would draw the text it doesn't cover with the regular one.
  test('keeps a face that draws nothing but keeps the text it does not cover from another', async () => {
    const { kept } = await run({
      fonts: { 'regular.woff2': latin, 'bold.woff2': serifOpsz },
      faces: [
        face('regular.woff2', { weight: '400' }),
        face('bold.woff2', { weight: '700', unicodeRange: 'U+4E00-9FFF' }),
      ],
      texts: [[{ weight: '700' }, 'a中']],
    })
    expect(kept).toEqual({ 'bold.woff2': '' })
  }, 5000)

  test('keeps one such face, of the family that would draw the text', async () => {
    const { kept } = await run({
      fonts: {
        'regular.woff2': latin,
        'bold-1.woff2': serifOpsz,
        'bold-2.woff2': cyrillic,
        'next-regular.woff2': cyrillic,
        'next-bold.woff2': serifOpsz,
      },
      faces: [
        face('regular.woff2', { weight: '400' }),
        face('bold-1.woff2', { weight: '700', unicodeRange: 'U+4E00-9FFF' }),
        face('bold-2.woff2', { weight: '700', unicodeRange: 'U+4E00-9FFF' }),
        // Has no `a` at any weight, so its bold face keeps no text from another.
        face('next-regular.woff2', { family: 'G', weight: '400', unicodeRange: 'U+400-4FF' }),
        face('next-bold.woff2', { family: 'G', weight: '700', unicodeRange: 'U+4E00-9FFF' }),
      ],
      texts: [[{ family: 'F, G', weight: '700' }, 'a中']],
    })
    expect(kept).toEqual({
      'bold-1.woff2': '(dropped)',
      'bold-2.woff2': '',
      'next-bold.woff2': '(dropped)',
    })
  }, 5000)

  // As measured in Chromium: the font draws ẽ with e and a tilde rather than leave it to the next.
  test('keeps the parts of a letter the font only has in parts', async () => {
    const drawn = async (unicodeRange: string, text: string) => {
      const { kept, warnings } = await run({
        fonts: { 'a.woff2': latin, 'next.woff2': vietnamese },
        faces: [face('a.woff2', { unicodeRange }), face('next.woff2', { family: 'G' })],
        texts: [[{ family: 'F, G' }, text]],
      })
      expect(warnings).toEqual([])
      return kept
    }
    expect(await drawn('', '\u1ebd')).toEqual({ 'a.woff2': 'e\u0303' })
    // As few as it can: õ is in the font.
    expect(await drawn('', '\u1e4d')).toEqual({ 'a.woff2': 'õ\u0301' })
    // The rule must cover the letter and its parts.
    expect(await drawn('U+0-FF, U+303', '\u1ebd')).toEqual({ 'next.woff2': '\u1ebd' })
    expect(await drawn('U+0-FF, U+1EBD', '\u1ebd')).toEqual({
      'a.woff2': '(dropped)',
      'next.woff2': '\u1ebd',
    })
  })

  // The scan and `include` add é to an e and an acute.
  test('keeps decomposed text in fonts with the composed letter or its parts, without a warning', async () => {
    const original = await readFont(latin)
    const drawn = async (chars: string) => {
      const { kept, warnings, infos } = await run({
        fonts: { 'a.woff2': await subsetFont(original, `abc${chars}`) },
        faces: [face('a.woff2')],
        texts: [[{}, 'e\u0301é']],
        extra: {
          texts: [{ chars: codePoints('e\u0301é') }],
          faces: [face('a.woff2')],
          features: [],
        },
      })
      return { kept: kept['a.woff2'], messages: [...warnings, ...infos] }
    }
    expect(await drawn('e\u0301')).toEqual({ kept: 'e\u0301', messages: [] })
    expect(await drawn('e\u0301é')).toEqual({ kept: 'eé\u0301', messages: [] })
  })

  // Page a has no bold face, so the browser makes its text bold itself.
  test('attributes the text of each page with its own faces', async () => {
    const regular = face('regular.woff2', { weight: '400' })
    const { kept } = await run({
      fonts: { 'regular.woff2': latin, 'bold.woff2': serifOpsz },
      groups: [
        { faces: [regular], texts: [[{ weight: '700' }, 'x']] },
        {
          faces: [regular, face('bold.woff2', { weight: '700' })],
          texts: [
            [{ weight: '400' }, 'y'],
            [{ weight: '700' }, 'z'],
          ],
        },
      ],
    })
    expect(kept).toEqual({ 'regular.woff2': 'xy', 'bold.woff2': 'z' })
  })

  test('drops a font only if no page would draw its text with another', async () => {
    const regular = face('regular.woff2', { weight: '400' })
    const bold = face('bold.woff2', { weight: '700', unicodeRange: 'U+4E00-9FFF' })
    const text = (char: string): [Props, string][] => [[{ weight: '700' }, char]]
    // Downloaded by the first page, for a character it lacks.
    const dropping = { faces: [bold], texts: text('中') }
    const keptWith = async (group: Pages) =>
      (
        await run({
          fonts: { 'regular.woff2': latin, 'bold.woff2': serifOpsz },
          groups: [dropping, group],
        })
      ).kept
    expect(await keptWith({ faces: [regular], texts: text('a') })).toEqual({
      'regular.woff2': 'a',
      'bold.woff2': '(dropped)',
    })
    // Without the bold face, it would draw its text with the regular one.
    expect(await keptWith({ faces: [regular, bold], texts: text('a') })).toEqual({
      'bold.woff2': '',
    })
  })

  test('leaves alone the fonts that are not used', async () => {
    const { results } = await run({
      fonts: { 'a.woff2': latin, 'b.woff2': cyrillic },
      faces: [face('a.woff2', { family: 'A' }), face('b.woff2', { unicodeRange: 'U+400-4FF' })],
      texts: [[{}, 'a']],
    })
    expect(results).toEqual([])
  })
})

describe('subset, narrowing the axes', () => {
  const fonts = { 'a.woff2': serifOpsz }
  const axesFor = async (texts: Props[], descriptors: Partial<Face> = {}) =>
    (
      await run({
        fonts,
        faces: [face('a.woff2', descriptors)],
        texts: texts.map((props) => [props, 'a'] as [Props, string]),
      })
    ).axes['a.woff2']

  test('to the range of the values drawn', async () => {
    expect(
      await axesFor([
        { weight: '300', size: '10px' },
        { weight: '600', size: '40.5px' },
      ]),
    ).toEqual({ wght: [300, 600], opsz: [10, 40.5] })
  })

  test("within the font's and the rule's", async () => {
    // 100 and 1000 are drawn at the ends of the axis, so it stays whole.
    expect(await axesFor([{ weight: '100' }, { weight: '1000' }], { weight: '1 1000' })).toEqual({
      wght: [200, 900],
    })
    expect(
      await axesFor(
        [
          { weight: '100', size: '1px' },
          { weight: '900', size: '99px' },
        ],
        {
          weight: '400 600',
        },
      ),
    ).toEqual({ wght: [400, 600], opsz: [8, 60] })
  })

  test('to every weight drawn when the rule has no font-weight', async () => {
    const texts = [{ weight: '300' }, { weight: '700' }]
    expect(await axesFor(texts, { weight: 'auto' })).toMatchObject({ wght: [300, 700] })
    // At 400 only, the browser makes the text bold itself.
    expect((await axesFor(texts, { weight: 'normal' })).wght).toBeUndefined()
    const { axes } = await run({
      fonts,
      extra: {
        texts: [{ chars: new Set([0x61]), weight: [600, 700] }],
        faces: [face('a.woff2', { weight: 'auto' })],
        features: [],
      },
    })
    expect(axes['a.woff2']).toMatchObject({ wght: [600, 700] })
  })

  test('with font-variation-settings first', async () => {
    const variationSettings = '"wght" 550, "opsz" 20'
    expect(
      await axesFor([
        { variationSettings },
        { variationSettings: '"opsz" 30, "wght" 650', weight: '900' },
      ]),
    ).toEqual({ wght: [550, 650], opsz: [20, 30] })
  })

  test('with opsz at its default without optical sizing', async () => {
    const font = await openFont(await readFont(serifOpsz))
    const initial = font.getAxisInfos().opsz.default
    const axes = await axesFor([
      { opticalSizing: 'none', size: '50px' },
      { size: '50px', weight: '700' },
    ])
    expect(axes.opsz).toEqual([initial, 50])
  })
})

describe('subset, keeping features', () => {
  test('keeps those the text turns on, and the fractions around a fraction slash', async () => {
    const featuresFor = async (props: Props, text: string) =>
      (
        await run({
          fonts: { 'a.woff2': latin },
          faces: [face('a.woff2')],
          texts: [[props, text]],
        })
      ).features['a.woff2']
    const digits = '0123456789'
    const initial = await featuresFor({}, digits)
    expect(initial).not.toContain('tnum')
    expect(initial).not.toContain('frac')
    expect(await featuresFor({ variant: 'tabular-nums' }, digits)).toContain('tnum')
    expect(await featuresFor({ featureSettings: '"tnum"' }, digits)).toContain('tnum')
    expect(await featuresFor({}, `${digits}\u2044`)).toContain('frac')
  })
})

describe('subset, writing the files', () => {
  test('keeps the fonts that share a file name whole, with a warning each', async () => {
    const { results, warnings } = await run({
      fonts: { 'a/font.woff2': latin, 'b/font.woff2': serifOpsz },
      faces: [face('a/font.woff2', { family: 'A' }), face('b/font.woff2', { family: 'B' })],
      texts: [
        [{ family: 'A' }, 'a'],
        [{ family: 'B' }, 'b'],
      ],
    })
    expect(results).toEqual([])
    expect(warnings).toEqual(
      ['a', 'b'].map(
        (dir) =>
          `vite-plugin-subfont: kept ${dir}/font.woff2 whole, as another font is also named font.woff2`,
      ),
    )
  })

  test('leaves a font its subset would not make smaller', async () => {
    const options = {
      faces: [face('a.woff2')],
      texts: [[{}, 'ЖЯ']] as [Props, string][],
    }
    const [{ subset: file }] = (await run({ fonts: { 'a.woff2': cyrillic }, ...options })).results
    // Again, there is nothing left to remove.
    const { results } = await run({ fonts: { 'a.woff2': await fs.readFile(file) }, ...options })
    expect(results).toEqual([])
  })

  test("reports the original's characters as ranges, and the changes in a summary", async () => {
    const { results } = await run({
      fonts: { 'a.woff2': cyrillic },
      faces: [face('a.woff2')],
      texts: [[{ weight: '500' }, 'ЖЯ']],
    })
    const [{ ranges, summary, drop }] = results
    const cps = ranges.flatMap(([from, to]) =>
      Array.from({ length: to - from + 1 }, (_, i) => from + i),
    )
    const font = await openFont(await readFont(cyrillic))
    expect(cps).toEqual([...font.collectUnicodes()].sort((a, b) => a - b))
    // Merged: no range touches the next.
    expect(ranges.every(([from], i) => !i || from > ranges[i - 1][1] + 1)).toBe(true)
    expect(drop).toBe(false)
    expect(summary).toMatch(/^ {2}a\.woff2 {2}[\d.]+ KiB → [\d.]+ KiB {2}\(2 chars, wght 500\)$/)
  })

  test('drops a font without characters', async () => {
    const empty = await subsetFont(await readFont(latin), '', { notdefOutline: true })
    expect(charsOf(await openFont(empty))).toBe('')
    const { kept } = await run({
      fonts: { 'a.woff2': latin, 'empty.woff2': empty },
      faces: [face('a.woff2'), face('empty.woff2')],
      texts: [[{}, 'a']],
    })
    expect(kept).toEqual({ 'a.woff2': 'a', 'empty.woff2': '(dropped)' })
  })

  test('says a font that draws nothing is only a fallback, with `fallback`', async () => {
    const options = {
      fonts: { 'a.woff2': latin, 'b.woff2': cyrillic },
      faces: [face('a.woff2'), face('b.woff2')],
      texts: [[{}, 'a']] as [Props, string][],
    }
    const summaries = async (fallback: boolean) =>
      (await run({ ...options, fallback })).results
        .filter((result) => result.drop)
        .map((result) => result.summary.replace(/[\d.]+ KiB/, 'N KiB'))
    expect(await summaries(false)).toEqual(['  b.woff2  N KiB → @font-face removed  (0 chars)'])
    expect(await summaries(true)).toEqual(['  b.woff2  N KiB → fallback only  (0 chars)'])
  })
})

describe('subset, reporting the characters no font has', () => {
  test('by font-family, but spaces, hyphens, ignorable characters and system fonts', async () => {
    const { warnings, infos } = await run({
      fonts: { 'a.woff2': latin },
      faces: [face('a.woff2')],
      texts: [
        [{ family: 'F, serif' }, 'a\u3000\u2010\u200d中\u{e000}'],
        [{ family: 'serif' }, '文'],
      ],
    })
    expect(warnings).toEqual([
      'vite-plugin-subfont: no web font has these characters, so browsers draw them with a system font:\n' +
        '  F, serif: 中 U+E000',
    ])
    expect(infos).toEqual([])
  })

  test("once by font-family for all pages, but with each page's own faces", async () => {
    const { warnings } = await run({
      fonts: { 'a.woff2': latin, 'b.woff2': cyrillic },
      groups: [
        { faces: [face('a.woff2')], texts: [[{}, 'aЖ中']] },
        { faces: [face('a.woff2'), face('b.woff2')], texts: [[{ weight: '700' }, 'aЯ文']] },
        // Has no web font for it.
        { faces: [], texts: [[{}, '字']] },
      ],
    })
    expect(warnings).toEqual([expect.stringMatching(/system font:\n {2}F: Ж 中 文$/)])
  })

  // The scan and `include` add the composed letters to decomposed text.
  test('but the composed letters of decomposed text whose parts a font has', async () => {
    const faces = [
      face('a.woff2', { unicodeRange: 'U+61-7A, U+F5, U+300-301' }),
      // Can't be read: it may have any character of its unicode-range.
      face('https://fonts.test/a.woff2', { unicodeRange: 'U+304B, U+3099, U+1100-11FF' }),
    ]
    const missing = async (text: string) => {
      const { warnings, infos } = await run({
        fonts: { 'a.woff2': latin },
        faces,
        texts: [[{}, text]],
        extra: {
          texts: [{ chars: codePoints(text) }],
          faces,
          features: [],
        },
      })
      return [...warnings, ...infos].map((message) => message.split(': ').at(-1))
    }
    expect(await missing('e\u0301é')).toEqual([])
    // õ and an acute.
    expect(await missing('õ\u0301ṍ')).toEqual([])
    expect(await missing('か\u3099が\u1112\u1161\u11ab한')).toEqual([])
    // Not from the parts: nothing tells the text has it decomposed.
    expect(await missing('é')).toEqual(['é', 'é'])
    // One of the parts is missing too.
    expect(await missing('e\u0323ẹ')).toEqual(['\u0323 ẹ', '\u0323 ẹ'])
  })

  test('counts those of the fonts the build does not emit', async () => {
    const outDir = await folder({ 'fonts/public.woff2': await readFont(cyrillic) })
    const { results, warnings } = await run({
      fonts: {},
      outDir,
      faces: [
        face('fonts/public.woff2'),
        // Can't be read: it may have any character of its unicode-range.
        face('https://fonts.test/a.woff2', { unicodeRange: 'U+4E00-9FFF' }),
      ],
      texts: [[{}, 'Ж中a']],
    })
    expect(results).toEqual([])
    expect(warnings).toEqual([expect.stringMatching(/\n {2}F: a$/)])
  })

  test('leaves out the files that are not fonts it reads', async () => {
    const outDir = await folder({ 'fonts/public.eot': 'not a font', 'empty.woff2': '' })
    const { results, warnings } = await run({
      fonts: { 'broken.woff2': Buffer.from('wOF2 broken'), 'a.woff2': latin },
      outDir,
      faces: [
        face('a.woff2'),
        face('fonts/public.eot', { family: 'Public' }),
        face('empty.woff2', { family: 'Empty' }),
        face('broken.woff2', { family: 'Broken' }),
      ],
      texts: [
        [{}, 'a'],
        [{ family: 'Public, Empty, Broken' }, 'b'],
      ],
    })
    expect(results.map((result) => path.basename(result.subset))).toEqual(['a.woff2'])
    expect(warnings).toEqual([])
  })

  test('lists at most 100', async () => {
    const chars = new Set(Array.from({ length: 105 }, (_, i) => 0x4e00 + i))
    const { infos, warnings } = await run({
      fonts: { 'a.woff2': latin },
      extra: { texts: [{ chars }], faces: [face('a.woff2')], features: [] },
    })
    expect(warnings).toEqual([])
    expect(infos).toHaveLength(1)
    expect(infos[0]).toContain('of `include` and `text`: 一 ')
    expect(infos[0]).toMatch(/ … \(5 more\)$/)
  })
})

describe('subset, keeping the characters of include', () => {
  test('keeps the parts of the letters a font only has in parts', async () => {
    const { kept, infos } = await run({
      fonts: { 'a.woff2': latin },
      extra: {
        texts: [{ chars: new Set([0x1ebd]) }],
        faces: [face('a.woff2')],
        features: [],
      },
    })
    expect(kept).toEqual({ 'a.woff2': 'e\u0303' })
    expect(infos).toEqual([])
  })

  test('adds them to those drawn, with the axes they widen', async () => {
    const { kept, axes } = await run({
      fonts: { 'a.woff2': latin, 'b.woff2': serifOpsz },
      faces: [face('a.woff2'), face('b.woff2', { family: 'G' })],
      texts: [
        [{ weight: '400' }, 'a'],
        [{ family: 'G', size: '20px' }, 'a'],
      ],
      extra: {
        texts: [
          { chars: new Set([0x62]), families: ['f'], weight: [600, 700] },
          { chars: new Set([0x63]), families: ['G'] },
        ],
        faces: [face('a.woff2'), face('b.woff2', { family: 'G' })],
        features: [],
      },
    })
    expect(kept).toEqual({ 'a.woff2': 'ab', 'b.woff2': 'ac' })
    expect(axes).toEqual({
      'a.woff2': { wght: [400, 700] },
      'b.woff2': { wght: [200, 900], opsz: [8, 60] },
    })
  })
  // A face whose file lacks the text drawn under its unicode-range is dropped, unless it has
  // characters of `include` or `text`.
  test.for([
    // The subset of a dropped face keeps its first character, see writeSubset.
    { text: '', drop: true, chars: '\0' },
    { text: 'Ā', drop: false, chars: 'Ā' },
  ])(
    'drops a face that draws no character unless `text` has some of its own ($text)',
    async ({ text, drop, chars }) => {
      const faces = [
        face('fill.woff2'),
        // Latin-ext has neither letter drawn.
        face('ext.woff2', { unicodeRange: 'U+41-7A, U+100-17F' }),
      ]
      const { results, axes } = await run({
        fonts: { 'fill.woff2': latin, 'ext.woff2': 'inter-latin-ext-wght-normal' },
        faces,
        texts: [[{}, 'Hi']],
        extra: { texts: [{ chars: codePoints(text) }], faces, features: [] },
      })
      const ext = results.find((result) => path.basename(result.subset) === 'ext.woff2')!
      expect(ext.drop).toBe(drop)
      expect(charsOf(await openFont(await fs.readFile(ext.subset)))).toBe(chars)
      expect(axes['ext.woff2']).toEqual({ wght: [100, 900] })
    },
  )

  // Faces by their descriptors. Those of the entry's weights keep its characters, as do the ones
  // browsers draw its other weights with, in each style and width: it says neither.
  test.for([
    { weight: [700, 700], faces: '400, 700', kept: '700' },
    { weight: [500, 500], faces: '400, 700', kept: '400' },
    { weight: [600, 600], faces: '400, 700', kept: '700' },
    { weight: [400, 700], faces: '400, 900', kept: '400, 900' },
    { weight: [400, 700], faces: '300, 500, 600, 800, 900', kept: '500, 600, 800' },
    { weight: [700, 700], faces: '400, 700, 400 italic', kept: '400 italic, 700' },
    { weight: [700, 700], faces: '400, 700, 400 normal 75%', kept: '400 normal 75%, 700' },
  ] as const)('keeps the characters at $weight of $faces in $kept', async (entry) => {
    const faces = entry.faces.split(', ').map((name) => {
      const [weight, style, stretch] = name.split(' ')
      return face(`${name}.woff2`, { weight, ...(style && { style }), ...(stretch && { stretch }) })
    })
    const { results } = await run({
      fonts: Object.fromEntries(faces.map(({ url }) => [url, latin])),
      extra: {
        texts: [{ chars: codePoints('Ab'), families: ['f'], weight: entry.weight }],
        faces,
        features: [],
      },
    })
    const kept = results.map((result) => path.basename(result.subset, '.woff2'))
    expect(kept.sort().join(', ')).toBe(entry.kept)
  })
})
