import fs from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Face } from './scan.js'
import { featureTags } from './subset.js'

// Reads the @font-face rules of every stylesheet in the build, in Node: the faces `include` and
// `text` keep characters in, without Chromium. Parsed with Lightning CSS, which Vite depends on.

type LightningCSS = typeof import('lightningcss')
type FontFaceProperty = import('lightningcss').FontFaceProperty
type FontFaceStyle = Extract<FontFaceProperty, { type: 'font-style' }>['value']
type FontWeight = import('lightningcss').FontWeight

/** Secure, as some APIs are missing from the pages of other origins, like `crypto.randomUUID`. */
const origin = 'https://vite-plugin-subfont.test'

/** The URL the build is served from: a relative base ('' or './') resolves against each page, so /. */
export const baseURL = (base: string) =>
  new URL(/^(\/|[a-z][a-z\d+.-]*:)/i.test(base) ? base : '/', origin)

/** Decodes a URL's path, as it is when a % of it starts no escape. */
export function decodePath(pathname: string) {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return pathname
  }
}

/** A font URL made relative to the base when it belongs to the build, like the scan's. */
export function relativeURL(url: URL, base: URL) {
  const href = url.origin + url.pathname
  return href.startsWith(base.href) ? decodePath(href.slice(base.href.length)) : href
}

/**
 * The @font-face rules of every .css file in outDir, and the OpenType features its rules turn on
 * (through `font-variant*` and `font-feature-settings`), for the text no scan attributes.
 */
export async function parseCSS(root: string, outDir: string, base: string) {
  const { transform } = loadLightningCSS(root)
  const baseUrl = baseURL(base)
  const files = (await fs.readdir(outDir, { recursive: true }))
    .map((file) => file.split(path.sep).join('/'))
    .filter((file) => file.endsWith('.css'))
    .sort()
  const faces = new Map<string, Face>()
  const features = new Set<string>()
  for (const file of files) {
    const code = await fs.readFile(path.join(outDir, file))
    const sheet = new URL(file, baseUrl)
    transform({
      filename: file,
      code,
      errorRecovery: true,
      visitor: {
        Rule: {
          'font-face'(rule) {
            const face = toFace(rule.value.properties, sheet, baseUrl)
            if (face) faces.set(JSON.stringify(face), face)
          },
        },
      },
    })
    for (const feature of cssFeatures(code.toString())) features.add(feature)
  }
  return { faces: [...faces.values()], features: [...features] }
}

/** Lightning CSS from this package's Vite, else the project's. */
function loadLightningCSS(root: string): LightningCSS {
  const errors: unknown[] = []
  for (const from of [import.meta.url, path.join(root, 'package.json')]) {
    try {
      const require = createRequire(from)
      return createRequire(require.resolve('vite'))('lightningcss')
    } catch (error) {
      errors.push(error)
    }
  }
  throw new Error(
    'vite-plugin-subfont reads the built CSS with Lightning CSS, which Vite 8 depends on: with Vite 7, install the `lightningcss` package.',
    { cause: errors[0] },
  )
}

function toFace(properties: FontFaceProperty[], sheet: URL, base: URL): Face | undefined {
  const face: Face = {
    family: '',
    style: 'normal',
    weight: 'auto',
    stretch: 'auto',
    unicodeRange: '',
    url: '',
  }
  // The last declaration of a descriptor wins.
  for (const property of properties) {
    switch (property.type) {
      case 'font-family':
        if (typeof property.value === 'string') face.family = property.value
        break
      case 'font-style':
        face.style = styleText(property.value)
        break
      case 'font-weight': {
        const [min, max] = property.value.map(weightNumber)
        face.weight = min === max ? `${min}` : `${min} ${max}`
        break
      }
      case 'font-stretch':
        face.stretch = property.value
          .map((stretch) =>
            stretch.type === 'percentage' ? `${stretch.value * 100}%` : stretch.value,
          )
          .join(' ')
        break
      case 'unicode-range':
        face.unicodeRange = property.value
          .map(({ start, end }) =>
            start === end ? `U+${hex(start)}` : `U+${hex(start)}-${hex(end)}`,
          )
          .join(', ')
        break
      case 'source': {
        const source = property.value.find((source) => source.type === 'url')
        face.url = source ? source.value.url.url : ''
        break
      }
    }
  }
  if (!face.family || !face.url) return
  face.url = /^data:/i.test(face.url) ? 'data:' : relativeURL(new URL(face.url, sheet), base)
  return face
}

/** A `font-style` value as CSS, with the angles of `oblique`. */
function styleText(style: FontFaceStyle) {
  if (style.type !== 'oblique') return style.type
  return ['oblique', ...style.value.map(({ type, value }) => `${value}${type}`)].join(' ')
}

/** A `font-weight` value as a number; relative ones, invalid in @font-face, count as normal. */
function weightNumber(weight: FontWeight) {
  if (weight.type !== 'absolute') return 400
  if (weight.value.type === 'weight') return weight.value.value
  return weight.value.type === 'bold' ? 700 : 400
}

const hex = (n: number) => n.toString(16).toUpperCase()

/**
 * The features a stylesheet's `font-variant*`, `font-feature-settings` and `font` values turn on,
 * and those any custom property would, as these may be set through `var()`.
 */
function cssFeatures(css: string) {
  const values = (property: string) =>
    [...css.matchAll(new RegExp(`(?:^|[{;\\s])${property}\\s*:\\s*([^;{}]+)`, 'gi'))].map(
      ([, value]) => value.replace(/!\s*important/gi, ' '),
    )
  const custom = values('--[^\\s:;{}]+')
  return featureTags(
    [...values('font-variant(?:-[a-z]+)*'), ...values('font'), ...custom]
      .join(' ')
      // The fallbacks of var() are values too.
      .replace(/[(),]/g, ' ')
      .toLowerCase(),
    [...values('font-feature-settings'), ...custom].join(', '),
  )
}
