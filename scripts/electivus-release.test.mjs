import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import distribution from "../electivus/distribution.json" with { type: "json" };
import { electivusArchive, writeArchiveChecksum } from "./pack-electivus.mjs";

const root = join(import.meta.dirname, "..");
const workflowFile = "publish-electivus-pi.yml";
const workflow = parse(readFileSync(join(root, ".github/workflows", workflowFile), "utf8"));
const packed = { name: distribution.name, filename: `electivus-pi-${distribution.version}.tgz` };

test("only an explicit preview of the fork version can produce a separate public archive", () => {
	const local = electivusArchive([]);
	assert.equal(local.manifest.private, true);
	const preview = electivusArchive(["--preview", distribution.version]);
	assert.notEqual(preview.output, local.output);
	assert.equal(preview.manifest.private, undefined);
	assert.deepEqual({ ...preview.manifest, private: true }, local.manifest);
	assert.equal(preview.manifest.name, "@electivus/pi");
	assert.equal(preview.manifest.version, distribution.version);
	assert.equal(preview.manifest.repository.url, "git+https://github.com/Electivus/electivus-pi.git");
	for (const args of [
		["--preview"],
		["--preview", "1.10.0"],
		["--preview", `${distribution.version}\nother=value`],
		["--preview", distribution.version, "--workspace=packages/ai"],
		["--publish", distribution.version],
	]) {
		assert.throws(() => electivusArchive(args), /Expected --preview/);
	}
});

for (const [format, result] of [
	["npm 10/11 array", [packed]],
	["npm 12 package map", { other: { name: "other", filename: "other.tgz" }, [packed.name]: packed }],
]) {
	test(`checksums the Electivus archive from an ${format}`, (t) => {
		const directory = mkdtempSync(join(tmpdir(), "electivus-pack-"));
		t.after(() => rmSync(directory, { recursive: true, force: true }));
		const archive = join(directory, packed.filename);
		const bytes = Buffer.from([0x1f, 0x8b, 0x00, 0xff]);
		writeFileSync(archive, bytes);
		writeArchiveChecksum(directory, result);
		const digest = createHash("sha256").update(bytes).digest("hex");
		assert.equal(readFileSync(`${archive}.sha256`, "utf8"), `${digest}  ${packed.filename}\n`);
	});
}

test("inherited tag, release and deployment workflows are not active in the fork", () => {
	const directory = join(root, ".github/workflows");
	for (const file of readdirSync(directory).filter((name) => /\.ya?ml$/.test(name))) {
		const workflow = parse(readFileSync(join(directory, file), "utf8"));
		assert.equal(workflow.on.push?.tags, undefined, file);
		assert.notEqual(workflow.permissions?.["id-token"], "write", file);
		for (const [id, job] of Object.entries(workflow.jobs)) {
			if (file !== workflowFile || id !== "stage") assert.notEqual(job.permissions?.["id-token"], "write", file);
			assert.doesNotMatch(job.environment?.name ?? job.environment ?? "", /release|publish|upload/, file);
			for (const step of job.steps ?? []) {
				if (file !== workflowFile) assert.doesNotMatch(step.run ?? "", /npm stage/, file);
				assert.doesNotMatch(step.run ?? "", /gh release |npm publish|git push .*stable|scripts\/publish[.-]/, file);
			}
		}
	}
});

test("only a manual dispatch of the fork's main can stage the checked preview once", () => {
	assert.deepEqual(Object.keys(workflow.on), ["workflow_dispatch"]);
	const { version, stage } = workflow.on.workflow_dispatch.inputs;
	assert.equal(version.required, true);
	assert.equal(version.type, "string");
	assert.equal(stage.type, "boolean");
	assert.equal(stage.default, false);
	assert.deepEqual(workflow.permissions, {});
	assert.equal(workflow.concurrency["cancel-in-progress"], false);
	assert.deepEqual(Object.keys(workflow.jobs), ["build", "stage"]);
	const { build, stage: upload } = workflow.jobs;
	assert.equal(
		build.if,
		"github.event_name == 'workflow_dispatch' && github.repository_id == '1495124247' && " +
			"github.repository == 'Electivus/electivus-pi' && github.ref == 'refs/heads/main' && github.run_attempt == '1'",
	);
	assert.deepEqual(build.permissions, { contents: "read" });
	assert.equal(build.steps[0].with["persist-credentials"], false);
	assert.equal(upload.needs, "build");
	assert.equal(upload.if, "inputs.stage && github.run_attempt == '1'");
	assert.equal(upload.environment, "npm");
	assert.deepEqual(upload.permissions, { "id-token": "write" });
	for (const job of [build, upload]) {
		assert.equal(job["runs-on"], "ubuntu-24.04");
		for (const step of job.steps) {
			if (step.uses) assert.match(step.uses, /^actions\/[\w-]+@[a-f0-9]{40}$/);
			assert.doesNotMatch(step.run ?? "", /\$\{\{|NODE_AUTH_TOKEN|NPM_TOKEN|npm dist-tag/);
		}
	}
	const [, source, setup, preview, artifact] = build.steps;
	assert.equal(source.env.EXPECTED_VERSION, "${{ inputs.version }}");
	assert.equal(preview.env.EXPECTED_VERSION, "${{ inputs.version }}");
	assert.match(preview.run, /npm ci --ignore-scripts/);
	assert.match(preview.run, /sha256sum -c -\nnode packages\/ai\/scripts\/hydrate-model-catalog/);
	assert.match(preview.run, /npm run check:electivus -- --preview "\$EXPECTED_VERSION"/);
	assert.deepEqual(setup.with, { "node-version": "26.13.1", "package-manager-cache": false });
	assert.match(artifact.uses, /^actions\/upload-artifact@/);
	assert.equal(artifact.with.path, "${{ runner.temp }}/electivus-pi-${{ steps.preview.outputs.version }}.tgz");
	assert.equal(artifact.with["if-no-files-found"], "error");
	assert.deepEqual(upload.steps[0], setup);
	assert.match(upload.steps[1].uses, /^actions\/download-artifact@/);
	assert.deepEqual(upload.steps[1].with, { name: artifact.with.name, path: "${{ runner.temp }}/preview" });
	assert.deepEqual(upload.env, {
		VERSION: "${{ needs.build.outputs.version }}",
		SHA512: "${{ needs.build.outputs.sha512 }}",
		NPM_CONFIG_USERCONFIG: "/dev/null",
	});
	assert.equal(upload.steps.length, 4);
	const flags = "--access public --tag preview --registry=https://registry.npmjs.org/ --provenance --ignore-scripts";
	assert.deepEqual(preview.run.split("\n").filter((line) => line.includes("npm stage")), [
		`npm stage publish "$archive" --dry-run --offline ${flags}`,
	]);
	assert.equal(
		upload.steps[3].run.trim(),
		`test "$(npm --version)" = 11.20.0\nnpm stage publish "$RUNNER_TEMP/preview/electivus-pi-$VERSION.tgz" ${flags}`,
	);
});

function runGuard(step, env) {
	assert.doesNotMatch(step.run, /\bnpm\b/);
	return spawnSync("bash", ["-eo", "pipefail", "-c", step.run], {
		cwd: root,
		env: { PATH: process.env.PATH, ...env },
		encoding: "utf8",
	});
}

test("the dispatch guard compares the exact workflow ref, checkout and fork version", () => {
	const env = {
		GITHUB_WORKFLOW_REF: `Electivus/electivus-pi/.github/workflows/${workflowFile}@refs/heads/main`,
		GITHUB_SHA: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
		EXPECTED_VERSION: distribution.version,
	};
	const guard = workflow.jobs.build.steps[1];
	const accepted = runGuard(guard, env);
	assert.equal(accepted.status, 0, accepted.stderr);
	for (const change of [
		{ GITHUB_WORKFLOW_REF: env.GITHUB_WORKFLOW_REF.replace("/main", "/Main") },
		{ GITHUB_WORKFLOW_REF: env.GITHUB_WORKFLOW_REF.replace("Electivus/", "other/") },
		{ GITHUB_SHA: "wrong" },
		{ EXPECTED_VERSION: "1.10.0" },
	]) {
		assert.notEqual(runGuard(guard, { ...env, ...change }).status, 0);
	}
});

test("the stage job rejects different bytes and mismatched or redirecting manifests", (t) => {
	const work = mkdtempSync(join(tmpdir(), "electivus-stage-"));
	t.after(() => rmSync(work, { recursive: true, force: true }));
	mkdirSync(join(work, "preview"));
	mkdirSync(join(work, "package"));
	const archive = join(work, "preview", packed.filename);
	const { manifest } = electivusArchive(["--preview", distribution.version]);
	function verify(change, digest) {
		writeFileSync(join(work, "package/package.json"), JSON.stringify({ ...manifest, ...change }));
		execFileSync("tar", ["-czf", archive, "package/package.json"], { cwd: work });
		return runGuard(workflow.jobs.stage.steps[2], {
			RUNNER_TEMP: work,
			VERSION: distribution.version,
			SHA512: digest ?? createHash("sha512").update(readFileSync(archive)).digest("hex"),
		});
	}
	const accepted = verify({});
	assert.equal(accepted.status, 0, accepted.stderr);
	assert.notEqual(verify({}, "0".repeat(128)).status, 0);
	for (const change of [
		{ name: "@earendil-works/pi-coding-agent" },
		{ version: "1.10.0" },
		{ private: true },
		{ repository: { type: "git", url: "git+https://github.com/earendil-works/pi.git" } },
		{ bin: { pi: "dist/bundle/cli.js" } },
		{ scripts: { prepublishOnly: "false" } },
		{ publishConfig: { registry: "https://example.invalid" } },
		{ tag: "latest" },
	]) {
		assert.notEqual(verify(change).status, 0);
	}
	writeFileSync(join(work, "preview/.npmrc"), "");
	assert.notEqual(verify({}).status, 0);
});

test("the upstream publish dry run stops at the fork boundary, before packing or looking up names", () => {
	const result = spawnSync(process.execPath, ["scripts/publish.mjs", "--dry-run"], {
		cwd: root,
		env: { GITHUB_REPOSITORY: "Electivus/electivus-pi", PATH: "" },
		encoding: "utf8",
	});
	assert.equal(result.status, 1);
	assert.match(result.stderr, /Upstream releases are disabled/);
	assert.equal(result.stdout, "");
});
