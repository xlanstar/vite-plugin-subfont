import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { convert } from 'fontverter'
import * as hb from 'harfbuzzjs'
import { describe, expect, test } from 'vitest'
import { subset } from '../dist/subset.js'

const require = createRequire(import.meta.url)
const sfnt = async (buffer: Buffer) => new hb.Face(new hb.Blob(await convert(buffer, 'sfnt')))
const sorted = (cps: Iterable<number>) => [...cps].map((cp) => String.fromCodePoint(cp)).sort()

describe('include, with the scan', () => {
  // A face whose file lacks the text drawn under its unicode-range is dropped, unless it has
  // characters of `include` or `text`.
  test.for([
    // The subset of a dropped face keeps its first character, see writeSubset.
    { text: '', drop: true, chars: ['\0'] },
    { text: 'Ā', drop: false, chars: ['Ā'] },
  ])(
    'drops a face that draws no character unless `text` has some of its own ($text)',
    async ({ text, drop, chars }) => {
      const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'subfont-'))
      try {
        const file = (name: string) =>
          require.resolve(`@fontsource-variable/inter/files/inter-${name}-wght-normal.woff2`)
        const faces = [
          { family: 'F', style: 'normal', weight: '100 900', unicodeRange: '', url: 'fill.woff2' },
          {
            family: 'F',
            style: 'normal',
            weight: '100 900',
            // Latin-ext has neither letter drawn.
            unicodeRange: 'U+41-7A, U+100-17F',
            url: 'ext.woff2',
          },
        ]
        const key = JSON.stringify([
          'F',
          '400',
          'normal',
          '16px',
          '100%',
          'auto',
          'normal',
          'normal',
          'normal',
        ])
        const results = await subset({
          faces,
          texts: new Map([[key, new Set('Hi')]]),
          extra: { chars: new Set([...text].map((c) => c.codePointAt(0)!)), faces, features: [] },
          sources: new Map([
            ['fill.woff2', [file('latin')]],
            ['ext.woff2', [file('latin-ext')]],
          ]),
          dir,
          warn: () => {},
        })
        const ext = results.find((result) => result.sources[0] === file('latin-ext'))!
        expect(ext.drop).toBe(drop)
        const face = await sfnt(await fs.readFile(ext.subset))
        expect(sorted(face.collectUnicodes())).toEqual(chars)
        expect(face.getAxisInfos().wght).toMatchObject({ min: 100, max: 900 })
      } finally {
        await fs.rm(dir, { recursive: true, force: true })
      }
    },
  )
})
