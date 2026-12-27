# vite-plugin-subfont

A Vite plugin that shrinks every font your build emits to what your pages actually render: the
characters, the weight/width/optical-size ranges and the OpenType features. It loads the built
HTML pages in Chromium, records the text drawn with each font, subsets the fonts with HarfBuzz and
builds again with the subsets in place of the originals.

```
vite-plugin-subfont:
  inter-latin-wght-normal.woff2  47.1 KiB → 10.1 KiB  (64 chars, wght 400–700)
  source-serif-4-latin-opsz-normal.woff2  119.5 KiB → 25.1 KiB  (57 chars, wght 400–500, opsz 16–60)
  noto-sans-tc-105-wght-normal.woff2  60.9 KiB → @font-face removed  (0 chars)
```

It suits sites whose build writes static HTML pages to the client `outDir`: multi-page Vite apps
and frameworks that prerender during `vite build`, such as TanStack Start. For text that only
appears at runtime, as in single-page apps, list the files it comes from with
[`include`](#text-shown-at-runtime); when they cover all the text, `scan: false` skips Chromium.

## Install

```sh
npm i -D vite-plugin-subfont playwright
npx playwright install chromium
```

Playwright is only needed to scan the pages: with `scan: false`, install `vite-plugin-subfont`
alone.

Requires Vite 7 or later (it runs in the `buildApp` plugin hook, added in Vite 7) and Node.js
`^20.19.0 || >=22.12.0`. Bun works too.

In Docker or CI, install Chromium with its system libraries; the headless shell is enough:

```sh
npx playwright install --with-deps --only-shell chromium
```

## Usage

```ts
// vite.config.ts
import { defineConfig } from 'vite'
import subfont from 'vite-plugin-subfont'

export default defineConfig({
  plugins: [subfont({ click: '[role="tab"], [aria-expanded]' })],
})
```

It only runs on `vite build`, and needs a config file: the second build runs in a new process,
which loads the plugins from it.

### Options

- `click?: string` — a CSS selector. At every width, the matching elements are clicked one at a
  time and the text after each click is recorded too, so the text that tabs, menus and
  disclosures reveal keeps its glyphs. Without it, only the text visible on load is kept.
- `include?: string | IncludeEntry | (string | IncludeEntry)[]` — globs, relative to Vite's
  `root`, of files whose characters every font keeps (those it has, within its `unicode-range`),
  at every weight and axis value; or entries that name the families and weights their files and
  text are drawn in. See [Text shown at runtime](#text-shown-at-runtime).
- `text?: string` — characters kept like those of `include`.
- `scan?: boolean` — `false` skips Chromium: the fonts keep the characters of `include` and `text`
  only. Defaults to `true`.
- `fallback?: boolean` — keeps each subset font's original too, which browsers download only for
  characters the subset lacks. See [Fallback to the originals](#fallback-to-the-originals).

### Text shown at runtime

The scan only sees the text the pages draw in Chromium. Text that a single-page app renders after
fetching data, translations, or the locales of a date library are only in your sources and
dependencies: `include` keeps their characters.

```ts
subfont({
  include: [
    'src/**/*.{ts,tsx}',
    'node_modules/date-fns/locale/zh-TW/**',
    'node_modules/cronstrue/locales/zh_TW.js',
  ],
  // Characters no file has, such as those Intl formatting outputs.
  text: '週',
  // The files above have all the text: don't load the pages in Chromium.
  scan: false,
})
```

- Each file is read as UTF-8 text; files that aren't are skipped with a warning. Characters
  written as `\uXXXX`, `\u{…}` or `\xXX` escapes, as in minified JavaScript, count too.
- Every `@font-face` rule keeps the characters its file has within its `unicode-range`, so a
  Latin font doesn't take Chinese characters. A rule whose file has none of them is left alone,
  unless the scan finds text drawn with it.
- The characters carry no weight, style or size (unless an entry gives weights, see below), so
  variable fonts keep every axis whole, and the fonts keep the OpenType features any
  `font-variant*` or `font-feature-settings` in the built CSS turns on. A font only downloaded
  for characters it lacks isn't removed when it has some of these.
- Each glob (except `!` negations) must match at least one file, or the build fails: a package
  that moved its files would otherwise shrink the subsets silently.

Text drawn in some families or at some weights only can say so with an entry, so the other
families don't keep its characters and variable fonts narrow their `wght` axis:

```ts
subfont({
  include: [
    // UI strings, set in Noto Sans TC at 400 to 700.
    {
      files: ['src/**/*.{ts,tsx}', 'node_modules/date-fns/locale/zh-TW/**'],
      family: 'Noto Sans TC',
      weight: [400, 700],
    },
    // Headings, set in a display font at 800.
    { text: '設定帳號通知', family: 'Display', weight: 800 },
    // Code, set in a monospace font at any weight.
    { files: 'src/snippets/**', family: ['JetBrains Mono', 'Fira Code'] },
  ],
  scan: false,
})
```

- `files?: string | string[]` and `text?: string` — the characters, as for `include` and `text`.
  `!` globs exclude files from their entry. An entry needs either.
- `family?: string | string[]` — the `font-family` names of the `@font-face` rules that keep
  them, matched case-insensitively. Every family by default. A name no rule has fails the build.
- `weight?: number | [min, max]` — the weights they are drawn at. In each style and width of a
  family, the faces whose `font-weight` meets them keep the characters, as do the nearest ones,
  which browsers draw the weights no face has with. Variable fonts' `wght` axis narrows to them,
  or to the values drawn on the pages too. Every weight by default.

Other axes (`wdth`, `opsz`, `ital`, `slnt` and custom ones) are always kept whole for these
characters, as are both styles: entries don't say which they are drawn at.

With `scan: false`, the plugin reads the `@font-face` rules of every `.css` file in the client
`outDir` with Lightning CSS (a dependency of Vite 8; with Vite 7, install `lightningcss`). With the
scan, the characters of `include` and `text` are added to those the pages draw.

### Fallback to the originals

Text users type, like chat messages, always needs characters no subset has, and mixing the
subset's glyphs with a system font's in one line looks off. `fallback: true` emits each subset
font's original as well, in an `@font-face` rule placed before the subset's (browsers try a
family's later rules first) whose `unicode-range` is the original's characters within the rule's
own. So browsers download the original only for a character the subset lacks and the original
has; characters the original lacks too, like emoji, don't trigger it. A font whose rules would be
removed (see [How it works](#how-it-works)) keeps only the original's rule.

### Fonts in `public/`

Fonts in `public/` are copied as they are, so the plugin can't subset them, and a rule without a
`unicode-range` makes browsers download the whole file for any character the fonts before it lack.
To have Vite build them, refer to them with relative `url()`s in a stylesheet and `@import` it
from your sources:

```css
/* public/fonts/fonts.css */
@font-face {
  font-family: 'Noto Sans TC';
  src: url('./noto-sans-tc.woff2') format('woff2');
}
```

```css
/* src/style.css */
@import '../public/fonts/fonts.css';
```

Vite then emits the font with a hashed name and the plugin subsets it, while
`/fonts/fonts.css` still works for anything that loads it from `public/`, as its relative
`url()`s resolve next to it.

### Diagnostics

- **Characters no web font has**, which browsers draw with a system font: as a warning, those a
  page draws in a `font-family` it has web fonts for, by family; as information, those of `include`
  and `text`. Spaces and default-ignorable characters are left out.
- **Fonts Vite doesn't build without a `unicode-range`**, such as those in `public/`: see
  [Fonts in `public/`](#fonts-in-public).

## How it works

1. **Scan.** After the build (unless `scan: false`), Chromium (with reduced motion) loads every
   `.html` file in the client `outDir`, served as over HTTPS, without opening a port or running
   service workers. Each page is measured at 320px, 1920px and on both sides of every width media
   query in its CSS. For each visible text node it records the computed font properties (family,
   weight, style, size, stretch, optical sizing, variation settings, `font-variant`,
   `font-feature-settings`) and `text-transform`, plus `::before` and `::after` content with its
   counters and quotes, list markers, the font properties of `::first-letter` and `::first-line`,
   input values and placeholders, select options, the hyphens and ellipses browsers insert, and
   canvas `fillText`/`strokeText` calls, in open shadow roots too.
2. **Attribute.** Each character is matched to the `@font-face` the browser draws it with, among
   those of its page: families in order, a family's rules by width, style and nearest weight, the
   later ones first, then `unicode-range` and the font's own character map. A letter the font
   lacks but has the parts of, like ẽ as e and a combining tilde, is drawn with these, so they are
   kept, as is the composed letter for text that has the parts. When rules with different
   descriptors match equally well (such as `font-weight: 300 500` and `400 700` at 450), each
   keeps the character, as browsers may take either. A face whose `unicode-range` covers a
   character its file lacks is still downloaded by browsers; when its file draws no character at
   all, its `@font-face` rules are removed, unless that would make the browser draw the text of a
   page with another face of the family (one of another weight or style), in which case it is
   subset to (almost) nothing. The characters of `include` and `text` are then added to every face
   whose file has them.
3. **Subset.** Each font keeps only its characters; its `wght`, `wdth` and `opsz` axes are
   narrowed to the values used (`opsz` follows the font size under `font-optical-sizing: auto`;
   `font-variation-settings` wins); its OpenType features are those browsers apply by default plus
   those the CSS turns on. Fonts that would not get smaller are left alone.
4. **Rebuild.** The app builds again in a new process with each subset aliased in place of its
   original, so Vite hashes the new files and every reference in HTML, CSS and JS follows. A new
   process, because building again in the same one would reuse modules Node already cached, like
   a prerender's server bundle. Subsets under `build.assetsInlineLimit` get inlined as data URLs.
   A font whose faces are removed is inlined too, which marks the `@font-face` rules to remove
   once Vite has compiled the CSS, `@import`s included. With `fallback`, subsets are marked the
   same way, to add the original's rule before each of theirs.

## Limitations

- It only runs on full builds: watch builds (`--watch` or `build.watch`) skip it, with a warning.
- Only text the scan reaches is kept: what is visible on load, at the breakpoints, and after each
  `click`, plus the characters of `include` and `text`. Other text (fetched at runtime, typed by
  users, behind hovers or several clicks) falls back to the next font in the `font-family` list
  for the missing characters, or to the original with `fallback`.
- The text of closed shadow roots isn't seen, nor are the media queries of their stylesheets.
- Canvas text is only seen through `fillText` and `strokeText`.
- List markers and counters in the CJK and other non-Latin counter styles keep the characters of
  the numbers up to 999. The `ethiopic-halehame` styles are read as `decimal`.
- Only fonts Vite emits from your sources are subset; fonts in `public/` (see
  [Fonts in `public/`](#fonts-in-public)) or loaded from other origins are left alone.
- With `scan: false`, only the `@font-face` rules of `.css` files in the client `outDir` are
  read, not those in `<style>` elements or CSS inlined into JavaScript.
- With `fallback`, a subset font referenced from JavaScript (not CSS) is inlined as a data URL,
  and a `url()` query string on it is dropped.
- Pages must be in `outDir` when Vite's build finishes. Tools that write HTML after calling Vite's
  `build()` themselves, such as vite-ssg, are not supported.
- The second build loads the same config file with the same inline options; a programmatic build
  that passes plugins or other non-JSON values inline is rejected.
- Two emitted fonts with the same file name can't be told apart when swapping, so they are kept
  whole (with a warning).
- The swap goes by file name in every environment, so a font that shares its name with a subset
  but is not emitted to the client (inlined under `build.assetsInlineLimit`, or only used by a
  server environment) is swapped for that subset too. Give your font files unique names.

## License

[MIT](LICENSE)
