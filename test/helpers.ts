import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { convert } from 'fontverter'
import * as hb from 'harfbuzzjs'
import { onTestFinished } from 'vitest'
import type { FontProps } from '../dist/scan.js'

// Shared by the tests that call the plugin's modules directly.

const require = createRequire(import.meta.url)

/** The path of a font of devDependencies, like `inter-latin-wght-normal`. */
export const fontFile = (name: string) =>
  require.resolve(
    `@fontsource-variable/${name.startsWith('inter') ? 'inter' : 'source-serif-4'}/files/${name}.woff2`,
  )

type Files = Record<string, string | Buffer>

/**
 * Writes files to a new folder, removed when the test finishes, and returns its path. Not for
 * concurrent tests, as vitest may take another one as the current test: they use withFolder.
 */
export async function folder(files: Files = {}) {
  const dir = await temporaryFolder()
  onTestFinished(() => fs.rm(dir, { recursive: true, force: true }))
  await writeFiles(dir, files)
  return dir
}

/** Calls `use` with a new folder of files, removed once it is done. */
export async function withFolder<T>(files: Files, use: (dir: string) => Promise<T>) {
  const dir = await temporaryFolder()
  try {
    await writeFiles(dir, files)
    return await use(dir)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
}

/** Resolved, as macOS's temporary folder is a link. */
const temporaryFolder = async () =>
  fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'subfont-')))

async function writeFiles(dir: string, files: Files) {
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(dir, name)), { recursive: true })
    await fs.writeFile(path.join(dir, name), content)
  }
}

export const openFont = async (buffer: Buffer) =>
  new hb.Face(new hb.Blob(await convert(buffer, 'sfnt')))

/** A font's characters, sorted. */
export const charsOf = (face: hb.Face) =>
  sortedChars(String.fromCodePoint(...face.collectUnicodes()))

/** The distinct characters of a text, sorted. */
export const sortedChars = (text: string) => [...new Set(text)].sort().join('')

/** A font's axes, as [min, max]. */
export const axesOf = (face: hb.Face) =>
  Object.fromEntries(
    Object.entries(face.getAxisInfos()).map(([tag, { min, max }]) => [tag, [min, max]]),
  )

/** The key the scan gives text drawn with these computed font properties. */
export function fontProps({
  family = 'F',
  weight = '400',
  style = 'normal',
  size = '16px',
  stretch = '100%',
  opticalSizing = 'auto',
  variationSettings = 'normal',
  variant = 'normal',
  featureSettings = 'normal',
} = {}) {
  const props: FontProps = [
    ...[family, weight, style, size, stretch],
    ...[opticalSizing, variationSettings, variant, featureSettings],
  ] as unknown as FontProps
  return JSON.stringify(props)
}
