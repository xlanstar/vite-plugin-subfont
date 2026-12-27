# Changelog

## [0.4.0](https://github.com/xlanstar/vite-plugin-subfont/compare/v0.3.1...v0.4.0) (2026-12-27)


### Bug Fixes

* attribute the text of each page with its own `[@font-face](https://github.com/font-face)` rules ([0a34117](https://github.com/xlanstar/vite-plugin-subfont/commit/0a34117ba45311002182116d33a26b311f27f5c5))
* change the case of text-transform like its language ([a791cf4](https://github.com/xlanstar/vite-plugin-subfont/commit/a791cf4460fa95bd4097ecadabeb69e7e53d4460))
* count the characters of include written as \xXX escapes ([cfcf9f9](https://github.com/xlanstar/vite-plugin-subfont/commit/cfcf9f95859bfbfd9aec492f06a293ed692a0009))
* don't emit the fonts no [@font-face](https://github.com/font-face) rule uses with fallback ([9e62f52](https://github.com/xlanstar/vite-plugin-subfont/commit/9e62f52882f0c0a1a9872cce4eb74d7affd89597))
* don't hang on a font that draws nothing at the weight of other text ([9945806](https://github.com/xlanstar/vite-plugin-subfont/commit/99458066a4b6aa03f396bc3500d0e0f259662f32))
* don't warn of the composed letters of text drawn with their parts ([b864b2a](https://github.com/xlanstar/vite-plugin-subfont/commit/b864b2aad1f235f89429bf77a8e3398a59b106bd))
* drop a font without any character instead of failing ([7cbbd9b](https://github.com/xlanstar/vite-plugin-subfont/commit/7cbbd9b0be0c62388d4553ca7445d302106670d2))
* keep include text in the styles and nearest weights it may be drawn with ([717554c](https://github.com/xlanstar/vite-plugin-subfont/commit/717554cce24548460284a55fa02ed89c0e87adef))
* keep text in every font that matches it equally well ([3d99538](https://github.com/xlanstar/vite-plugin-subfont/commit/3d99538d70267ec71e1a461548f60e038a9cf1b6))
* keep the `::before` and `::after` text of `<body>` and `<html>` ([b8a960c](https://github.com/xlanstar/vite-plugin-subfont/commit/b8a960c102a3c26e6829c84eb3576496d54c6564))
* keep the capitals that synthesized small caps draw ([da387be](https://github.com/xlanstar/vite-plugin-subfont/commit/da387beca71cfb533bd9f28b81626f3e397ca6bb))
* keep the characters of CSS counters and quotes ([1914c71](https://github.com/xlanstar/vite-plugin-subfont/commit/1914c71a9df2a8b382e59c5bfb619b59299cbf16))
* keep the characters of select options ([e680001](https://github.com/xlanstar/vite-plugin-subfont/commit/e6800018a38da356017b22e69f9144993b4133f4))
* keep the characters of the CJK and custom counter styles ([519c494](https://github.com/xlanstar/vite-plugin-subfont/commit/519c494fcac182154025c99df3c03bb11a56ab9f))
* keep the composed letters decomposed text is drawn with ([1ee57bf](https://github.com/xlanstar/vite-plugin-subfont/commit/1ee57bf5ac18ad7cfe62b351f631bff614c217c9))
* keep the ellipses and hyphens browsers insert ([cc586c7](https://github.com/xlanstar/vite-plugin-subfont/commit/cc586c7ba58bb5c9da15524f25e40aa85d111006))
* keep the features of every font-variant declaration for include ([e5f9b01](https://github.com/xlanstar/vite-plugin-subfont/commit/e5f9b012826ee7a79d2d32ad37a62345a62f1d9a))
* keep the features set through custom properties ([240eb04](https://github.com/xlanstar/vite-plugin-subfont/commit/240eb04a80773e38d665d6940780012fff86c81b))
* keep the parts of letters a font lacks but browsers compose ([22aad0a](https://github.com/xlanstar/vite-plugin-subfont/commit/22aad0a820074666eed2a30f1232b58b145bf88d))
* keep the text of `::first-letter` and `::first-line` in their own font ([a6b9df6](https://github.com/xlanstar/vite-plugin-subfont/commit/a6b9df6056d5b43022714d17a691ee05139818ae))
* keep the text of elements with `display: contents` ([167561b](https://github.com/xlanstar/vite-plugin-subfont/commit/167561be924e6eddee26dff70991194f14857288))
* keep what fields draw rather than their value ([b79dbaa](https://github.com/xlanstar/vite-plugin-subfont/commit/b79dbaa3f48bd2ce9a7f020a3875889496bdf30d))
* leave alone the font files that can't be read ([189f258](https://github.com/xlanstar/vite-plugin-subfont/commit/189f258c50bb01d261434821c9ad647680a4f4e5))
* leave out the image URLs and alternative text of `content` ([741c353](https://github.com/xlanstar/vite-plugin-subfont/commit/741c353601d5ada875290c1a4a493000d2b285fb))
* leave out the list markers browsers draw as shapes ([d0f00ea](https://github.com/xlanstar/vite-plugin-subfont/commit/d0f00eac0f23483cb475ef6177fc818b5109cfaf))
* match font-family names in any case, commas included ([b07d661](https://github.com/xlanstar/vite-plugin-subfont/commit/b07d661416afe6253bc6ffb7b0077137da7fbd1e))
* match oblique text and faces by their angle ([b843ac6](https://github.com/xlanstar/vite-plugin-subfont/commit/b843ac65f915aca27233e0bcde08c5565d91301c))
* match the text to [@font-face](https://github.com/font-face) rules by font-stretch ([9c3ac2e](https://github.com/xlanstar/vite-plugin-subfont/commit/9c3ac2eb3ff7aeb3bd5573e9e655c2839e543a8d))
* match the text to the nearest weight like browsers ([19f54ea](https://github.com/xlanstar/vite-plugin-subfont/commit/19f54ea9770b6fa8b8748b4887e259e0927f898e))
* read the font-weight of [@font-face](https://github.com/font-face) rules like browsers ([2f8956e](https://github.com/xlanstar/vite-plugin-subfont/commit/2f8956eae212be3e2bcfe2dd5c8064194d12b6ca))
* read the open shadow roots and the adopted stylesheets ([c34d87f](https://github.com/xlanstar/vite-plugin-subfont/commit/c34d87f74a0a51cd8a91b5095d70a53afad9d22d))
* read the pages without a charset as UTF-8 ([b567703](https://github.com/xlanstar/vite-plugin-subfont/commit/b567703644c554431ec15d2e028ed084ce26fcbc))
* scan above the widest media query past 1920px ([02247f4](https://github.com/xlanstar/vite-plugin-subfont/commit/02247f4b53f6658ea1647af341e5bbfb042bc96d))
* scan pages with a media query at 0 or huge widths ([618baf9](https://github.com/xlanstar/vite-plugin-subfont/commit/618baf9cc4b6e60765477d252a84aaa08c006a43))
* scan the counter styles named like a property of every object ([bb6377b](https://github.com/xlanstar/vite-plugin-subfont/commit/bb6377b4d0a926f34796095fbad1d46a841e49b6))
* scan the nested media queries and the [@imported](https://github.com/imported) stylesheets ([8200d7b](https://github.com/xlanstar/vite-plugin-subfont/commit/8200d7bf894ad1936dbda2ec2d666178a8d4f8c7))
* scan the pages in a secure context, without service workers ([a20fa13](https://github.com/xlanstar/vite-plugin-subfont/commit/a20fa13bd7ae1741163381a6430405add9fddcf4))
* scan the pages named with #, ? or %, or like a folder ([452587b](https://github.com/xlanstar/vite-plugin-subfont/commit/452587bda7cce5886537e5761121bc920e550b73))
* scan the pages that link stylesheets of other origins ([900786c](https://github.com/xlanstar/vite-plugin-subfont/commit/900786c62a3ebc27d4f3e28dcc13a3a6e4a284cd))
* scan the pages that request URLs with a stray % ([160f3ed](https://github.com/xlanstar/vite-plugin-subfont/commit/160f3ede8911bce592f5aea72185f1db3d725aa7))
* subset the fonts with an upper case extension ([38bef3f](https://github.com/xlanstar/vite-plugin-subfont/commit/38bef3f998ea3ac0154d8896c547cc3f813e844b))


### Chores

* release 0.4.0 ([5dc952c](https://github.com/xlanstar/vite-plugin-subfont/commit/5dc952c34fa6057766c7833d0c50ebf4f4832a64))

## [0.3.1](https://github.com/xlanstar/vite-plugin-subfont/compare/v0.3.0...v0.3.1) (2026-12-10)


### Bug Fixes

* spell the repository URL as GitHub does, for npm provenance ([61c0223](https://github.com/xlanstar/vite-plugin-subfont/commit/61c0223fe94d89a36cb783e4794f0710bead747d))

## [0.3.0](https://github.com/xlanstar/vite-plugin-subfont/compare/v0.2.0...v0.3.0) (2026-12-10)


### Features

* keep the characters of include entries in their families only ([c576389](https://github.com/xlanstar/vite-plugin-subfont/commit/c576389b9bdd3225aef5d89c263d4e42a7ae09eb))
* keep the characters of the files include matches and of text ([3634f69](https://github.com/xlanstar/vite-plugin-subfont/commit/3634f690dbc4ffd387fe2b4eecd75335238ea92a))
* keep the originals as fallbacks with fallback ([1396fb3](https://github.com/xlanstar/vite-plugin-subfont/commit/1396fb3297ca90e22f8ca1ee3937909974b55a64))
* narrow wght to the weights include entries are drawn at ([b59e14b](https://github.com/xlanstar/vite-plugin-subfont/commit/b59e14bc2ee9db164d74139a56e4cd72840e3fd5))
* report the characters no web font has, and fonts left whole without a unicode-range ([520fdd8](https://github.com/xlanstar/vite-plugin-subfont/commit/520fdd8ebac7e8af4473038a81153ae573bc8efa))
* subset to include and text without Chromium with scan: false ([cf2d8c7](https://github.com/xlanstar/vite-plugin-subfont/commit/cf2d8c7e992c68762c81766dd5c8724505998dfe))

## [0.2.0](https://github.com/xlanstar/vite-plugin-subfont/compare/v0.1.1...v0.2.0) (2026-12-06)


### ⚠ BREAKING CHANGES

* `subfont()` returns `Plugin[]` instead of `Plugin`.

### Features

* remove the `@font-face` rules of fonts that draw no character ([f61fb64](https://github.com/xlanstar/vite-plugin-subfont/commit/f61fb6499f4776dc11bb0e03fbd8fd0bc445135e))
