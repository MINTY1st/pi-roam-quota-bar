// What may be published: the rules on their own, then the script on a real repository with a remote of its own.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
// @ts-expect-error Release tooling runs directly under Node.
import { validateRelease } from "../scripts/release-guard.mjs";

const VALID = {
	ref: "refs/tags/v0.1.3",
	actor: "owner",
	owner: "owner",
	version: "0.1.3",
	lockVersion: "0.1.3",
	rootVersion: "0.1.3",
	pluginVersion: "0.1.3",
	onMain: true,
};

it("T050 admits the owner's tag of a stable version that every manifest has and main holds", () => {
	assert.doesNotThrow(() => validateRelease(VALID));
});

for (const [label, change, pattern] of [
	["someone else", { actor: "someone-else" }, /owner/],
	["no owner", { owner: "", actor: "" }, /owner/],
	["a commit that isn't on main", { onMain: false }, /main/],
	["another tag", { ref: "refs/tags/v0.1.2" }, /tag/],
	["a branch", { ref: "refs/heads/main" }, /tag/],
	["another version at the lockfile's top", { lockVersion: "0.1.2" }, /lock/],
	["another version in the lockfile's root package", { rootVersion: "0.1.2" }, /lock/],
	["another version in plugin.json", { pluginVersion: "0.1.2" }, /plugin\.json/],
	["no version in plugin.json", { pluginVersion: undefined }, /plugin\.json/],
	["a prerelease", { version: "0.1.3-beta.1", ref: "refs/tags/v0.1.3-beta.1" }, /stable/],
	["a leading zero", { version: "01.1.3", ref: "refs/tags/v01.1.3" }, /stable/],
] as const) {
	it(`T051 refuses ${label}`, () => {
		assert.throws(() => validateRelease({ ...VALID, ...change }), pattern);
	});
}

const GUARD = fileURLToPath(new URL("../scripts/release-guard.mjs", import.meta.url));

it("T052 reads the versions and main from the repository it runs in", async (t: TestContext) => {
	const root = await mkdtemp(join(tmpdir(), "quota-bar-release-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const remote = join(root, "remote.git");
	const clone = join(root, "clone");
	const git = (...words: string[]) =>
		execFileSync("git", ["-c", "user.name=tester", "-c", "user.email=tester@localhost", ...words], {
			cwd: clone,
			stdio: "pipe",
		});
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
	execFileSync("git", ["init", "-q", "-b", "main", clone]);
	const write = (name: string, content: object) => writeFile(join(clone, name), JSON.stringify(content));
	await write("package.json", { version: "0.1.3" });
	await write("package-lock.json", { version: "0.1.3", packages: { "": { version: "0.1.3" } } });
	await write("plugin.json", { version: "0.1.3" });
	git("add", ".");
	git("commit", "-qm", "release");
	git("remote", "add", "origin", remote);
	git("push", "-q", "origin", "main");
	const guard = () => {
		const env = {
			...process.env,
			GITHUB_REF: "refs/tags/v0.1.3",
			GITHUB_ACTOR: "owner",
			GITHUB_REPOSITORY_OWNER: "owner",
		};
		return spawnSync(process.execPath, [GUARD], { cwd: clone, env, encoding: "utf8" });
	};
	const admitted = guard();
	assert.equal(admitted.status, 0, admitted.stderr);

	await write("plugin.json", { version: "0.1.2" });
	assert.match(guard().stderr, /plugin\.json version mismatch/);

	await write("plugin.json", { version: "0.1.3" });
	git("commit", "-q", "--allow-empty", "-m", "not on main");
	assert.match(guard().stderr, /must be on main/);
});
