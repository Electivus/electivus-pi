# Electivus Pi — unofficial fork of earendil-works/pi

This is a **local packaging procedure**, not a publishing job. The only distribution target is a Node CLI tarball. The ordinary workspaces, `pi-test.sh`, Bun binaries, Nix builds, upstream installers and library release scripts retain upstream identities for development. Do not install or distribute those outputs as Electivus Pi.

## Version and origin

[distribution.json](distribution.json) owns the CLI name, npm coordinates, profile, fork version, repository and upstream commit. The initial base is [earendil-works/pi@e32e5aba](https://github.com/earendil-works/pi/commit/e32e5aba9715a287ea01781abbf691ea38abce0b), upstream main at fork time. Its workspace version reads `1.10.0`, **not** the same source as [stable v1.10.0](https://github.com/earendil-works/pi/commit/23b38e60d3506a7fefc2b31db65e680f4d7a8350). The packaged manifest records both the upstream commit and workspace version under `piConfig.fork`.

Sync deliberately: review upstream changes in a fork PR, update `upstreamCommit`, review client IDs, notices, the model catalog and inherited workflows, then rerun the checks below. Never mirror upstream tags or assume an upstream version means a fork release. The CLI does not request upstream releases, including on startup. Electivus ships no managed installer or background updater.

## Build and verify

Use a clean, reviewed Git checkout with Node.js 22.19+ and npm. The example pins a public model catalog compatible with this base. Verify its bytes **before** hydrating the ignored model data. The older Nix pin is missing models used by this checkout.

```sh
set -eu
npm ci --ignore-scripts
mkdir -p .artifacts
hash=a4d63f6516f7c82bf96efe0cdb9b2c4cac8bf66d4539f5a0513d3350433f660c
curl -fsS "https://pi.dev/api/models/revisions/sha256-$hash?types=chat,image,classifier" -o .artifacts/models.all.json
printf '%s  .artifacts/models.all.json\n' "$hash" | shasum -a 256 -c -
node packages/ai/scripts/hydrate-model-catalog.ts .artifacts/models.all.json
npm run check
node --test scripts/electivus-release.test.mjs
npm run pack:electivus
npm run check:electivus
git status --short
git rev-parse HEAD
```

The pack command builds offline, stages the CLI with its own private manifest in a temporary directory and runs only `npm pack --offline --ignore-scripts`. The check installs the archive with lifecycle scripts disabled under a disposable prefix and HOME. npm can download dependencies. It checks coexistence with a `pi` stand-in, inherited environment overrides, notices, update refusal, extension imports, native TUI helper loading on supported hosts, a synthetic session and the codemode worker against a loopback server. It also checks the installed dynamic-resources example over RPC, command hints and the catalog revision selected from a captured request without contacting a provider or pi.dev. Verify the interactive header and a local extension on each platform you intend to support. Do not claim support from a cross-build.

The bundle collects license and notice files from esbuild's dependency list. For packages without a license file, review the following sources when updating dependencies:

- `data-uri-to-buffer@4.0.1` carries the full MIT notice in its installed README. The archive check compares the entire section.
- AWS SDK modules without a license file share the Apache 2.0 text from `@aws-sdk/core`.
- [standardwebhooks@1.1.1](https://github.com/standard-webhooks/standard-webhooks/blob/b4d2c14fc5b4ccff3ff271e3b087dff812254c59/libraries/LICENSE) uses the repository's library license. [proxy-agent-negotiate@1.1.0](https://github.com/TooTallNate/proxy-agents/blob/b7e5f7ccce1a3ac5b339cc4c587974e8989cbc16/packages/negotiate/package.json) declares its author and MIT license but supplies no copyright line. [The supplements](THIRD_PARTY_NOTICES/) preserve the library license and the declared author with the [project's MIT terms](https://github.com/TooTallNate/proxy-agents/blob/b7e5f7ccce1a3ac5b339cc4c587974e8989cbc16/packages/https-proxy-agent/LICENSE), respectively.

Inspect the actual output in `.artifacts/electivus/`. For this preview:

```sh
cd .artifacts/electivus
archive=electivus-pi-0.1.0-preview.1.tgz
shasum -a 256 -c "$archive.sha256"
tar -tzf "$archive"
tar -xOf "$archive" package/package.json
tar -xOf "$archive" package/README.md
tar -xOf "$archive" package/LICENSE
```

Confirm the single CLI entry, fork URLs and upstream attribution. Compare the bundled `dist/bundle/native` helpers with the tracked `packages/tui/native` prebuilds for macOS, Windows and Linux (arm64 and x64). Review bundled notices, external dependency pins and archive contents for unexpected files or machine-specific data. Follow [the install guide](README.md) from a clean directory. Record the exact fork commit, upstream commit and version, catalog digest, Node/npm versions, checksums and tested platforms.

## Future releases require separate approval

- Choose an independent SemVer in `distribution.json` and update [the fork changelog](CHANGELOG.md) and examples. For `0.1.0-preview.1`, use tag `electivus-pi-v0.1.0-preview.1`, channel `preview` and title **Electivus Pi 0.1.0-preview.1 — unofficial fork of earendil-works/pi**. Stable builds would drop the prerelease suffix. Never use upstream `v*`, `stable` or `pi.dev` release channels.
- Only [Electivus/electivus-pi releases](https://github.com/Electivus/electivus-pi/releases) may carry these CLI downloads. Include the verified `.tgz`, matching `.tgz.sha256`, origin record above, differences from Pi, upgrade instructions and [fork support](https://github.com/Electivus/electivus-pi/issues). Checksums are integrity checks, not signatures.
- The name `@electivus/pi` is tentative. Confirm registry scope and name rights before a separate review of npm publication, provenance, access, distribution tags and removal of `private: true`. No registry release is part of this procedure.
- Keep inherited release and publishing workflows in [the inactive archive](../.github/upstream-workflows/). Never use upstream release, preview, catalog or announcement scripts for the fork. No publication, tag, signing, deployment or Actions enablement is needed to build or test.
