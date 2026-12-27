import fs from 'node:fs/promises'
import path from 'node:path'
import type { IncludedText } from './include.js'
import type { Face, FontProps, PageGroup, Texts } from './scan.js'

// Attributes each character to the font file the browser draws it with, then subsets each file
// to its characters, the axis values it is drawn at and the features it needs. A file that draws
// no character is dropped, with its @font-face rules. The characters of `include` and `text` are
// kept in every file of their families and weights that has them, at every value of the axes
// but those of the weights given.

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
  'historical-forms': ['hist'],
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

interface Axis {
  min: number
  default: number
  max: number
}
interface Font {
  unicodes: Set<number>
  axes: Record<string, Axis>
}

export interface Subset {
  /** The original font's paths: identical files are emitted once. */
  sources: string[]
  /** The subset's path, with the first original's file name. */
  subset: string
  /**
   * Draws no character: the build with the subsets removes its @font-face rules, which it finds
   * by this subset (of no characters) inlined in them.
   */
  drop: boolean
  /** The original's characters, as ranges. */
  ranges: [number, number][]
  summary: string
}

/** Characters to keep in the faces that can draw them, not knowing all their font properties. */
export interface Extra {
  texts: IncludedText[]
  /** The faces to keep them in: those of every page and of the built CSS. */
  faces: Face[]
  /** The features the CSS turns on anywhere. */
  features: string[]
}

export interface SubsetOptions {
  groups: PageGroup[]
  extra: Extra
  /** Emitted font (relative to the base, like `assets/…`) → its source paths. */
  sources: Map<string, string[]>
  /** The client build's output, where the fonts the build doesn't emit are looked up. */
  outDir: string
  /** Where the subsets are written. */
  dir: string
  /** Whether the originals stay as fallbacks, so dropped faces are kept whole instead. */
  fallback: boolean
  warn: (message: string) => void
  info: (message: string) => void
}

/** A font file and what it covers. */
interface FontFile {
  buffer: Buffer
  font: Font
}

type Range = readonly [min: number, max: number]
/** A face with its family in lower case, and its unicode-range, style, weight and stretch parsed. */
interface KnownFace extends Omit<Face, 'style' | 'weight' | 'stretch'> {
  ranges: number[][]
  /** The slopes it is matched at, in degrees. */
  style: Range
  /** The weights it is matched at. */
  weight: Range
  /** The widths it is matched at, in percent. */
  stretch: Range
  /** What browsers clamp the values of its axes to: nothing without the descriptor. */
  axisRanges: { wght: Range; wdth: Range }
}

/** The font properties faces are matched to. */
type MatchedProps = ReturnType<typeof parseFontProps>['props']

/** Per font file: characters, features, and the values each axis is drawn at (null: keep the axis). */
interface FileUsage {
  chars: Set<number>
  features: Set<string>
  axes: Map<string, Set<number> | null>
}
type Usage = Map<string, FileUsage>
/** A group of pages, with the faces whose files are read. */
interface KnownGroup {
  known: KnownFace[]
  texts: Texts
}
/** Per texts key: the URLs of the font files that may draw each character, joined; empty for none. */
type Picks = Map<string, Map<number, string>>

export async function subset({
  groups,
  extra,
  sources,
  outDir,
  dir,
  fallback,
  warn,
  info,
}: SubsetOptions): Promise<Subset[]> {
  // The build with the subsets swaps fonts by file name, which must then name a single emitted
  // font: identical files under one name are fine, as they are emitted once.
  const names = urlsByName(sources)
  const sharedName = (url: string) =>
    sources
      .get(url)!
      .map((source) => path.basename(source))
      .find((name) => names.get(name)!.size > 1)

  const allFaces = [...groups.flatMap((group) => group.faces), ...extra.faces]
  const files = await loadFonts(allFaces, (url) => sources.get(url)?.[0])
  // Fonts the build doesn't emit, like those in public/: never subset, only checked for the
  // characters no font has.
  const others = await loadFonts(allFaces, (url) =>
    sources.has(url) || /^[a-z][a-z\d+.-]*:/i.test(url) ? undefined : path.join(outDir, url),
  )
  const readFaces = (faces: Face[]) => parseFaces(faces).filter((face) => files.has(face.url))
  const knownGroups = groups.map(({ faces, texts }) => ({ known: readFaces(faces), texts }))
  const attributed = attributeGroups(knownGroups, files)
  const included = include(extra, readFaces(extra.faces), files)
  const { usage, dropped } = dropUndrawn(
    knownGroups,
    files,
    attributed,
    (url) => !sharedName(url) && !included.has(url),
  )
  addUsage(usage, included)

  const undrawn = reportUndrawn(
    groups.map(({ faces }, i) => ({ faces: parseFaces(faces), picks: attributed.picks[i] })),
    extra,
    (url) => files.get(url) ?? others.get(url),
  )
  if (undrawn.scanned) warn(undrawn.scanned)
  if (undrawn.included) info(undrawn.included)

  const results: Subset[] = []
  for (const [url, used] of [...usage, ...[...dropped].map((url) => [url, null] as const)]) {
    const paths = sources.get(url)!
    const shared = sharedName(url)
    if (shared) {
      warn(`vite-plugin-subfont: kept ${url} whole, as another font is also named ${shared}`)
      continue
    }
    const name = path.basename(paths[0])
    const result = await writeSubset(files.get(url)!, used, paths, path.join(dir, name), fallback)
    if (result) results.push(result)
  }
  return results.sort((a, b) => a.summary.localeCompare(b.summary))
}

/** The emitted fonts whose sources have each file name. */
function urlsByName(sources: Map<string, string[]>) {
  const names = new Map<string, Set<string>>()
  for (const [url, paths] of sources) {
    for (const source of paths) {
      const name = path.basename(source)
      names.set(name, (names.get(name) ?? new Set()).add(url))
    }
  }
  return names
}

/**
 * Reads the font files of the faces `pathOf` finds concurrently, keyed by URL in the order the
 * faces name them. Files that can't be read, or aren't fonts HarfBuzz reads (like .eot), are left
 * out.
 */
async function loadFonts(faces: Face[], pathOf: (url: string) => string | undefined) {
  const { convert } = await import('fontverter')
  const hb = await import('harfbuzzjs')
  const entries = await Promise.all(
    [...new Set(faces.map((face) => face.url))].map(async (url) => {
      const file = pathOf(url)
      const buffer = file && (await fs.readFile(file).catch(() => undefined))
      if (!buffer) return []
      const sfnt = await convert(buffer, 'sfnt').catch(() => undefined)
      if (!sfnt) return []
      const face = new hb.Face(new hb.Blob(sfnt))
      const font: Font = { unicodes: new Set(face.collectUnicodes()), axes: face.getAxisInfos() }
      return [[url, { buffer, font }] as const]
    }),
  )
  return new Map<string, FontFile>(entries.flat())
}

const unbounded: Range = [-Infinity, Infinity]
/** `font-stretch` keywords, in percent. */
const stretchKeywords = {
  'ultra-condensed': 50,
  'extra-condensed': 62.5,
  condensed: 75,
  'semi-condensed': 87.5,
  normal: 100,
  'semi-expanded': 112.5,
  expanded: 125,
  'extra-expanded': 150,
  'ultra-expanded': 200,
}

function parseFaces(faces: Face[]): KnownFace[] {
  const ranges = (face: Face) =>
    face.unicodeRange
      ? [...face.unicodeRange.matchAll(/U\+([\da-f?]+)(?:-([\da-f]+))?/gi)].map(([, from, to]) => [
          parseInt(from.replaceAll('?', '0'), 16),
          parseInt((to ?? from).replaceAll('?', 'f'), 16),
        ])
      : [[0, 0x10ffff]]
  return faces.map((face) => {
    const weight = descriptorRange(face.weight, { normal: 400, bold: 700 })
    const stretch = descriptorRange(face.stretch, stretchKeywords)
    return {
      ...face,
      family: face.family.toLowerCase(),
      ranges: ranges(face),
      style: slopeRange(face.style),
      weight: weight ?? [400, 400],
      stretch: stretch ?? [100, 100],
      axisRanges: { wght: weight ?? unbounded, wdth: stretch ?? unbounded },
    }
  })
}

/** The range of a descriptor of one or two values, in any order; undefined for `auto`, the default. */
function descriptorRange(value: string, keywords: Record<string, number>): Range | undefined {
  const values = value
    .toLowerCase()
    .split(/\s+/)
    .map((part) => keywords[part] ?? parseFloat(part))
  return values.some(Number.isNaN) ? undefined : [Math.min(...values), Math.max(...values)]
}

const degrees: Record<string, number> = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 }
/** The slope from which text is italic, and that of `italic` and `oblique`: browsers match them alike. */
const italicSlope = 14

/** The slopes of a `font-style`, in degrees: 0 for `normal` and `auto`. */
function slopeRange(style: string): Range {
  const angles = [...style.matchAll(/(-?[\d.]+)(deg|grad|rad|turn)/gi)].map(
    ([, value, unit]) => Number(value) * degrees[unit.toLowerCase()],
  )
  if (angles.length) return [Math.min(...angles), Math.max(...angles)]
  return /italic|oblique/i.test(style) ? [italicSlope, italicSlope] : [0, 0]
}

/** The features `font-variant` values and `font-feature-settings` turn on. */
export function featureTags(variant: string, featureSettings: string) {
  return [
    ...variant.split(/\s+/).flatMap((value) => variantFeatures[value] ?? []),
    ...[...featureSettings.matchAll(/["'](\w{4})["'](?:\s+(\w+))?/g)]
      .filter(([, , value]) => value !== '0' && value !== 'off')
      .map(([, tag]) => tag),
  ]
}

/** The names of a computed `font-family`, in lower case: they match case-insensitively. */
const familyNames = (family: string) =>
  [...family.matchAll(/"((?:[^"\\]|\\.)*)"|[^\s,][^,]*/g)].map(([name, quoted]) =>
    (quoted?.replace(/\\(.)/g, '$1') ?? name.trim()).toLowerCase(),
  )

/** A texts key's font properties, the features they turn on and the axis values they set. */
function parseFontProps(key: string) {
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
    families: familyNames(family),
    weight: Number(weight),
    slope: slopeRange(style)[0],
    stretch: parseFloat(stretch),
  }
  const settings: Record<string, number> = Object.fromEntries(
    [...variationSettings.matchAll(/["'](\w{4})["']\s+(-?[\d.]+)/g)].map(([, tag, value]) => [
      tag,
      Number(value),
    ]),
  )
  const features = featureTags(variant, featureSettings)
  /** The value the browser sets an axis to, or null for ital, slnt and custom axes. */
  const axisValue = (tag: string, face: KnownFace, axisDefault: number) => {
    if (tag in settings) return settings[tag]
    if (tag === 'wght') return clamp(props.weight, ...face.axisRanges.wght)
    if (tag === 'wdth') return clamp(props.stretch, ...face.axisRanges.wdth)
    if (tag === 'opsz') return opticalSizing === 'auto' ? parseFloat(size) : axisDefault
    return null
  }
  /** That value as AxisValues. */
  const axisValues = (face: KnownFace, tag: string, axis: Axis) => {
    const value = axisValue(tag, face, axis.default)
    return value === null ? null : [clamp(value, axis.min, axis.max)]
  }
  return { props, features, axisValues }
}

/** Attributes the text of each group with its own faces: the usage of all, and each one's picks. */
function attributeGroups(groups: KnownGroup[], files: Map<string, FontFile>) {
  const usage: Usage = new Map()
  const picks = groups.map(({ known, texts }) => {
    const attributed = attribute(texts, known, files)
    addUsage(usage, attributed.usage)
    return attributed.picks
  })
  return { usage, picks }
}

/**
 * Attributes each character to the font file drawing it, or to each that may, with the features
 * and axis values it is drawn with.
 */
function attribute(texts: Texts, known: KnownFace[], files: Map<string, FontFile>) {
  const usage: Usage = new Map()
  const picks: Picks = new Map()
  for (const [key, chars] of texts) {
    const { props, features, axisValues } = parseFontProps(key)
    const picked = new Map<number, string>()
    picks.set(key, picked)
    const families = props.families.map((family) => matchFaces(known, family, props))
    for (const char of chars) {
      const cp = char.codePointAt(0)!
      if (cp < 0x20) continue
      const { drawing, missed } = pick(families, files, cp)
      picked.set(cp, drawing.map((face) => face.url).join(' '))
      // Downloaded for this character but without it: dropped, unless they draw another.
      for (const { url } of missed) usageOf(usage, url)
      for (const face of drawing) {
        const { font } = files.get(face.url)!
        addDrawn(
          usageOf(usage, face.url),
          { cps: glyphsFor(face, font, cp), features, font },
          (tag, axis) => axisValues(face, tag, axis),
        )
      }
    }
  }
  return { usage, picks }
}

/** The values an axis is drawn at; null keeps the axis whole, whatever else is drawn. */
type AxisValues = Iterable<number> | null

/**
 * Adds characters to the usage of their font file, with the features and axis values they are
 * drawn with.
 */
function addDrawn(
  used: FileUsage,
  { cps, features, font }: { cps: number[]; features: string[]; font: Font },
  axisValues: (tag: string, axis: Axis) => AxisValues,
) {
  for (const cp of cps) used.chars.add(cp)
  for (const feature of features) used.features.add(feature)
  if (used.chars.has(0x2044)) for (const feature of fractionFeatures) used.features.add(feature)
  for (const [tag, axis] of Object.entries(font.axes)) {
    addAxisValues(used, tag, axisValues(tag, axis))
  }
}

/** Adds to the values of an axis: in place, as attribute does it for each character. */
function addAxisValues(used: FileUsage, tag: string, values: AxisValues) {
  const current = used.axes.get(tag)
  if (current === null) return
  if (values === null) {
    used.axes.set(tag, null)
    return
  }
  const all = current ?? new Set()
  for (const value of values) all.add(value)
  used.axes.set(tag, all)
}

/**
 * Drops the files only downloaded for characters they lack: without their faces, the browser
 * falls back as before, unless they were the only faces of their style or weight, as it then
 * turns to the family's others. One of each such group is kept, with no characters. Their rules
 * are removed from every page, so this holds for each group of pages.
 * Returns the files dropped and the usage without them.
 */
function dropUndrawn(
  groups: KnownGroup[],
  files: Map<string, FontFile>,
  { usage, picks }: { usage: Usage; picks: Picks[] },
  droppable: (url: string) => boolean,
) {
  const dropped = new Set(
    [...usage].filter(([url, used]) => !used.chars.size && droppable(url)).map(([url]) => url),
  )
  // Each pass keeps at least one more file, or is the last.
  while (dropped.size) {
    const left = groups.map(({ known, texts }) => ({
      known: known.filter((face) => !dropped.has(face.url)),
      texts,
    }))
    const without = attributeGroups(left, files)
    const needed = groups.flatMap(({ known }, i) =>
      movedCharacters(picks[i], without.picks[i]).flatMap(({ props, cp }) =>
        props.families
          // The families that may have drawn it without the faces dropped.
          .filter((family) =>
            left[i].known.some((face) => face.family === family && draws(face, files, cp)),
          )
          .flatMap((family) => matchFaces(known, family, props))
          .filter((matched) => matched.every((face) => dropped.has(face.url)))
          .map(([face]) => face.url),
      ),
    )
    if (!needed.length) return { usage: without.usage, dropped }
    for (const url of needed) dropped.delete(url)
  }
  return { usage, dropped }
}

/** The characters drawn with another font file than before, and the font properties of their text. */
function movedCharacters(before: Picks, after: Picks) {
  const moved: { props: MatchedProps; cp: number }[] = []
  for (const [key, chars] of after) {
    const { props } = parseFontProps(key)
    for (const [cp, url] of chars) {
      if (before.get(key)!.get(cp) !== url) moved.push({ props, cp })
    }
  }
  return moved
}

/**
 * The usage of `include` and `text`: each face of an entry's families and weights keeps the
 * characters its unicode-range covers and its file has, with the features the CSS turns on. Its
 * `wght` axis narrows to the entry's weights, if given; the other axes are kept whole.
 */
function include({ texts, features }: Extra, faces: KnownFace[], files: Map<string, FontFile>) {
  const usage: Usage = new Map()
  for (const { chars, families, weight } of texts) {
    for (const face of entryFaces(faces, families, weight)) {
      const { font } = files.get(face.url)!
      const kept = [...chars].flatMap((cp) => (cp < 0x20 ? [] : glyphsFor(face, font, cp)))
      if (!kept.length) continue
      addDrawn(usageOf(usage, face.url), { cps: kept, features, font }, (tag, axis) =>
        tag === 'wght' && weight ? weight.map((value) => drawnWeight(value, face, axis)) : null,
      )
    }
  }
  return usage
}

/** The value of a font's `wght` axis a face draws a weight at: within its descriptor and the axis. */
const drawnWeight = (weight: number, face: KnownFace, axis: Axis) =>
  clamp(clamp(weight, ...face.axisRanges.wght), axis.min, axis.max)

/**
 * The faces of an entry's families (all of them by default) that its weights may be drawn with:
 * in each width and style, as it says neither, those the browser picks for any of its weights.
 */
function entryFaces(
  faces: KnownFace[],
  families: string[] | undefined,
  weight: readonly [number, number] | undefined,
) {
  const names = families?.map((family) => family.toLowerCase())
  const named = names ? faces.filter((face) => names.includes(face.family)) : faces
  if (!weight) return named
  const [min, max] = weight
  const weights = Array.from({ length: Math.ceil(max - min) + 1 }, (_, i) => Math.min(min + i, max))
  return groupFaces(named, ({ family, stretch, style }) => [family, stretch, style]).flatMap(
    (group) => [
      ...new Set(
        weights.flatMap((weight) => nearest(group, (face) => weightDistance(face.weight, weight))),
      ),
    ],
  )
}

/**
 * Browsers substitute spaces, and the hyphen they break words with, and skip default ignorables,
 * so the fonts needn't have them.
 */
const unrendered = /^[\s\u2010\p{Default_Ignorable_Code_Point}]$/u

/**
 * Messages listing the characters no face has, so browsers draw them with a system font: first
 * those of the text of the pages, which only have their own faces, by font-family; then those of
 * `include` and `text`. Faces whose file can't be read count as having every character their
 * unicode-range covers.
 */
function reportUndrawn(
  groups: { faces: KnownFace[]; picks: Picks }[],
  extra: Extra,
  fileOf: (url: string) => FontFile | undefined,
) {
  const isUndrawn = undrawnTest(fileOf)
  const byFamily = new Map<string, Set<number>>()
  for (const { faces, picks } of groups) {
    for (const [key, chars] of picks) {
      const family = (JSON.parse(key) as FontProps)[0]
      const { families } = parseFontProps(key).props
      const candidates = faces.filter((face) => families.includes(face.family))
      // Text set in system fonts only is meant to be.
      if (!candidates.length) continue
      const undrawn = [...chars].flatMap(([cp, url]) =>
        !url && isUndrawn(cp, chars, candidates) ? [cp] : [],
      )
      if (undrawn.length) {
        byFamily.set(family, new Set([...(byFamily.get(family) ?? []), ...undrawn]))
      }
    }
  }
  const extraFaces = parseFaces(extra.faces)
  const undrawnExtra = new Set(
    extra.texts.flatMap(({ chars, families }) => {
      const candidates = entryFaces(extraFaces, families, undefined)
      return [...chars].filter((cp) => isUndrawn(cp, chars, candidates))
    }),
  )
  return {
    scanned:
      byFamily.size &&
      'vite-plugin-subfont: no web font has these characters, so browsers draw them with a system font:\n' +
        [...byFamily].map(([family, cps]) => `  ${family}: ${listCharacters(cps)}`).join('\n'),
    included:
      undrawnExtra.size &&
      extraFaces.length &&
      `vite-plugin-subfont: no web font has these characters of \`include\` and \`text\`: ${listCharacters(undrawnExtra)}`,
  }
}

/** Returns whether a character of a text is one that no candidate may draw, whole or in parts. */
function undrawnTest(fileOf: (url: string) => FontFile | undefined) {
  const mayDraw = (face: KnownFace, cp: number) => {
    const file = fileOf(face.url)
    return file ? glyphsFor(face, file.font, cp).length > 0 : covers(face, cp)
  }
  const drawn = (cp: number, candidates: KnownFace[]) =>
    cp < 0x20 || unrendered.test(String.fromCodePoint(cp)) || candidates.some((f) => mayDraw(f, cp))
  return (cp: number, chars: { has(cp: number): boolean }, candidates: KnownFace[]) =>
    !drawn(cp, candidates) &&
    // The letters decomposed text may be drawn with are among its characters: they aren't missing
    // when it is drawn with its parts. A mark only drawn in such a letter is still reported, as
    // nothing tells whether the text has it after others too.
    !splits(cp).some(
      (parts) =>
        parts.length > 1 && parts.every((part) => chars.has(part) && drawn(part, candidates)),
    )
}

/** Characters in order, up to 100: themselves, or their code points when they don't show. */
function listCharacters(cps: Iterable<number>) {
  const sorted = [...cps].sort((a, b) => a - b)
  const shown = sorted.slice(0, 100).map((cp) => {
    const char = String.fromCodePoint(cp)
    return /^[\p{L}\p{M}\p{N}\p{P}\p{S}]$/u.test(char)
      ? char
      : `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`
  })
  return shown.join(' ') + (sorted.length > 100 ? ` … (${sorted.length - 100} more)` : '')
}

function usageOf(usage: Usage, url: string) {
  const used = usage.get(url) ?? { chars: new Set(), features: new Set(), axes: new Map() }
  return usage.set(url, used).get(url)!
}

/** Adds the characters, features and axis values of `added` to `usage`. */
function addUsage(usage: Usage, added: Usage) {
  for (const [url, { chars, features, axes }] of added) {
    const used = usageOf(usage, url)
    for (const cp of chars) used.chars.add(cp)
    for (const feature of features) used.features.add(feature)
    for (const [tag, values] of axes) addAxisValues(used, tag, values)
  }
}

const covers = (face: KnownFace, cp: number) =>
  face.ranges.some(([from, to]) => from <= cp && cp <= to)

const draws = (face: KnownFace, files: Map<string, FontFile>, cp: number) =>
  glyphsFor(face, files.get(face.url)!.font, cp).length > 0

/**
 * The characters whose glyphs a face draws one with, if it can: the character itself or, when its
 * font lacks it, its base letter and marks, composed as far as the font can, like õ and an acute
 * for ṍ. Only in the scripts whose letters HarfBuzz takes apart without exceptions.
 */
function glyphsFor(face: KnownFace, { unicodes }: Font, cp: number) {
  if (!covers(face, cp)) return []
  if (unicodes.has(cp)) return [cp]
  if (!/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(String.fromCodePoint(cp))) {
    return []
  }
  const drawable = (part: number) => covers(face, part) && unicodes.has(part)
  return splits(cp).find((parts) => parts.every(drawable)) ?? []
}

/** The ways to write a character as a base letter and marks, the most composed ones first. */
function splits(cp: number) {
  const parts = [...String.fromCodePoint(cp).normalize('NFD')]
  return parts.map((_, i) => {
    const count = parts.length - i
    const base = parts.slice(0, count).join('').normalize('NFC')
    return [...base, ...parts.slice(count)].map((part) => part.codePointAt(0)!)
  })
}

/**
 * A family's faces the browser matches to font properties (the width, then the style, then the
 * weight), in the order it tries them: the later @font-face rules first. They are grouped by
 * descriptors: the browser takes a single group, and which it prefers of those that match as well
 * can't be relied on. Whatever characters the group covers, it then turns to the next family, not
 * to the family's other faces.
 */
function matchFaces(
  known: KnownFace[],
  family: string,
  { weight, slope, stretch }: { weight: number; slope: number; stretch: number },
) {
  const faces = nearest(known.filter((face) => face.family === family).reverse(), (face) =>
    stretchDistance(face.stretch, stretch),
  )
  const styled = nearest(faces, (face) => slopeDistance(face.style, slope))
  const matched = nearest(styled, (face) => weightDistance(face.weight, weight))
  return groupFaces(matched, ({ stretch, style, weight }) => [stretch, style, weight])
}

/** The faces with equal keys together, in order. */
function groupFaces(faces: KnownFace[], keyOf: (face: KnownFace) => unknown[]) {
  const groups = new Map<string, KnownFace[]>()
  for (const face of faces) {
    const key = JSON.stringify(keyOf(face))
    groups.set(key, [...(groups.get(key) ?? []), face])
  }
  return [...groups.values()]
}

/** The faces at the smallest distance. */
function nearest(faces: KnownFace[], distance: (face: KnownFace) => number) {
  const distances = faces.map(distance)
  const min = Math.min(...distances)
  return faces.filter((_, i) => distances[i] === min)
}

/** How far a width range is from a width: up to 100% the narrower ones are nearer, else the wider. */
function stretchDistance([min, max]: Range, stretch: number) {
  // Farther than any width of the direction looked in first.
  const later = 1000
  if (min <= stretch && stretch <= max) return 0
  if (max < stretch) return stretch - max + (stretch <= 100 ? 0 : later)
  return min - stretch + (stretch <= 100 ? later : 0)
}

/**
 * How far a slope range is from a slope: italic text looks for the steeper ones first, and other
 * text for the flatter ones, but those that lean back last.
 */
function slopeDistance([min, max]: Range, slope: number) {
  // Farther than any slope of the directions looked in before.
  const later = 1000
  if (min <= slope && slope <= max) return 0
  if (slope >= italicSlope) return min > slope ? min - slope : slope - max + later
  if (max < 0) return 2 * later - max
  return max < slope ? slope - max : min - slope + later
}

/**
 * How far a weight range is from a weight, for CSS font matching: 400 to 500 look for the weights
 * up to 500, then the lighter ones, then the bolder; lighter weights look for the lighter ones
 * first, and bolder weights for the bolder.
 */
function weightDistance([min, max]: Range, weight: number) {
  // Farther than any weight of the directions looked in before.
  const later = 1000
  if (min <= weight && weight <= max) return 0
  if (max < weight) return weight - max + (weight < 400 ? 0 : later)
  if (weight > 500 || (weight >= 400 && min <= 500)) return min - weight
  return min - weight + 2 * later
}

/**
 * The faces a character may be drawn with, and the ones the browser downloads before them because
 * their unicode-range covers the character but their file lacks it. The browser may take any
 * group of a family's faces, so the next families draw it too unless every group does.
 */
function pick(families: KnownFace[][][], files: Map<string, FontFile>, cp: number) {
  const drawing: KnownFace[] = []
  const missed: KnownFace[] = []
  for (const groups of families) {
    const picked = groups.map((group) => pickFrom(group, files, cp))
    drawing.push(...picked.flatMap(({ face }) => face ?? []))
    missed.push(...picked.flatMap((group) => group.missed))
    if (groups.length && picked.every(({ face }) => face)) break
  }
  return { drawing, missed }
}

/** The face of a group a character is drawn with, if any, and the ones downloaded before it. */
function pickFrom(
  group: KnownFace[],
  files: Map<string, FontFile>,
  cp: number,
): { face?: KnownFace; missed: KnownFace[] } {
  const missed: KnownFace[] = []
  for (const face of group) {
    if (draws(face, files, cp)) return { face, missed }
    if (covers(face, cp)) missed.push(face)
  }
  return { missed }
}

/** The axes to narrow: to the values drawn, unless they span the whole axis or it is kept. */
function narrowedAxes(axes: FileUsage['axes'], font: Font) {
  const variationAxes: Record<string, number | { min: number; max: number }> = {}
  for (const [tag, values] of axes) {
    if (!values) continue
    const axis = font.axes[tag]
    const min = Math.min(...values)
    const max = Math.max(...values)
    if (min <= axis.min && max >= axis.max) continue
    variationAxes[tag] = min === max ? min : { min, max }
  }
  return variationAxes
}

/**
 * Writes the subset to `file`, unless it is no smaller than the original. `used` is null for a
 * dropped file, whose subset keeps no character.
 */
async function writeSubset(
  { buffer, font }: FontFile,
  used: FileUsage | null,
  sources: string[],
  file: string,
  fallback: boolean,
): Promise<Subset | undefined> {
  const subsetFont = (await import('subset-font')).default
  const variationAxes = used ? narrowedAxes(used.axes, font) : {}
  // Chrome rejects a font without characters, should a dropped file's subset stay in a rule
  // (one that lists it after another url()).
  const first = font.unicodes.size ? Math.min(...font.unicodes) : 0x20
  const chars = used ? used.chars : [first]
  const output = await subsetFont(buffer, String.fromCodePoint(...chars), {
    variationAxes,
    keepFeatures: [...defaultFeatures, ...(used?.features ?? [])],
    // Chrome also rejects an empty glyf table, as when the characters are spaces.
    notdefOutline: true,
  })
  if (used && output.length >= buffer.length) return
  await fs.writeFile(file, output, { flag: 'wx' })
  const name = path.basename(file)
  const ranges = toRanges(font.unicodes)
  if (!used) {
    return {
      sources,
      subset: file,
      drop: true,
      ranges,
      summary: fallback
        ? `  ${name}  ${kb(buffer.length)} → fallback only  (0 chars)`
        : `  ${name}  ${kb(buffer.length)} → @font-face removed  (0 chars)`,
    }
  }
  const axes = Object.entries(variationAxes).map(([tag, v]) =>
    typeof v === 'number' ? `${tag} ${v}` : `${tag} ${v.min}–${v.max}`,
  )
  const kept = [`${used.chars.size} chars`, ...axes].join(', ')
  return {
    sources,
    subset: file,
    drop: false,
    ranges,
    summary: `  ${name}  ${kb(buffer.length)} → ${kb(output.length)}  (${kept})`,
  }
}

/** Code points as sorted, merged [first, last] ranges. */
function toRanges(cps: Iterable<number>) {
  const ranges: [number, number][] = []
  for (const cp of [...cps].sort((a, b) => a - b)) {
    const last = ranges.at(-1)
    if (last && cp === last[1] + 1) last[1] = cp
    else ranges.push([cp, cp])
  }
  return ranges
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)
const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KiB`
