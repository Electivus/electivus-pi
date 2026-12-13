import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";
import distribution from "../electivus/distribution.json" with { type: "json" };
import { writeArchiveChecksum } from "./pack-electivus.mjs";

const root = join(import.meta.dirname, "..");
const packed = { name: distribution.name, filename: `electivus-pi-${distribution.version}.tgz` };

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
		for (const job of Object.values(workflow.jobs)) {
			assert.notEqual(job.permissions?.["id-token"], "write", file);
			assert.doesNotMatch(job.environment?.name ?? job.environment ?? "", /release|publish|upload/, file);
			for (const step of job.steps ?? []) {
				assert.doesNotMatch(step.run ?? "", /gh release |npm publish|git push .*stable|scripts\/publish[.-]/, file);
			}
		}
	}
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
