// Smoke-test the actual archive with no workspace packages, user configuration or provider access.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	globSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import distribution from "../electivus/distribution.json" with { type: "json" };
import aiPackage from "../packages/ai/package.json" with { type: "json" };
import agentPackage from "../packages/coding-agent/package.json" with { type: "json" };
import { parseModelCatalogRequest, selectModelCatalog } from "./model-catalog-protocol.ts";
import { execNpmSync } from "./npm-command.mjs";
import { electivusArchive } from "./pack-electivus.mjs";

const root = join(import.meta.dirname, "..");
const filename = `electivus-pi-${distribution.version}.tgz`;
const target = electivusArchive(process.argv.slice(2));
const archive = join(target.output, filename);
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
		env: {
			...env,
			npm_config_offline: process.env.npm_config_offline,
			npm_config_cache: process.env.npm_config_cache,
		},
	});

	const pkg = join(prefix, windows ? "" : "lib", "node_modules/@electivus/pi");
	const read = (file) => readFileSync(join(pkg, file), "utf8");
	const manifest = JSON.parse(read("package.json"));
	assert.equal(manifest.name, "@electivus/pi");
	assert.equal(manifest.version, distribution.version);
	assert.deepEqual(manifest, target.manifest);
	assert.deepEqual(manifest.bin, { "electivus-pi": "dist/bundle/cli.js" });
	assert.equal(manifest.scripts, undefined);
	assert.equal(manifest.homepage, "https://github.com/Electivus/electivus-pi");
	assert.equal(manifest.repository.url, `git+${manifest.homepage}.git`);
	assert.equal(manifest.bugs.url, `${manifest.homepage}/issues`);
	assert.equal(manifest.piConfig.fork.upstreamCommit, distribution.upstreamCommit);
	assert.equal(read("LICENSE"), readFileSync(join(root, "LICENSE"), "utf8"));
	const notices = read("THIRD_PARTY_NOTICES.txt");
	assert.ok(
		notices.includes(`https-proxy-agent ${aiPackage.dependencies["https-proxy-agent"]} (`),
		"Missing the AI workspace's https-proxy-agent. Run a complete npm ci --ignore-scripts.",
	);
	const dataUriReadme = readFileSync(join(root, "node_modules/data-uri-to-buffer/README.md"), "utf8");
	const license = dataUriReadme.split("License\n-------\n\n")[1].split("\n\n[rfc]:")[0];
	assert.match(license, /Copyright \(c\) 2014 Nathan Rajlich/);
	assert.ok(
		notices.includes(`data-uri-to-buffer 4.0.1 (MIT)\n\n${license}`),
		"Missing data-uri-to-buffer MIT license",
	);
	assert.match(notices, /standardwebhooks 1\.1\.1 \(MIT\)\s+The MIT License\s+Copyright \(c\) 2023 Svix/);
	assert.match(notices, /proxy-agent-negotiate 1\.1\.0 \(MIT\)\s+Author: Nathan Rajlich/);
	for (const file of [
		"mcp/THIRD_PARTY_NOTICES/modelcontextprotocol-typescript-sdk.txt",
		"schema/THIRD_PARTY_NOTICES/typebox-LICENSE",
	]) {
		assert.equal(read(file), readFileSync(join(root, "packages", file), "utf8"));
	}
	const notice = "Electivus Pi — unofficial fork of earendil-works/pi";
	assert.ok(read("README.md").startsWith(`# ${notice}`));
	for (const page of ["docs/quickstart.md", "docs/termux.md", "docs/containerization.md", "examples/README.md"]) {
		assert.ok(read(page).startsWith(`> **${notice}.**`), page);
	}
	const examples = "examples/extensions";
	const resources = globSync(["dynamic-resources/*.md", "subagent/{agents,prompts}/*.md"], {
		cwd: join(root, "packages/coding-agent", examples),
	});
	assert.equal(resources.length, 9);
	for (const file of resources) {
		assert.equal(
			read(join(examples, file)),
			readFileSync(join(root, "packages/coding-agent", examples, file), "utf8"),
			file,
		);
	}

	const launcher = join(bin, windows ? "electivus-pi.cmd" : "electivus-pi");
	assert.ok(existsSync(launcher));
	const entry = join(pkg, manifest.bin["electivus-pi"]);
	execFileSync(process.execPath, [join(root, "scripts/smoke-test-codemode-binary.mjs"), entry], {
		cwd: work,
		env,
		stdio: "inherit",
	});

	// The CLI installs undici's fetch at startup, so keep the capture in place across assignments.
	writeFileSync(
		join(work, "no-network.cjs"),
		`async function capture(input, init) {
	const request = new Request(input, init);
	const url = new URL(request.url);
	if (!process.env.ANTHROPIC_API_KEY || url.origin !== "https://pi.dev" || url.pathname !== "/api/models/providers/anthropic") process.exit(99);
	require("node:fs").writeFileSync("catalog.json", JSON.stringify({ url, userAgent: request.headers.get("user-agent") }));
	return Response.json([]);
}
Object.defineProperty(globalThis, "fetch", { get: () => capture, set() {} });
`,
	);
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
	function run(args, { expected = 0, input, env = cliEnv } = {}) {
		const result = spawnSync(windows ? process.execPath : launcher, windows ? [entry, ...args] : args, {
			cwd: work,
			env,
			input,
			encoding: "utf8",
			timeout: 30_000,
		});
		if (result.error) throw result.error;
		assert.equal(result.status, expected, `${args.join(" ")}: ${result.stderr}`);
		return result;
	}

	const banner = `${notice} v${agentPackage.version} (distribution v${manifest.version}, ${manifest.homepage})`;
	assert.equal(run(["--version"]).stdout.trim(), banner);
	for (const args of [["--help"], ["install", "--help"], ["update", "--help"]]) {
		const help = run([...args, "--offline"]).stdout;
		assert.ok(help.startsWith(banner));
		assert.doesNotMatch(help, /PI_SELF_UPDATE_COMMAND|pi\.dev\/install|~\/\.pi\//);
	}
	for (const args of [[], ["pi"], ["self"], ["--self", "--force"], ["--all"]]) {
		assert.match(run(["update", ...args], { expected: 1 }).stderr, /CLI self-update is disabled/);
	}
	run(["update", "--models"], { env: { ...cliEnv, ANTHROPIC_API_KEY: "local-fixture" } });
	const { url, userAgent } = JSON.parse(readFileSync(join(work, "catalog.json"), "utf8"));
	const request = parseModelCatalogRequest(url, userAgent);
	const { upstreamVersion } = manifest.piConfig.fork;
	assert.equal(upstreamVersion, agentPackage.version);
	const index = {
		schemaVersion: 1,
		defaultRevision: "future",
		catalogs: [
			{ minimumPiVersion: upstreamVersion, revision: "compatible" },
			{ minimumPiVersion: `${Number.parseInt(upstreamVersion, 10) + 1}.0.0`, revision: "future" },
		],
	};
	assert.equal(selectModelCatalog(index, request.piVersion)?.revision, "compatible");
	assert.deepEqual(request, { kind: "catalog", representation: "typed", piVersion: upstreamVersion });
	assert.equal(new URL(url).searchParams.get("pi-version"), upstreamVersion);
	assert.equal(userAgent, `electivus-pi/${manifest.version}`);

	cliEnv.PI_OFFLINE = "1";
	assert.match(run(["update", "--extensions"]).stdout, /Skipped package updates/);
	const extension = join(pkg, examples, "dynamic-resources/index.ts");
	const rpc = run(["--mode", "rpc", "--no-session", "-e", extension], { input: '{"type":"get_commands"}\n' });
	const commands = JSON.parse(rpc.stdout).data.commands;
	assert.equal(
		commands.find((c) => c.name === "dynamic")?.description,
		"Example prompt template loaded from resources_discover",
	);
	assert.equal(
		commands.find((c) => c.name === "skill:dynamic-resources")?.description,
		"Example skill loaded from resources_discover",
	);

	writeFileSync(
		join(work, "clash.ts"),
		'export default pi => pi.registerCommand("mcp", { description: "Test", handler: async () => {} });',
	);
	const clash = run(["-e", "./clash.ts", "--list-models"]);
	assert.match(clash.stderr, /run `electivus-pi config`/);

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
	assert.equal(answer.stdout.trim(), `Electivus Pi using ${agent}`);
	const events = run(["--mode", "json", "--no-session", "--model", "local-smoke/echo", "-p", "hello"]);
	assert.ok(
		events.stdout
			.trim()
			.split("\n")
			.map((line) => JSON.parse(line))
			.some((event) => event.type === "agent_end"),
	);
	assert.ok(readdirSync(join(agent, "sessions"), { recursive: true }).some((file) => file.endsWith(".jsonl")));
	assert.deepEqual(readdirSync(official), ["package.json"]);
	assert.equal(readFileSync(previous, "utf8"), "official stand-in\n");
	console.log(
		`Verified ${filename} on ${process.platform}/${process.arch}, Node ${process.version}: install, notices, identity, catalog, updates, resources, extension and isolated session.`,
	);
} finally {
	rmSync(work, { recursive: true, force: true });
}
