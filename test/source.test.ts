// The state files on a real disk: what is read, and every way a file or its folder is refused.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { readStateFiles } from "../src/server/source.server.ts";

let root: string;
let directory: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "quota-bar-source-"));
	directory = join(root, "state");
	await mkdir(directory, { mode: 0o700 });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const CLAUDE = { v: 1, observedAt: 5, limits: {} };
const SNAPSHOT = { v: 1, providers: {} };

/** Writes a file of the state folder with exactly this mode, whatever the umask. */
async function put(name: string, content: unknown, mode = 0o600): Promise<string> {
	const path = join(directory, name);
	await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
	await chmod(path, mode);
	return path;
}

it("T018 reads both files when only their owner can", async () => {
	await put("claude-code.json", CLAUDE);
	await put("snapshot.json", SNAPSHOT);
	assert.deepEqual(await readStateFiles(directory), {
		claudeState: { kind: "found", data: CLAUDE },
		snapshot: { kind: "found", data: SNAPSHOT },
	});
});

const MISSING = { kind: "missing" };

it("T019 finds a missing folder or file missing, without throwing", async () => {
	const nowhere = await readStateFiles(join(root, "nowhere")).catch((error: unknown) => ({ thrown: String(error) }));
	assert.deepEqual(nowhere, { claudeState: MISSING, snapshot: MISSING });
	await put("snapshot.json", SNAPSHOT);
	const files = await readStateFiles(directory).catch((error: unknown) => ({ thrown: String(error) }));
	assert.deepEqual(files, { claudeState: MISSING, snapshot: { kind: "found", data: SNAPSHOT } });
});

const UNSAFE = { kind: "failed", reason: "unsafe-permissions" };

it("T020 refuses a folder that is a link or that others can enter", async () => {
	await put("claude-code.json", CLAUDE);
	await put("snapshot.json", SNAPSHOT);
	const refused = { claudeState: UNSAFE, snapshot: UNSAFE };
	const link = join(root, "link");
	await symlink(directory, link);
	assert.deepEqual(await readStateFiles(link), refused);
	for (const mode of [0o755, 0o777, 0o710]) {
		await chmod(directory, mode);
		assert.deepEqual(await readStateFiles(directory), refused, mode.toString(8));
	}
});

it("T021 refuses a file that is a link, whatever it names", async () => {
	const elsewhere = join(root, "elsewhere.json");
	await writeFile(elsewhere, JSON.stringify(SNAPSHOT), { mode: 0o600 });
	await symlink(elsewhere, join(directory, "snapshot.json"));
	assert.deepEqual((await readStateFiles(directory)).snapshot, UNSAFE);
});

it("T022 refuses a file that others can read or write, and one that is no plain file", async () => {
	for (const mode of [0o644, 0o666, 0o640]) {
		await put("claude-code.json", CLAUDE, mode);
		assert.deepEqual((await readStateFiles(directory)).claudeState, UNSAFE, mode.toString(8));
	}
	await mkdir(join(directory, "snapshot.json"), { mode: 0o700 });
	assert.deepEqual((await readStateFiles(directory)).snapshot, UNSAFE);
});

it("T023 refuses a file past its limit and reads one right at it", async () => {
	const sized = (value: object, bytes: number) => JSON.stringify(value).padEnd(bytes, " ");
	await put("claude-code.json", sized(CLAUDE, 64 * 1024));
	await put("snapshot.json", sized(SNAPSHOT, 256 * 1024));
	const atLimit = await readStateFiles(directory);
	assert.deepEqual([atLimit.claudeState.kind, atLimit.snapshot.kind], ["found", "found"]);
	await put("claude-code.json", sized(CLAUDE, 64 * 1024 + 1));
	await put("snapshot.json", sized(SNAPSHOT, 256 * 1024 + 1));
	const tooLarge = { kind: "failed", reason: "too-large" };
	assert.deepEqual(await readStateFiles(directory), { claudeState: tooLarge, snapshot: tooLarge });
});

it("T024 sets broken JSON, unknown versions and lists aside, and drops prototype keys", async () => {
	const invalid = { kind: "failed", reason: "invalid-file" };
	for (const content of ["{ broken", "", "[]", "null", '"text"', "{}", '{"v":2,"providers":{}}']) {
		await put("snapshot.json", content);
		assert.deepEqual((await readStateFiles(directory)).snapshot, invalid, content);
	}
	const planted = '{"v":1,"providers":{"__proto__":{"status":"ok"},"constructor":1,"prototype":2,"gemini-app":3}}';
	await put("snapshot.json", planted);
	const { snapshot } = await readStateFiles(directory);
	assert.ok(snapshot.kind === "found");
	assert.equal(JSON.stringify(snapshot.data), '{"v":1,"providers":{"gemini-app":3}}');
	assert.equal(Object.hasOwn(Object.prototype, "status"), false);
});

it("T025 gives the time in the file, never the file's own", async () => {
	const path = await put("claude-code.json", { ...CLAUDE, observedAt: 1000 });
	const now = new Date();
	await utimes(path, now, now);
	const { claudeState } = await readStateFiles(directory);
	assert.deepEqual(claudeState, { kind: "found", data: { ...CLAUDE, observedAt: 1000 } });
});
