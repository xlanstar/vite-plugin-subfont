import fs from 'node:fs/promises'
import { glob } from 'tinyglobby'

// The characters of the files `include` matches and of `text`: text the pages only show at
// runtime, kept in the fonts that have them, of every family or of the ones an entry names.

/** Text drawn in given families or at given weights, rather than in any. */
export interface IncludeEntry {
  /** Globs, relative to Vite's `root`, of files whose characters are kept. */
  files?: string | string[]
  /** Characters kept. */
  text?: string
  /** The @font-face `font-family` names that keep them. Every family by default. */
  family?: string | string[]
  /**
   * The weights they are drawn at: the faces of these weights keep them, as do the nearest ones,
   * and variable fonts' `wght` axis narrows to them. Every weight by default.
   */
  weight?: number | [min: number, max: number]
}

/** An entry's characters, and where they are kept. */
export interface IncludedText {
  chars: Set<number>
  /** Undefined for every family. */
  families?: string[]
  weight?: readonly [number, number]
}

const decoder = new TextDecoder('utf-8', { fatal: true })

/**
 * The entries of the `include` and `text` options: the globs and `text` given on their own make
 * one entry, kept in every family at every weight.
 */
export function includeEntries(
  include: string | IncludeEntry | (string | IncludeEntry)[] | undefined,
  text: string | undefined,
): IncludeEntry[] {
  const list = [include ?? []].flat()
  const files = list.filter((entry) => typeof entry === 'string')
  const entries = list.filter((entry) => typeof entry !== 'string')
  for (const entry of entries) {
    const weights = [entry.weight ?? []].flat()
    if (weights.some((weight) => !(weight >= 1 && weight <= 1000))) {
      throw new Error(
        `vite-plugin-subfont: \`include\` weights are from 1 to 1000, not ${weights.join(', ')}`,
      )
    }
    if (!entry.files?.length && !entry.text) {
      throw new Error('vite-plugin-subfont: each `include` entry needs `files` or `text`')
    }
  }
  return files.length || text ? [{ files, text }, ...entries] : entries
}

/**
 * Reads the files each entry's globs match, relative to `root`. Each glob (but `!` ones, which
 * exclude files from their entry) must match a file, so a moved package fails the build instead
 * of shrinking the subsets. Characters written as `\uXXXX`, `\u{…}` or `\xXX` escapes, as in
 * minified JavaScript, count too.
 */
export async function readIncludes(
  root: string,
  entries: IncludeEntry[],
  warn: (message: string) => void,
) {
  const unmatched: string[] = []
  const matches: Set<string>[] = []
  for (const entry of entries) {
    const matched = await matchFiles(root, entry)
    matches.push(matched.files)
    unmatched.push(...matched.unmatched)
  }
  if (unmatched.length) {
    const patterns = unmatched.map((pattern) => `"${pattern}"`).join(', ')
    throw new Error(
      `vite-plugin-subfont: no file matches ${patterns} of \`include\` (from ${root})`,
    )
  }
  const texts: IncludedText[] = []
  const read = new Set<string>()
  const all = new Set<number>()
  for (const [i, entry] of entries.entries()) {
    const files = matches[i]
    const chars = new Set<number>()
    for (const file of [...files].sort()) {
      let content: string
      try {
        content = decoder.decode(await fs.readFile(file))
      } catch {
        warn(`vite-plugin-subfont: skipped ${file} of \`include\`, as it is not UTF-8 text`)
        continue
      }
      read.add(file)
      addChars(chars, content)
    }
    addChars(chars, entry.text ?? '')
    for (const cp of chars) all.add(cp)
    const weights = [entry.weight ?? []].flat()
    texts.push({
      chars,
      families: entry.family === undefined ? undefined : [entry.family].flat(),
      weight: weights.length ? [Math.min(...weights), Math.max(...weights)] : undefined,
    })
  }
  return { texts, files: read.size, chars: all.size }
}

/** The files an entry's globs match, and the globs that match none. */
async function matchFiles(root: string, entry: IncludeEntry) {
  const patterns = [entry.files ?? []].flat()
  const negated = patterns.filter((pattern) => pattern.startsWith('!'))
  const files = new Set<string>()
  const unmatched: string[] = []
  for (const pattern of patterns.filter((pattern) => !pattern.startsWith('!'))) {
    const matched = await glob([pattern, ...negated], { cwd: root, absolute: true, dot: true })
    if (!matched.length) unmatched.push(pattern)
    for (const file of matched) files.add(file)
  }
  return { files, unmatched }
}

function addChars(chars: Set<number>, content: string) {
  // Surrogate pairs written as two escapes decode to one character.
  const unescaped = content.replace(
    /\\(?:u([\da-f]{4})|u\{([\da-f]{1,6})\}|x([\da-f]{2}))/gi,
    (escape, hex, braced, byte) => {
      const cp = parseInt(hex ?? braced ?? byte, 16)
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : escape
    },
  )
  for (const char of content + unescaped + composed(unescaped)) {
    const cp = char.codePointAt(0)!
    if (cp < 0xd800 || cp > 0xdfff) chars.add(cp)
  }
}

/**
 * The letters browsers may draw decomposed text with: a font's composed letter, if it has it,
 * rather than its base and marks, or its jamo. Marks join one at a time, each into a letter the
 * font must have too, like ọ for ộ. Not for the other characters NFC changes, like the ohm sign:
 * browsers draw them as they are.
 */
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
