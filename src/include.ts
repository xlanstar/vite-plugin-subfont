import fs from 'node:fs/promises'
import { glob } from 'tinyglobby'

// The characters of the files `include` matches and of `text`: text the pages only show at
// runtime, kept in every font that has them.

const decoder = new TextDecoder('utf-8', { fatal: true })

/**
 * Reads the files the patterns match, relative to `root`. Each pattern (but `!` ones) must match
 * a file, so a moved package fails the build instead of shrinking the subsets. Characters written
 * as `\uXXXX` or `\u{…}` escapes, as in minified JavaScript, count too.
 */
export async function readIncludes(
  root: string,
  patterns: string[],
  text: string,
  warn: (message: string) => void,
) {
  const negated = patterns.filter((pattern) => pattern.startsWith('!'))
  const unmatched: string[] = []
  const files = new Set<string>()
  for (const pattern of patterns.filter((pattern) => !pattern.startsWith('!'))) {
    const matched = await glob([pattern, ...negated], { cwd: root, absolute: true, dot: true })
    if (!matched.length) unmatched.push(pattern)
    for (const file of matched) files.add(file)
  }
  if (unmatched.length) {
    throw new Error(
      `vite-plugin-subfont: no file matches ${unmatched.map((pattern) => `"${pattern}"`).join(', ')} of \`include\` (from ${root})`,
    )
  }
  const chars = new Set<number>()
  const add = (content: string) => {
    // Surrogate pairs written as two escapes decode to one character.
    const unescaped = content.replace(
      /\\u(?:([\da-f]{4})|\{([\da-f]{1,6})\})/gi,
      (escape, hex, braced) => {
        const cp = parseInt(hex ?? braced, 16)
        return cp <= 0x10ffff ? String.fromCodePoint(cp) : escape
      },
    )
    for (const char of content + unescaped) {
      const cp = char.codePointAt(0)!
      if (cp < 0xd800 || cp > 0xdfff) chars.add(cp)
    }
  }
  for (const file of [...files].sort()) {
    let content: string
    try {
      content = decoder.decode(await fs.readFile(file))
    } catch {
      warn(`vite-plugin-subfont: skipped ${file} of \`include\`, as it is not UTF-8 text`)
      continue
    }
    add(content)
  }
  add(text)
  return { chars, files: files.size }
}
