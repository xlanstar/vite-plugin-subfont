// Packages without usable typings: fontverter's declare a namespace without exporting it, and
// @types/subset-font lacks keepFeatures and notdefOutline.

declare module 'fontverter' {
  export function convert(
    buffer: Uint8Array,
    to: 'truetype' | 'sfnt' | 'woff' | 'woff2',
  ): Promise<Buffer>
}

declare module 'subset-font' {
  export default function subsetFont(
    buffer: Buffer,
    text: string,
    options?: {
      variationAxes?: Record<string, number | { min: number; max: number }>
      keepFeatures?: string[]
      notdefOutline?: boolean
    },
  ): Promise<Buffer>
}
