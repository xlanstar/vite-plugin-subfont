import fs from 'node:fs/promises'
import path from 'node:path'
import { type Plugin, type UserConfig, createBuilder } from 'vite'
import { afterEach, describe, expect, test, vi } from 'vitest'
import subfont from '../dist/index.js'
import { folder } from './helpers.js'

// The build with the subsets, run in this process: SUBFONT_SUBSETS says which font to swap for
// which subset, as the first build would.

afterEach(() => vi.unstubAllEnvs())

interface Swap {
  /** The content of the subset. */
  subset: string
  drop?: boolean
  fallback?: [number, number][]
}

/** Builds a page with a stylesheet, whose fonts are swapped, and returns its CSS and fonts. */
async function build(css: string, swaps: Record<string, Swap>, config: UserConfig = {}, body = '') {
  const root = await folder({
    'index.html': `<link rel="stylesheet" href="./style.css">${body}`,
    'style.css': css,
    ...Object.fromEntries(Object.keys(swaps).map((name) => [name, `original ${name}`])),
    ...Object.fromEntries(
      Object.entries(swaps).map(([name, { subset }]) => [`subsets/${path.basename(name)}`, subset]),
    ),
  })
  vi.stubEnv(
    'SUBFONT_SUBSETS',
    JSON.stringify(
      Object.fromEntries(
        Object.entries(swaps).map(([name, { drop = false, fallback }]) => [
          path.join(root, name),
          { subset: path.join(root, 'subsets', path.basename(name)), drop, fallback },
        ]),
      ),
    ),
  )
  const builder = await createBuilder(
    {
      ...config,
      root,
      configFile: false,
      logLevel: 'silent',
      plugins: [config.plugins, subfont()],
      build: { assetsInlineLimit: 0, ...config.build },
    },
    null,
  )
  await builder.buildApp()
  const assets = path.join(root, 'dist/assets')
  const files = await fs.readdir(assets)
  const read = (file: string) => fs.readFile(path.join(assets, file), 'utf8')
  const output = await read(files.find((file) => file.endsWith('.css'))!)
  const fonts = await Promise.all(files.filter((file) => file.endsWith('.woff2')).map(read))
  /** Each rule, with the content of its fonts in place of their URLs. */
  let rules = (output.match(/@font-face\s*\{[^}]*\}/g) ?? []).join('\n')
  for (const file of files) rules = rules.replaceAll(`/assets/${file}`, `<${await read(file)}>`)
  return { css: output, rules: rules.split('\n').filter(Boolean), fonts: fonts.sort() }
}

const rule = (family: string, url: string, descriptors = '') =>
  `@font-face{font-family:${family};src:url(${url})format("woff2")${descriptors}}`

describe('the options', () => {
  test('give a single plugin, for builds', () => {
    const plugins = subfont()
    expect(plugins.map((plugin) => plugin.name)).toEqual(['vite-plugin-subfont'])
    expect(plugins[0]).toMatchObject({ apply: 'build', enforce: 'post', sharedDuringBuild: true })
  })

  test('are valid without scanning when there is text to keep', () => {
    expect(() => subfont({ scan: false, text: 'a' })).not.toThrow()
    expect(() => subfont({ scan: false, include: { files: 'src/**' } })).not.toThrow()
  })
})

describe('the first build', () => {
  test('rejects the inline options the second could not receive', async () => {
    const root = await folder({
      'vite.config.js': `import subfont from ${JSON.stringify(new URL('../dist/index.js', import.meta.url).href)}\nexport default { plugins: [subfont()] }`,
      'index.html': '',
    })
    const buildWith = async (config: UserConfig) => {
      const builder = await createBuilder(
        { root, configFile: path.join(root, 'vite.config.js'), logLevel: 'silent', ...config },
        null,
      )
      return builder.buildApp()
    }
    await expect(buildWith({ define: { a: { b: [1, /c/] } } })).rejects.toThrow(
      'cannot receive `inlineConfig.define.a.b[1]` (not plain data)',
    )
    // Nothing was built.
    expect(await fs.readdir(root)).not.toContain('dist')
  })
})

describe('the build with the subsets', () => {
  test('swaps the fonts by file name, with their query string', async () => {
    const { rules, fonts } = await build(
      rule('A', './fonts/a.woff2') +
        rule('B', './fonts/a.woff2?v=1#x') +
        rule('C', './other-a.woff2'),
      { 'fonts/a.woff2': { subset: 'subset' }, 'other-a.woff2': { subset: 'other' } },
    )
    expect(rules).toEqual([
      rule('A', '<subset>'),
      rule('B', '<subset>?v=1#x'),
      rule('C', '<other>'),
    ])
    expect(fonts).toEqual(['other', 'subset'])
  })

  test('fails when a font was not swapped', async () => {
    // The aliases only see what modules import, not what plugins resolve it to.
    const plugin: Plugin = {
      name: 'virtual-font',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'virtual:font') return path.join(this.environment.config.root, 'a.woff2')
      },
    }
    await expect(
      build(
        '',
        { 'a.woff2': { subset: 'subset' } },
        { plugins: [plugin] },
        '<script type="module">import url from "virtual:font";document.title = url</script>',
      ),
    ).rejects.toThrow('was not replaced by its subset')
  })

  test('removes the rules of a dropped font only, @imports included', async () => {
    const root = await folder({ 'imported.css': rule('B', './a.woff2') + 'p{color:red}' })
    await fs.writeFile(path.join(root, 'a.woff2'), '')
    const { css, rules, fonts } = await build(
      `@import "${path.join(root, 'imported.css')}";${rule('A', './a.woff2')}${rule('C', './b.woff2')}`,
      { 'a.woff2': { subset: 'dropped', drop: true }, 'b.woff2': { subset: 'kept' } },
    )
    expect(rules).toEqual([rule('C', '<kept>')])
    expect(fonts).toEqual(['kept'])
    expect(css).toMatch(/p\{color:(red|#f00)\}/)
  })
})

describe('the fallbacks', () => {
  const swaps = (swap: Partial<Swap> = {}): Record<string, Swap> => ({
    'a.woff2': {
      subset: 'subset',
      fallback: [
        [0x20, 0x7e],
        [0x100, 0x100],
        [0x400, 0x4ff],
      ],
      ...swap,
    },
  })

  test("put the original before its subset, under the original's characters", async () => {
    const { rules, fonts } = await build(rule('A', './a.woff2'), swaps())
    expect(rules).toEqual([
      rule('A', '<original a.woff2>', ';unicode-range:U+20-7E,U+100,U+4??'),
      rule('A', '<subset>'),
    ])
    expect(fonts).toEqual(['original a.woff2', 'subset'])
  })

  test("stay within the rule's unicode-range", async () => {
    const { rules } = await build(
      rule('A', './a.woff2', ';unicode-range:U+0041-0043,U+44,U+04??'),
      swaps(),
    )
    expect(rules).toHaveLength(2)
    expect(rules[0]).toContain('<original a.woff2>')
    expect(rules[0]).toMatch(/unicode-range:U\+41-44,U\+4(\?\?|00-4FF)/i)
    expect(rules[1]).toContain('<subset>')
  })

  test('are left out when the original has no character of the unicode-range', async () => {
    const { rules } = await build(rule('A', './a.woff2', ';unicode-range:U+3000-30FF'), swaps())
    expect(rules).toHaveLength(1)
    expect(rules[0]).toContain('<subset>')
  })

  test('take the place of a dropped font', async () => {
    const { rules, fonts } = await build(rule('A', './a.woff2'), swaps({ drop: true }))
    expect(rules).toHaveLength(1)
    expect(rules[0]).toContain('<original a.woff2>')
    expect(fonts).toEqual(['original a.woff2'])
  })

  test.for([
    ['under a number', 4096],
    ['by a function', () => true],
  ] as const)('inline the subset as assetsInlineLimit says, %s', async ([, assetsInlineLimit]) => {
    const { rules, fonts } = await build(rule('A', './a.woff2'), swaps(), {
      build: { assetsInlineLimit },
    })
    expect(rules).toHaveLength(2)
    expect(rules[0]).toContain('<original a.woff2>')
    expect(rules[1]).toContain(`;base64,${Buffer.from('subset').toString('base64')}`)
    expect(fonts).toEqual(['original a.woff2'])
  })
})
