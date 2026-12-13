import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..");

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
