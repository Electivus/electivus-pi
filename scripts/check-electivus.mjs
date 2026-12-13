// Smoke-test the actual archive with no workspace packages, user configuration or provider access.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import distribution from "../electivus/distribution.json" with { type: "json" };
import { execNpmSync } from "./npm-command.mjs";

const root = join(import.meta.dirname, "..");
const filename = `electivus-pi-${distribution.version}.tgz`;
const archive = join(root, ".artifacts/electivus", filename);
const digest = createHash("sha256").update(readFileSync(archive)).digest("hex");
assert.equal(readFileSync(`${archive}.sha256`, "utf8"), `${digest}  ${filename}\n`);

const work = mkdtempSync(join(tmpdir(), "electivus-pi-check-"));
const home = join(work, "home");
const agent = join(home, ".electivus-pi/agent");
const official = join(home, ".pi");
const prefix = join(work, "prefix");
const windows = process.platform === "win32";
const bin = windows ? prefix : join(prefix, "bin");
const previous = join(bin, windows ? "pi.cmd" : "pi");
const env = { HOME: home, USERPROFILE: home, PATH: process.env.PATH, SystemRoot: process.env.SystemRoot };
try {
	mkdirSync(bin, { recursive: true });
	mkdirSync(official, { recursive: true });
	writeFileSync(previous, "official stand-in\n");
	writeFileSync(join(official, "package.json"), '{"name":"@earendil-works/pi-coding-agent","version":"1.10.0"}');
	execNpmSync(["install", "-g", "--prefix", prefix, "--ignore-scripts", "--no-audit", "--no-fund", archive], {
		cwd: work,
		env,
	});

	const pkg = join(prefix, windows ? "" : "lib", "node_modules/@electivus/pi");
	const read = (file) => readFileSync(join(pkg, file), "utf8");
	const manifest = JSON.parse(read("package.json"));
	assert.equal(manifest.name, "@electivus/pi");
	assert.equal(manifest.version, distribution.version);
	assert.equal(manifest.private, true);
	assert.deepEqual(manifest.bin, { "electivus-pi": "dist/bundle/cli.js" });
	assert.equal(manifest.scripts, undefined);
	assert.equal(manifest.homepage, "https://github.com/Electivus/electivus-pi");
	assert.equal(manifest.repository.url, `git+${manifest.homepage}.git`);
	assert.equal(manifest.bugs.url, `${manifest.homepage}/issues`);
	assert.equal(manifest.piConfig.fork.upstreamCommit, distribution.upstreamCommit);
	assert.equal(read("LICENSE"), readFileSync(join(root, "LICENSE"), "utf8"));
	assert.match(read("THIRD_PARTY_NOTICES.txt"), /Copyright/i);
	const notice = "Electivus Pi — unofficial fork of earendil-works/pi";
	assert.ok(read("README.md").startsWith(`# ${notice}`));
	const launcher = join(bin, windows ? "electivus-pi.cmd" : "electivus-pi");
	assert.ok(existsSync(launcher));
	const entry = join(pkg, manifest.bin["electivus-pi"]);
	execFileSync(process.execPath, [join(root, "scripts/smoke-test-codemode-binary.mjs"), entry], {
		cwd: work,
		env,
		stdio: "inherit",
	});

	writeFileSync(join(work, "no-network.cjs"), "globalThis.fetch = () => process.exit(99);");
	const cliEnv = {
		...env,
		PATH: [bin, dirname(process.execPath)].join(delimiter),
		NODE_OPTIONS: "--require=./no-network.cjs",
		PI_PACKAGE_DIR: official,
		PI_MANAGED_INSTALL_ROOT: official,
		PI_CODING_AGENT_DIR: join(official, "agent"),
		PI_CODING_AGENT_SESSION_DIR: join(official, "sessions"),
		PI_SELF_UPDATE_COMMAND: "node --version",
	};
	function run(args, expected = 0) {
		const result = spawnSync(windows ? process.execPath : launcher, windows ? [entry, ...args] : args, {
			cwd: work,
			env: cliEnv,
			encoding: "utf8",
			timeout: 30_000,
		});
		if (result.error) throw result.error;
		assert.equal(result.status, expected, `${args.join(" ")}: ${result.stderr}`);
		return expected ? result.stderr : result.stdout;
	}

	const banner = `${notice} v${manifest.version} (${manifest.homepage})`;
	assert.equal(run(["--version"]).trim(), banner);
	for (const args of [["--help"], ["install", "--help"], ["update", "--help"]]) {
		const help = run([...args, "--offline"]);
		assert.ok(help.startsWith(banner));
		assert.doesNotMatch(help, /PI_SELF_UPDATE_COMMAND|pi\.dev\/install|~\/\.pi\//);
	}
	for (const args of [[], ["pi"], ["self"], ["--self", "--force"], ["--all"]]) {
		assert.match(run(["update", ...args], 1), /CLI self-update is disabled/);
	}
	cliEnv.PI_OFFLINE = "1";
	assert.match(run(["update", "--extensions"]), /Skipped package updates/);

	// A real extension imports the upstream API, returns a synthetic answer and saves a session.
	mkdirSync(join(agent, "extensions"), { recursive: true });
	writeFileSync(
		join(agent, "extensions/probe.ts"),
		`import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { getAgentDir, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { getNativeClipboard } from "@earendil-works/pi-tui";

export default async function (pi) {
	// Load the helper without reading or writing the system clipboard.
	if (["darwin", "win32", "linux"].includes(process.platform) && ["arm64", "x64"].includes(process.arch)) {
		if (process.platform === "linux") process.env.DISPLAY = ":0";
		if (!getNativeClipboard()) throw new Error("Missing native TUI helper");
	}
	const runtime = await ModelRuntime.create({ modelsPath: null, refreshOnCreate: false });
	if (runtime.getProvider("google-ai-ultra")) throw new Error("Unexpected official Google client");
	const faux = fauxProvider({ provider: "local-smoke", models: [{ id: "echo" }] });
	faux.setResponses([(_, options) => fauxAssistantMessage(options.identity.attribution.name + " using " + getAgentDir())]);
	pi.registerProvider(faux.provider);
}
`,
	);
	const answer = run(["--offline", "--model", "local-smoke/echo", "-p", "hello"]);
	assert.equal(answer.trim(), `Electivus Pi using ${agent}`);
	const events = run(["--mode", "json", "--no-session", "--model", "local-smoke/echo", "-p", "hello"]);
	assert.ok(
		events
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line))
			.some((event) => event.type === "agent_end"),
	);
	assert.ok(readdirSync(join(agent, "sessions"), { recursive: true }).some((file) => file.endsWith(".jsonl")));
	assert.deepEqual(readdirSync(official), ["package.json"]);
	assert.equal(readFileSync(previous, "utf8"), "official stand-in\n");
	console.log(
		`Verified ${filename} on ${process.platform}/${process.arch}, Node ${process.version}: install, identity, updates, extension and isolated session.`,
	);
} finally {
	rmSync(work, { recursive: true, force: true });
}
