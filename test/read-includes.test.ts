import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { type IncludeEntry, includeEntries, readIncludes } from '../dist/include.js'
import { folder, sortedChars } from './helpers.js'

/** Reads entries from files, and returns the characters of each with the warnings. */
async function read(files: Record<string, string | Buffer>, entries: IncludeEntry[]) {
  const root = await folder(files)
  const warnings: string[] = []
  const result = await readIncludes(root, entries, (message) => warnings.push(message))
  const chars = result.texts.map((text) => sortedChars(String.fromCodePoint(...text.chars)))
  return { ...result, root, warnings, charsOf: chars }
}

describe('includeEntries', () => {
  test('makes one entry of the globs and text given on their own, before the others', () => {
    const entry = { text: 'b', family: 'F' }
    expect(includeEntries(['a/**', entry, 'b/**'], 'c')).toEqual([
      { files: ['a/**', 'b/**'], text: 'c' },
      entry,
    ])
    expect(includeEntries('a/**', undefined)).toEqual([{ files: ['a/**'], text: undefined }])
    expect(includeEntries(undefined, 'c')).toEqual([{ files: [], text: 'c' }])
    expect(includeEntries(entry, undefined)).toEqual([entry])
  })

  test('is empty without options', () => {
    expect(includeEntries(undefined, undefined)).toEqual([])
    expect(includeEntries([], '')).toEqual([])
  })

  test.for([0, 1001, NaN, [400, 1200] as [number, number]])('rejects the weight %s', (weight) => {
    expect(() => includeEntries({ text: 'a', weight }, undefined)).toThrow(
      'weights are from 1 to 1000',
    )
  })

  test('rejects the entries without files or text', () => {
    for (const entry of [{}, { files: [] }, { files: '', text: '' }]) {
      expect(() => includeEntries(entry, undefined)).toThrow('needs `files` or `text`')
    }
  })
})

describe('readIncludes', () => {
  test("reads the characters of each entry's files and text", async () => {
    const result = await read({ 'a.js': 'ab', 'src/b.js': 'bc', '.dot/c.js': 'd' }, [
      { files: ['*.js', '**/*.js'], text: 'x' },
      { files: 'src/*', family: 'F', weight: [700, 400] },
      { text: 'yz', family: ['F', 'G'], weight: 500 },
    ])
    expect(result.charsOf).toEqual(['abcdx', 'bc', 'yz'])
    expect(result.texts.map(({ families, weight }) => ({ families, weight }))).toEqual([
      { families: undefined, weight: undefined },
      { families: ['F'], weight: [400, 700] },
      { families: ['F', 'G'], weight: [500, 500] },
    ])
    // Each file and character counts once.
    expect(result).toMatchObject({ files: 3, chars: 7, warnings: [] })
  })

  test('excludes the files of ! globs from their entry only', async () => {
    const files = { 'src/a.js': 'a', 'src/a.test.js': 'b' }
    const { charsOf } = await read(files, [
      { files: ['!**/*.test.js', 'src/**'] },
      { files: 'src/**' },
    ])
    expect(charsOf).toEqual(['a', 'ab'])
  })

  test('fails listing every glob that matches no file', async () => {
    await expect(
      read({ 'a.js': 'a' }, [{ files: ['*.js', 'b/**'] }, { files: 'c/**' }]),
    ).rejects.toThrow('no file matches "b/**", "c/**" of `include`')
  })

  test('counts the characters written as escapes', async () => {
    const { charsOf } = await read(
      { 'a.js': String.raw`\u4e2d\u{1F600}\ud83d\ude80\u{110000}\u12 caf\xe9` },
      [{ files: '*.js' }],
    )
    for (const char of ['中', '😀', '🚀', 'é']) expect(charsOf[0]).toContain(char)
    // Lone surrogates are no characters.
    expect(charsOf[0]).not.toMatch(/\p{Surrogate}/u)
  })

  test('adds the composed letters decomposed text may be drawn with', async () => {
    const { charsOf } = await read({ 'a.js': String.raw`e\u0301` }, [
      { files: '*.js' },
      { text: 'o\u0302\u0323' },
      { text: '\u1112\u1161\u11ab' },
      { text: 'q\u0303\u2126\uf900' },
    ])
    expect(charsOf[0]).toContain('é')
    expect(charsOf.slice(1)).toEqual(
      ['o\u0302\u0323ọộ', '\u1112\u1161\u11ab한', 'q\u0303\u2126\uf900'].map(sortedChars),
    )
  })

  test('skips the files that are not UTF-8, with a warning', async () => {
    const { root, charsOf, warnings, files } = await read(
      { 'a.bin': Buffer.from([0xff, 0xfe, 0x41]), 'b.txt': '\ufeffb' },
      [{ files: '*' }],
    )
    // A byte order mark isn't text.
    expect(charsOf).toEqual(['b'])
    expect(files).toBe(1)
    expect(warnings).toEqual([
      `vite-plugin-subfont: skipped ${path.join(root, 'a.bin')} of \`include\`, as it is not UTF-8 text`,
    ])
  })
})
