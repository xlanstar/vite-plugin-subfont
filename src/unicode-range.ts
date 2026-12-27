// Ranges of code points, and `unicode-range`, their syntax in CSS.

export type CodePointRange = [first: number, last: number]

export const everyCodePoint: CodePointRange = [0, 0x10ffff]

/** The ranges of a `unicode-range`, as written: a `?` stands for any digit. */
export const parseRanges = (unicodeRange: string): CodePointRange[] =>
  [...unicodeRange.matchAll(/U\+([\da-f?]+)(?:-([\da-f]+))?/gi)].map(([, from, to]) => [
    parseInt(from.replaceAll('?', '0'), 16),
    parseInt((to ?? from).replaceAll('?', 'f'), 16),
  ])

export const formatRanges = (ranges: CodePointRange[], separator: string) =>
  ranges
    .map(([from, to]) => (from === to ? `U+${hex(from)}` : `U+${hex(from)}-${hex(to)}`))
    .join(separator)

/** Sorted, merged ranges. */
export function mergeRanges(ranges: CodePointRange[]) {
  const merged: CodePointRange[] = []
  for (const [from, to] of ranges.toSorted((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to)
    else merged.push([from, to])
  }
  return merged
}

const hex = (n: number) => n.toString(16).toUpperCase()
