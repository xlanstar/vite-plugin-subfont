# Changelog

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
