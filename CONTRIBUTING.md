# Contributing

## Development

```sh
bun install
bunx playwright install chromium
bun run test       # builds dist, then runs the tests
bun run check      # tsc; needs dist, which the tests import
bun run lint
bun run fmt        # or fmt:check
```

## Commits

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): they make the
version and the changelog. Before 1.0:

| Commit                                                   | Release               | In CHANGELOG.md |
| -------------------------------------------------------- | --------------------- | --------------- |
| `fix:`, `perf:`, `revert:`                               | patch (0.1.1 → 0.1.2) | yes             |
| `feat:`                                                  | minor (0.1.1 → 0.2.0) | yes             |
| `feat!:`, `fix!:` or a `BREAKING CHANGE:` footer         | minor (0.1.1 → 0.2.0) | yes             |
| `docs:`, `refactor:`, `test:`, `build:`, `ci:`, `chore:` | none                  | no              |

From 1.0, breaking changes release a major version.

## Releasing

Releases are automated by [release-please](https://github.com/googleapis/release-please) and
`.github/workflows/release.yml`:

1. Every push to `main` updates a release PR with the next version in `package.json` and
   `.release-please-manifest.json` and the new section of `CHANGELOG.md`.
2. Merging the release PR tags `vX.Y.Z`, creates the GitHub release, and publishes to npm through
   [trusted publishing](https://docs.npmjs.com/trusted-publishers): `npm publish` runs
   `prepublishOnly` (lint, format, tests, tsc) and `prepack` (build).

To force a version, add a `Release-As: X.Y.Z` footer to a commit.

### One-time setup

1. Publish the first version by hand, as trusted publishing can only be set up for a package that
   exists:

   ```sh
   npm login
   npm publish
   ```

2. Mark it as released for release-please:
   `gh release create v0.1.1 --target <published commit> --title v0.1.1 --notes "Initial release"`.
3. On npmjs.com, under the package's Settings → Trusted Publisher, add GitHub Actions with
   repository `xlanstar/vite-plugin-subfont`, workflow `release.yml` and environment `npm`, and
   allow it to publish. Then set Publishing access to "Require two-factor authentication and
   disallow tokens". The provenance npm attaches must match `repository.url` in package.json,
   case included: GitHub spells the owner `xlanstar`.
4. On GitHub, under Settings → Actions → General, allow GitHub Actions to create and approve pull
   requests, so release-please can open its PR.

Pull requests opened with the default `GITHUB_TOKEN` don't trigger other workflows, so CI doesn't
run on the release PR. The publish job runs the full test suite before publishing anyway.
