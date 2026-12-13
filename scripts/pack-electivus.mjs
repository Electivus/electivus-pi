// Build the fork outside the publishable workspaces. Never repack the development CLI.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import distribution from "../electivus/distribution.json" with { type: "json" };
import agent from "../packages/coding-agent/package.json" with { type: "json" };
import { execNpmSync } from "./npm-command.mjs";

const root = join(import.meta.dirname, "..");
const { name, version, command, configDir, ...fork } = distribution;
if (
	name !== "@electivus/pi" ||
	command !== "electivus-pi" ||
	configDir !== ".electivus-pi" ||
	fork.homepage !== "https://github.com/Electivus/electivus-pi"
) {
	throw new Error("Refusing to pack outside the Electivus namespace.");
}
const description = `${fork.title} — unofficial fork of ${fork.upstream}`;
const manifest = {
	name,
	version,
	private: true,
	description,
	homepage: fork.homepage,
	repository: { type: "git", url: `git+${fork.homepage}.git` },
	bugs: { url: `${fork.homepage}/issues` },
	author: agent.author,
	contributors: ["Electivus Pi contributors"],
	license: agent.license,
	engines: agent.engines,
	type: "module",
	bin: { [command]: "dist/bundle/cli.js" },
	piConfig: { name: command, configDir, fork: { ...fork, upstreamVersion: agent.version } },
	dependencies: Object.fromEntries(
		["@silvia-odwyer/photon-node", "jiti", "quickjs-wasi"].map((key) => [key, agent.dependencies[key]]),
	),
};

export function electivusArchive(args) {
	if (args.length === 0) return { output: join(root, ".artifacts/electivus"), manifest };
	if (
		args.length !== 2 ||
		args[0] !== "--preview" ||
		args[1] !== version ||
		!/^\d+\.\d+\.\d+-preview\.\d+$/.test(version)
	) {
		throw new Error(`Expected --preview ${version} matching the preview in electivus/distribution.json`);
	}
	const { private: _private, ...preview } = manifest;
	return { output: join(root, ".artifacts/electivus-preview"), manifest: preview };
}

function trackedFiles(cwd, patterns) {
	return execFileSync("git", ["ls-files", "-z", "--", ...patterns], { cwd, encoding: "utf8" })
		.split("\0")
		.filter(Boolean);
}

function pack(stage, { output, manifest }) {
	writeFileSync(join(stage, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
	execFileSync(process.execPath, ["scripts/build-coding-agent-bundle.mjs", "--electivus", stage], {
		cwd: root,
		stdio: "inherit",
	});

	// Only tracked resources: no user files, nested node_modules, stale builds or source maps.
	const source = join(root, "packages/coding-agent");
	const files = trackedFiles(source, [
		"docs",
		"examples",
		"schemas",
		":!examples/extensions/overlay-qa-tests.ts",
		":!examples/extensions/doom-overlay",
		"src/modes/interactive/theme/*.json",
		"src/modes/interactive/assets/*.png",
		"src/core/export-html/template.*",
		"src/core/export-html/vendor/*.js",
	]);
	for (const file of files) {
		const target = join(stage, file.replace(/^src\//, "dist/"));
		mkdirSync(dirname(target), { recursive: true });
		if ((file.startsWith("docs/") && file.endsWith(".md")) || file.endsWith("/README.md")) {
			const label = `> **${description}.** Upstream reference. For fork installation and updates, see [the fork guide](${fork.homepage}/tree/main/electivus).\n\n`;
			const markdown = readFileSync(join(source, file), "utf8");
			writeFileSync(target, markdown.startsWith(`> **${description}.**`) ? markdown : label + markdown);
		} else {
			copyFileSync(join(source, file), target);
		}
	}
	// The bundled TUI resolves native helpers relative to dist/bundle/chunks.
	const tui = join(root, "packages/tui");
	for (const file of trackedFiles(tui, ["native/*/prebuilds/*/*.node"])) {
		const target = join(stage, "dist/bundle", file);
		mkdirSync(dirname(target), { recursive: true });
		copyFileSync(join(tui, file), target);
	}
	copyFileSync(join(root, "LICENSE"), join(stage, "LICENSE"));
	for (const file of ["README.md", "CHANGELOG.md"]) copyFileSync(join(root, "electivus", file), join(stage, file));
	for (const file of [
		"mcp/THIRD_PARTY_NOTICES/modelcontextprotocol-typescript-sdk.txt",
		"schema/THIRD_PARTY_NOTICES/typebox-LICENSE",
	]) {
		const target = join(stage, file);
		mkdirSync(dirname(target), { recursive: true });
		copyFileSync(join(root, "packages", file), target);
	}

	mkdirSync(output, { recursive: true });
	const result = JSON.parse(
		execNpmSync(["pack", "--offline", "--ignore-scripts", "--json", "--pack-destination", output], {
			cwd: stage,
			encoding: "utf8",
		}),
	);
	const { archive, digest } = writeArchiveChecksum(output, result);
	console.log(`${description} v${version}\n${archive}\nSHA-256: ${digest}`);
}

export function writeArchiveChecksum(directory, result) {
	// npm 10/11 return an array; npm 12 keys the result by package name.
	const packed = Array.isArray(result) ? (result.length === 1 ? result[0] : undefined) : result?.[name];
	const filename = `electivus-pi-${version}.tgz`;
	if (packed?.name !== name || packed.filename !== filename) {
		throw new Error(`npm pack returned an unexpected result for ${name}@${version}`);
	}
	const archive = join(directory, filename);
	const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
	writeFileSync(`${archive}.sha256`, `${digest}  ${filename}\n`);
	return { archive, digest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const stage = mkdtempSync(join(tmpdir(), "electivus-pi-pack-"));
	try {
		pack(stage, electivusArchive(process.argv.slice(2)));
	} finally {
		rmSync(stage, { recursive: true, force: true });
	}
}
