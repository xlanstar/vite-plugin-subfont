import fs from 'node:fs/promises'
import path from 'node:path'
import type { Face, FontProps, Texts } from './scan.js'

// Attributes each character to the font file the browser draws it with, then subsets each file
// to its characters, the axis values it is drawn at and the features it needs.

/** OpenType features browsers apply without CSS asking (HarfBuzz's shapers, Chrome's text-spacing-trim). */
const defaultFeatures = [
  ...['ccmp', 'locl', 'mark', 'mkmk', 'rlig', 'calt', 'clig', 'curs', 'dist', 'kern', 'liga'],
  ...['rclt', 'rvrn', 'abvm', 'blwm', 'ltra', 'ltrm', 'rtla', 'rtlm', 'chws', 'halt'],
  // Arabic, Indic and Hangul shapers.
  ...['isol', 'init', 'medi', 'fina', 'med2', 'fin2', 'fin3', 'stch', 'mset', 'nukt', 'akhn'],
  ...['rphf', 'rkrf', 'pref', 'blwf', 'abvf', 'half', 'pstf', 'vatu', 'cjct', 'cfar', 'pres'],
  ...['abvs', 'blws', 'psts', 'haln', 'ljmo', 'vjmo', 'tjmo'],
]
/** Applied around U+2044 FRACTION SLASH. */
const fractionFeatures = ['frac', 'numr', 'dnom']
/** `font-variant` values → the features they turn on. */
const variantFeatures: Record<string, string[]> = {
  'lining-nums': ['lnum'],
  'oldstyle-nums': ['onum'],
  'proportional-nums': ['pnum'],
  'tabular-nums': ['tnum'],
  'diagonal-fractions': fractionFeatures,
  'stacked-fractions': ['afrc'],
  ordinal: ['ordn'],
  'slashed-zero': ['zero'],
  'discretionary-ligatures': ['dlig'],
  'historical-ligatures': ['hlig'],
  'small-caps': ['smcp'],
  'all-small-caps': ['smcp', 'c2sc'],
  'petite-caps': ['pcap'],
  'all-petite-caps': ['pcap', 'c2pc'],
  unicase: ['unic'],
  'titling-caps': ['titl'],
  sub: ['subs'],
  super: ['sups'],
  jis78: ['jp78'],
  jis83: ['jp83'],
  jis90: ['jp90'],
  jis04: ['jp04'],
  simplified: ['smpl'],
  traditional: ['trad'],
  'full-width': ['fwid'],
  'proportional-width': ['pwid'],
  ruby: ['ruby'],
}

interface Font {
  unicodes: Set<number>
  axes: Record<string, { min: number; default: number; max: number }>
}

export interface Subset {
  /** The original font's path. */
  source: string
  /** The subset's path, with the original's file name. */
  subset: string
  summary: string
}

/**
 * @param sources Emitted font (relative to the base, like `assets/…`) → source path.
 * @param dir Where the subsets are written.
 */
export async function subset(
  faces: Face[],
  texts: Texts,
  sources: Map<string, string>,
  dir: string,
  warn: (message: string) => void,
): Promise<Subset[]> {
  const { convert } = await import('fontverter')
  const hb = await import('harfbuzzjs')
  const subsetFont = (await import('subset-font')).default

  // The build with the subsets swaps fonts by file name, which must then name a single font.
  const names = new Map<string, number>()
  for (const source of new Set(sources.values())) {
    names.set(path.basename(source), (names.get(path.basename(source)) ?? 0) + 1)
  }

  const files = new Map<string, { buffer: Buffer; font: Font }>()
  for (const url of new Set(faces.map((face) => face.url))) {
    const source = sources.get(url)
    if (!source) continue
    const buffer = await fs.readFile(source)
    const face = new hb.Face(new hb.Blob(await convert(buffer, 'sfnt')))
    files.set(url, {
      buffer,
      font: { unicodes: new Set(face.collectUnicodes()), axes: face.getAxisInfos() },
    })
  }
  const ranges = (face: Face) =>
    face.unicodeRange
      ? [...face.unicodeRange.matchAll(/U\+([\da-f?]+)(?:-([\da-f]+))?/gi)].map(([, from, to]) => [
          parseInt(from.replaceAll('?', '0'), 16),
          parseInt((to ?? from).replaceAll('?', 'f'), 16),
        ])
      : [[0, 0x10ffff]]
  const known = faces
    .filter((face) => files.has(face.url))
    .map((face) => {
      const [min, max = min] = face.weight.split(' ').map(Number)
      return { ...face, ranges: ranges(face), weight: [min, max] as const }
    })
  type KnownFace = (typeof known)[number]
  const covers = (face: KnownFace, cp: number) =>
    face.ranges.some(([from, to]) => from <= cp && cp <= to)

  /** Per font file: characters, features, and the values each axis is drawn at (null: keep the axis). */
  const usage = new Map<
    string,
    { chars: Set<number>; features: Set<string>; axes: Map<string, Set<number> | null> }
  >()
  for (const [key, chars] of texts) {
    const [
      family,
      weight,
      style,
      size,
      stretch,
      opticalSizing,
      variationSettings,
      variant,
      featureSettings,
    ] = JSON.parse(key) as FontProps
    const props = {
      families: family.split(/,\s*/).map((name) => name.replace(/^["']|["']$/g, '')),
      weight: Number(weight),
      italic: style !== 'normal',
    }
    const settings: Record<string, number> = Object.fromEntries(
      [...variationSettings.matchAll(/["'](\w{4})["']\s+(-?[\d.]+)/g)].map(([, tag, value]) => [
        tag,
        Number(value),
      ]),
    )
    const features = [
      ...variant.split(' ').flatMap((value) => variantFeatures[value] ?? []),
      ...[...featureSettings.matchAll(/"(\w{4})"(?:\s+(\w+))?/g)]
        .filter(([, , value]) => value !== '0' && value !== 'off')
        .map(([, tag]) => tag),
    ]
    /** The value the browser sets an axis to, or null for ital, slnt and custom axes. */
    const axisValue = (tag: string, face: KnownFace, axisDefault: number) => {
      if (tag in settings) return settings[tag]
      if (tag === 'wght') return clamp(props.weight, ...face.weight)
      if (tag === 'wdth') return parseFloat(stretch)
      if (tag === 'opsz') return opticalSizing === 'auto' ? parseFloat(size) : axisDefault
      return null
    }

    for (const char of chars) {
      const cp = char.codePointAt(0)!
      if (cp < 0x20) continue
      const { face, missed } = pick(props, cp)
      // Downloaded for this character but without it: their subsets keep no characters.
      for (const { url } of missed) usageOf(url)
      if (!face) continue
      const { font } = files.get(face.url)!
      const used = usageOf(face.url)
      used.chars.add(cp)
      for (const feature of features) used.features.add(feature)
      if (cp === 0x2044) for (const feature of fractionFeatures) used.features.add(feature)
      for (const [tag, axis] of Object.entries(font.axes)) {
        const values = used.axes.get(tag)
        const value = axisValue(tag, face, axis.default)
        if (values === null) continue
        if (value === null) used.axes.set(tag, null)
        else used.axes.set(tag, (values ?? new Set()).add(clamp(value, axis.min, axis.max)))
      }
    }
  }

  function usageOf(url: string) {
    const used = usage.get(url) ?? { chars: new Set(), features: new Set(), axes: new Map() }
    return usage.set(url, used).get(url)!
  }

  /**
   * The face a character is drawn with, and the ones the browser downloads before it because their
   * unicode-range covers the character but their file lacks it. Like browsers, it checks families
   * in order and a family's later @font-face rules first.
   */
  function pick(
    { families, weight, italic }: { families: string[]; weight: number; italic: boolean },
    cp: number,
  ): { face?: KnownFace; missed: KnownFace[] } {
    const missed: KnownFace[] = []
    for (const name of families) {
      const candidates = known.filter((face) => face.family === name && covers(face, cp)).reverse()
      const styled = candidates.filter((face) => (face.style !== 'normal') === italic)
      const list = styled.length ? styled : candidates
      const weighted = list.filter((f) => f.weight[0] <= weight && weight <= f.weight[1])
      for (const face of weighted.length ? weighted : list) {
        if (files.get(face.url)!.font.unicodes.has(cp)) return { face, missed }
        missed.push(face)
      }
    }
    return { missed }
  }

  const results: Subset[] = []
  for (const [url, used] of usage) {
    const { buffer, font } = files.get(url)!
    const source = sources.get(url)!
    const name = path.basename(source)
    if (names.get(name)! > 1) {
      warn(`vite-subfont: kept ${url} whole, as another font is also named ${name}`)
      continue
    }
    const variationAxes: Record<string, number | { min: number; max: number }> = {}
    for (const [tag, values] of used.axes) {
      if (!values) continue
      const axis = font.axes[tag]
      const min = Math.min(...values)
      const max = Math.max(...values)
      if (min <= axis.min && max >= axis.max) continue
      variationAxes[tag] = min === max ? min : { min, max }
    }
    // Chrome rejects a font without characters; one outside its unicode-range is never drawn.
    const chars = used.chars.size ? used.chars : [Math.min(...font.unicodes)]
    const output = await subsetFont(buffer, String.fromCodePoint(...chars), {
      variationAxes,
      keepFeatures: [...defaultFeatures, ...used.features],
      // Chrome also rejects an empty glyf table, as when the characters are spaces.
      notdefOutline: true,
    })
    if (output.length >= buffer.length) continue
    const file = path.join(dir, name)
    await fs.writeFile(file, output, { flag: 'wx' })
    const axes = Object.entries(variationAxes).map(([tag, v]) =>
      typeof v === 'number' ? `${tag} ${v}` : `${tag} ${v.min}–${v.max}`,
    )
    results.push({
      source,
      subset: file,
      summary: `  ${name}  ${kb(buffer.length)} → ${kb(output.length)}  (${[`${used.chars.size} chars`, ...axes].join(', ')})`,
    })
  }
  return results.sort((a, b) => a.summary.localeCompare(b.summary))
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`
