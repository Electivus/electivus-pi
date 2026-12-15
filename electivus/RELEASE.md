# Electivus Pi — unofficial fork of earendil-works/pi

Local builds are private by default. Submitting a preview for npm review requires a separate manual dispatch. The only distribution target is a Node CLI tarball. The ordinary workspaces, `pi-test.sh`, Bun binaries, Nix builds, upstream installers and library release scripts retain upstream identities for development. Do not install or distribute those outputs as Electivus Pi.

## Version and origin

[distribution.json](distribution.json) owns the CLI name, npm coordinates, profile, fork version, repository and upstream commit. The initial base is [earendil-works/pi@e32e5aba](https://github.com/earendil-works/pi/commit/e32e5aba9715a287ea01781abbf691ea38abce0b), upstream main at fork time. Its workspace version reads `1.10.0`, **not** the same source as [stable v1.10.0](https://github.com/earendil-works/pi/commit/23b38e60d3506a7fefc2b31db65e680f4d7a8350). The packaged manifest records both the upstream commit and workspace version under `piConfig.fork`.

Sync deliberately: review upstream changes in a fork PR, update `upstreamCommit`, review client IDs, notices, the model catalog and inherited workflows, then rerun the checks below. Never mirror upstream tags or assume an upstream version means a fork release. The CLI does not request upstream releases, including on startup. Electivus ships no managed installer or background updater.

## Build and verify

The installed CLI requires Node.js 22.19 or newer. To reproduce the workflow locally, use Node.js 26.13.1 with npm 11.20.0. [`npm stage`](https://docs.npmjs.com/staged-publishing) requires npm 11.15.0 or newer, even for an offline dry run.

Start at the root of a clean, reviewed Git checkout. The release tests require Bash, `jq`, `shasum` and `tar`. Install `curl` to download the catalog.

The example pins a public model catalog compatible with this base. Verify its bytes **before** hydrating the ignored model data. The older Nix pin is missing models used by this checkout.

```sh
set -eu
umask 022
npm ci --ignore-scripts --include=dev --include=optional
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
archive=electivus-pi-0.1.0-preview.2.tgz
shasum -a 256 -c "$archive.sha256"
tar -tzf "$archive"
tar -xOf "$archive" package/package.json
tar -xOf "$archive" package/README.md
tar -xOf "$archive" package/LICENSE
```

Confirm the single CLI entry, fork URLs and upstream attribution. Compare the bundled `dist/bundle/native` helpers with the tracked `packages/tui/native` prebuilds for macOS, Windows and Linux (arm64 and x64). Review bundled notices, external dependency pins and archive contents for unexpected files or machine-specific data. Follow [the install guide](README.md) from a clean directory. Record the exact fork commit, upstream commit and version, catalog digest, Node/npm versions, checksums and tested platforms.

## Stage a preview for npm review

The [preview workflow](../.github/workflows/publish-electivus-pi.yml) runs only on manual dispatch from `Electivus/electivus-pi` on `main`. Merges, pushes, tags and pull requests cannot stage a package. **Do not install `@electivus/pi@0.0.0-stage`.** This public npm placeholder reserves the name. A registry lookup failure is not permission to bootstrap a package.

1. Review the source commit and the version in [distribution.json](distribution.json). Dispatch with `version=0.1.0-preview.2` and leave `stage` off. The version confirms the metadata and cannot override it. The build uses Node.js 26.13.1 and npm 11.20.0. It checks the CLI and runs an offline dry run without an OIDC token. This does not test registry authorization or provenance.
2. Before a real submission, protect the GitHub environment `npm` with a required reviewer and restrict it to `main`. After the workflow exists on `main`, the package owner configures [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers) for GitHub Actions. Use owner `Electivus`, repository `electivus-pi`, workflow filename `publish-electivus-pi.yml` and environment `npm`. Allow only staging, not direct publication or dist-tag management. Require 2FA and disallow tokens. The configuration expires without a first successful publish within two days.
3. With separate release approval, dispatch with the same version and `stage` on. Before approving the environment, check **that run's** commit, artifact and SHA-512 in the summary. Only the stage job can request an OIDC token. It verifies the same tarball without a checkout or rebuild, then submits it to the public npm registry with provenance and tag `preview`. It never sets `latest`.
4. A maintainer must [review the staged package](https://docs.npmjs.com/staged-publishing) separately. Compare the downloaded tarball's SHA-512, version and tag with that run before any 2FA approval. Check the staged and published versions before retrying an interrupted submission. Reruns cannot stage again.

Run the local preview rehearsal from the root of the same checkout with the dependencies and pinned catalog above. These explicit commands omit `private` only in `.artifacts/electivus-preview/` and do not submit anything.

```sh
npm run pack:electivus -- --preview 0.1.0-preview.2
npm run check:electivus -- --preview 0.1.0-preview.2
npm stage publish .artifacts/electivus-preview/electivus-pi-0.1.0-preview.2.tgz --dry-run --offline --access public --tag preview --registry=https://registry.npmjs.org/ --provenance --ignore-scripts
```

## Other releases require separate approval

- Choose an independent SemVer in `distribution.json` and update [the fork changelog](CHANGELOG.md) and examples. For `0.1.0-preview.2`, use tag `electivus-pi-v0.1.0-preview.2`, channel `preview` and title **Electivus Pi 0.1.0-preview.2 — unofficial fork of earendil-works/pi**. Stable builds would drop the prerelease suffix. Never use upstream `v*`, `stable` or `pi.dev` release channels.
- Only [Electivus/electivus-pi releases](https://github.com/Electivus/electivus-pi/releases) may carry these CLI downloads. Include the verified `.tgz`, matching `.tgz.sha256`, origin record above, differences from Pi, upgrade instructions and [fork support](https://github.com/Electivus/electivus-pi/issues). Checksums are integrity checks, not signatures.
- Keep inherited release and publishing workflows in [the inactive archive](../.github/upstream-workflows/). Never use upstream release, preview, catalog or announcement scripts for the fork. No publication, tag, signing, deployment or Actions enablement is needed to build or test.
