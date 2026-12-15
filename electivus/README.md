# Electivus Pi — unofficial fork of earendil-works/pi

Electivus maintains this independent CLI. It is not an official release of [Pi](https://github.com/earendil-works/pi) and is not endorsed by Earendil. For official Pi, use [pi.dev](https://pi.dev) or [upstream releases](https://github.com/earendil-works/pi/releases). For this fork, use [Electivus issues](https://github.com/Electivus/electivus-pi/issues), not upstream support. Do not post private sessions or credentials.

## Install a local preview

Use a verified local build. Do not install `@electivus/pi@0.0.0-stage`, the npm placeholder. Build the archive with the [maintainer guide](https://github.com/Electivus/electivus-pi/blob/main/electivus/RELEASE.md) or use a verified archive and matching checksum from [Electivus releases](https://github.com/Electivus/electivus-pi/releases) if available. Never use a Pi installer, upstream npm package, inherited tag or GitHub source archive to install this CLI.

With Node.js 22.19 or newer and npm, run from the directory containing both files. This example uses a dedicated prefix on macOS or Linux. Replace the version for another build.

```sh
set -e
archive=electivus-pi-0.1.0-preview.1.tgz
shasum -a 256 -c "$archive.sha256"
# Continue only if the filename and digest match the trusted release record.
prefix="$HOME/.local/electivus-pi"
npm install -g --ignore-scripts --prefix "$prefix" "./$archive"
"$prefix/bin/electivus-pi" --version
"$prefix/bin/electivus-pi" --help
```

Add `$prefix/bin` to PATH if desired. The command is **`electivus-pi`**, never `pi`. npm may fetch runtime dependencies. To upgrade or roll back, verify the desired archive and repeat the install into the same prefix. To remove the CLI, run `npm uninstall -g --ignore-scripts --prefix "$prefix" @electivus/pi`. This leaves your data in place.

## Install a published npm preview

Use this example only after [Electivus](https://github.com/Electivus/electivus-pi) confirms that `0.1.0-preview.1` was approved and published under `preview`. Tags can move, so check the tag and install the confirmed version. While `latest` points to the `0.0.0-stage` placeholder, do not install `@electivus/pi` without a version or use `@electivus/pi@latest`.

```sh
set -e
prefix="$HOME/.local/electivus-pi"
test "$(npm view @electivus/pi@0.1.0-preview.1 dist-tags.preview)" = 0.1.0-preview.1
npm install -g --ignore-scripts --prefix "$prefix" @electivus/pi@0.1.0-preview.1
"$prefix/bin/electivus-pi" --version
```

Check that the CLI identifies itself as **Electivus Pi** and reports `v0.1.0-preview.1`. When `--version` lists two versions, the first is the upstream Pi version for compatibility checks. The `distribution` label marks the version of `@electivus/pi`.

## What differs from Pi

- Settings, logins, sessions, tools and global extensions use `~/.electivus-pi/agent`. Project settings and extensions use `.electivus-pi/`. No profiles are imported. Use `ELECTIVUS_PI_CODING_AGENT_DIR`, `ELECTIVUS_PI_CODING_AGENT_SESSION_DIR`, `--agent-dir` or `--session-dir` for explicit overrides. Do not point either CLI at the other's profile.
- CLI update checks and self-updates are off, including `update --all` and custom self-update commands. Use `electivus-pi update --extensions` for packages and `electivus-pi update --models` for model data. Catalog refresh can still contact pi.dev and providers. `--offline` disables startup network operations, not network access by tools or extensions.
- The fork does not use Pi's exclusive Google AI Ultra sign-in client. `/bug` offers local ZIP export and links to Electivus instead of uploading to Earendil.
- The bundled examples and docs describe upstream Pi. Use the fork command and directories above. Extension imports such as `@earendil-works/pi-coding-agent`, session formats, RPC and JSON events keep their original contracts. This CLI archive is not an SDK replacement. Explicitly shared resources such as `.agents/skills`, provider environment variables and paths hardcoded by extensions are not sandboxed.

Pi is distributed under the [MIT license](https://github.com/Electivus/electivus-pi/blob/main/LICENSE), copyright Earendil Inc. Original author: Mario Zechner. Electivus reviews upstream updates before incorporating them. Fork versions and tags are independent; the package's `piConfig.fork` records the upstream revision.
