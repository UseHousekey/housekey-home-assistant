# Contributing to the Home Assistant module

Thanks for helping. This file covers the development setup, the tests, and how a release is made. How a Housekey module works in general is in Housekey's [module contract](https://github.com/UseHousekey/housekey/blob/main/docs/module-contract.md).

Please report security problems privately, as [SECURITY.md](SECURITY.md) describes, not in a public issue.

## Setup

Requires Node 22.19 or later and npm. Windows, macOS and Linux all work.

### Before Housekey is on npm

The module depends on the `@housekey/*` packages with their release ranges (`^0.1.0`), and until those are published on npm, `npm install` and `npm ci` fail, and so does CI. Use a local clone of the framework instead:

```sh
git clone https://github.com/UseHousekey/housekey ../housekey
(cd ../housekey && npm install)
npm run use-local-housekey -- ../housekey
```

`use-local-housekey` builds the framework's packages, packs the ones this repository uses with `npm pack`, and installs those tarballs with `npm install --no-save`. `package.json` keeps its registry ranges, and no `package-lock.json` is written that would point at files on your computer. Run it again after every `npm install`, and after changing the framework clone.

### Once Housekey is on npm

```sh
npm install
```

This repository has no `package-lock.json` yet, because a truthful one can only come from the registry. Once the framework's first version is on npm: run `npm install`, check that `package-lock.json` resolves every `@housekey` package from `https://registry.npmjs.org/` and has no `file:` or local paths, and commit it. CI uses `npm ci` and passes from then on.

## Commands

```sh
npm run typecheck      # the sources and the tests
npm test               # Vitest, against a fake Home Assistant
npm run check          # Housekey's portability check: no Cloudflare or Node imports in the module
npm run build          # dist/: JavaScript and type declarations, what npm publishes
npm run check:archive  # the release archive as `npm create … --template home-assistant` reads it
```

CI (`.github/workflows/ci.yml`) runs all of them on every push and pull request.

## Tests

The tests run the module in a complete Housekey instance from `@housekey/testing`, on Node with an in-memory database, against a fake Home Assistant (`test/fake-home-assistant.ts`): its WebSocket API (sign-in, the entity, device and area registries, `subscribe_entities` with its compressed events, registry events, `ping`) and its REST service endpoint, on a local port. The module's waits (one message per entity per second, 2 seconds after a registry change, 5 minutes after a refused token) are shortened in the tests through `createHomeAssistant` in `src/module.ts`; the package exports only `homeAssistant()`, with the real waits.

When Home Assistant changes its API, change the fake with it, in the same pull request as the module.

## The template and the archive

`npm create @housekey@latest my-home -- --template home-assistant` (in `@housekey/create`) reads the latest version of `@housekey/home-assistant` from npm, downloads this repository's archive at the tag `v<version>` from GitHub, checks **every entry of the whole archive**, and copies the `template/` folder out of it. Every published version of `@housekey/create` depends on this, for as long as people use it:

- the folder stays named `template/`, at the top of the repository;
- the repository is named `UseHousekey/housekey-home-assistant` and stays under that owner: `@housekey/create` downloads from exactly that path and refuses others. Never rename or transfer the repository;
- the whole repository stays within the archive reader's limits: no symbolic links, no `.git` or `node_modules` folders, no names Windows can't create (`con`, `aux`, names ending in a dot or space, `:` and other reserved characters), at most 5,000 entries, 20 MiB packed and 100 MiB unpacked. `npm run check:archive` runs that reader over `git archive HEAD` (commit first; pass another ref as `npm run check:archive -- <ref>`).

## Releasing

The module has its own version, independent of Housekey's. Before 1.0, a breaking change (a renamed permission or secret, a removed action, a new required secret) bumps the minor (0.2.0), anything else the patch (0.1.1).

### Before the first release

- The repository is public, so `npm create` and the template's Deploy button can download it.
- **A tag ruleset** on `v*` (*Settings → Rules → Rulesets → New tag ruleset*) that restricts creations, updates and deletions to the maintainers, so a release tag is never moved or deleted.
- **Immutable releases** on (*Settings → General → Releases*), so a published release and its tag can't be changed afterwards.
- `@housekey/core` is on npm, and this repository has its `package-lock.json` (see above).

### Each release

1. On an up-to-date `main`, set the version in `package.json` (`npm version 0.2.0 --no-git-tag-version`), turn `## [Unreleased]` in `CHANGELOG.md` into `## [0.2.0] - <date>` with its link, and commit both through a pull request. Widen the `@housekey/core` peer range when the release supports a new Housekey minor (`"^0.1.0 || ^0.2.0"`), and keep the template's Housekey ranges the same as the starter's.
2. CI must pass on that commit: typecheck, tests, the portability check, the build and the archive check.
3. Tag that commit on `main` and publish it **in the same sitting, tag first**: `git tag -a v0.2.0 -m "Release 0.2.0"`, `git push origin v0.2.0`, then from a clean clone at the tag `npm ci` and `npm publish` (it builds `dist` through `prepare`). `npm create` looks for the tag of the version it finds on npm, so a version on npm without its tag makes `--template home-assistant` stop for everyone; a tag without a published version does no harm.
4. Create the GitHub release for the tag, with the changelog entry.

A published version can't be replaced on npm, and with immutable releases the tag stays too: to fix a bad release, release the next patch version.

## Conventions

- **Portable code only**: the module runs on Cloudflare Workers and on Node, so it uses `fetch`, the global `WebSocket` and other web-standard APIs, and imports from `@housekey/core` only its main entry point and `@housekey/core/drizzle…`. `npm run check` enforces it.
- **The token stays on the server**: never in a response, a published message, a notification, an error message or a log line. A test checks every route, the source and the job for it.
- **Migrations** follow the module contract: forward-only, compatible with the previous release, never edited once released.
- **Comments** explain why, not what.
- **Changelog**: a change owners or app authors notice adds a line under `## [Unreleased]`, written for them.
