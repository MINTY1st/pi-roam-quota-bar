// Claude's own usage answer, on real credential files in a temporary home and a fake `fetch`: which files are read, what
// is asked, what each answer becomes, and when it is asked again. Nothing reaches the network.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it, mock } from "node:test";
import { claudeOAuthProbe } from "../src/server/claude-oauth.server.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const MINUTE = 60_000;
const TOKEN = "PLANTED-SECRET-TOKEN";
const USAGE = {
	five_hour: { utilization: 25, resets_at: "2026-12-22T13:00:00Z" },
	limits: [{ kind: "weekly_scoped", percent: 40, scope: { model: { display_name: "Opus" } } }],
	account: "PLANTED",
};

let home: string;
let folder: string;
let path: string;
beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), "quota-bar-claude-"));
	folder = join(home, ".claude");
	path = join(folder, ".credentials.json");
	await mkdir(folder);
	await chmod(folder, 0o755);
	await put(credentials());
});
afterEach(async () => {
	mock.restoreAll();
	await rm(home, { recursive: true, force: true });
});

function credentials(more: object = {}) {
	return { claudeAiOauth: { accessToken: TOKEN, refreshToken: "PLANTED", expiresAt: NOW + MINUTE, ...more } };
}

/** Writes the credentials file with exactly this mode, whatever the umask. */
async function put(content: unknown, mode = 0o600): Promise<void> {
	await writeFile(path, typeof content === "string" ? content : JSON.stringify(content));
	await chmod(path, mode);
}

type Request = { readonly url: string; readonly options: RequestInit };
type Answer = (signal: AbortSignal) => Response | Promise<Response>;

const usage = () => Response.json(USAGE, { headers: { "x-planted": "PLANTED" } });

/** The probe in the test's home, on a fake `fetch` that `answer` answers and a clock the test moves. */
function fixture(answer: Answer = usage) {
	const requests: Request[] = [];
	const clock = { now: NOW };
	const probe = claudeOAuthProbe(
		{ home, user: "tester" },
		{
			fetch: async (url, options = {}) => {
				requests.push({ url: String(url), options });
				assert.ok(options.signal);
				return answer(options.signal);
			},
			now: () => clock.now,
		},
	);
	return { probe, requests, clock, refresh: () => probe.refresh(new AbortController().signal) };
}

/** What one refresh came to: `found`, or the reason; and how many requests it made. */
async function resultOf(answer?: Answer): Promise<readonly [string, number]> {
	const { probe, requests, refresh } = fixture(answer);
	await refresh();
	const read = probe.latest();
	assert.ok(!JSON.stringify(read).includes("PLANTED"));
	return [read.kind === "failed" ? read.reason : read.kind, requests.length];
}

it("T060 reads the credentials only its owner can, in a folder only its owner can change", async () => {
	for (const mode of [0o755, 0o700]) {
		await chmod(folder, mode);
		assert.deepEqual(await resultOf(), ["found", 1], mode.toString(8));
	}
	for (const mode of [0o775, 0o777, 0o720]) {
		await chmod(folder, mode);
		assert.deepEqual(await resultOf(), ["unsafe-permissions", 0], mode.toString(8));
	}
	await chmod(folder, 0o755);
	for (const mode of [0o644, 0o640, 0o666]) {
		await chmod(path, mode);
		assert.deepEqual(await resultOf(), ["unsafe-permissions", 0], mode.toString(8));
	}
});

it("T060 refuses a folder or a file that is a link, and one that is no plain file", async () => {
	const elsewhere = join(home, "elsewhere");
	await rename(folder, elsewhere);
	await symlink(elsewhere, folder);
	assert.deepEqual(await resultOf(), ["unsafe-permissions", 0], "a linked folder");
	await rm(folder);
	await rename(elsewhere, folder);
	await rename(path, elsewhere);
	await symlink(elsewhere, path);
	assert.deepEqual(await resultOf(), ["unsafe-permissions", 0], "a linked file");
	await rm(path);
	await mkdir(path, { mode: 0o700 });
	assert.deepEqual(await resultOf(), ["unsafe-permissions", 0], "a folder in the file's place");
});

it("T060 refuses a file past 64 KiB, broken JSON, and one without a usable token", async () => {
	const text = JSON.stringify(credentials());
	await put(text.padEnd(64 * 1024, " "));
	assert.deepEqual(await resultOf(), ["found", 1], "right at the limit");
	await put(text.padEnd(64 * 1024 + 1, " "));
	assert.deepEqual(await resultOf(), ["too-large", 0]);
	for (const content of ["{ PLANTED", "", "[]", "null", '"PLANTED"']) {
		await put(content);
		assert.deepEqual(await resultOf(), ["invalid-file", 0], content);
	}
	const tokens = [undefined, null, 5, "", "  ", "PLANTED\n", "PLANTED\r\nx: y", "PLANTED\u007f", "x".repeat(8193)];
	for (const content of [
		{},
		{ claudeAiOauth: "PLANTED" },
		...tokens.map((accessToken) => credentials({ accessToken })),
	]) {
		await put(content);
		assert.deepEqual(await resultOf(), ["not-signed-in", 0], JSON.stringify(content).slice(0, 80));
	}
	await rm(path);
	assert.deepEqual(await resultOf(), ["not-signed-in", 0], "no file");
	await rm(folder, { recursive: true });
	assert.deepEqual(await resultOf(), ["not-signed-in", 0], "no folder");
});

it("T061 asks nothing with expired credentials and leaves their file as it was", async () => {
	for (const expiresAt of [NOW, NOW - 1, 0]) {
		await put(credentials({ expiresAt }));
		const before = [await readFile(path, "utf8"), (await stat(path)).mtimeMs, await readdir(folder)];
		assert.deepEqual(await resultOf(), ["credentials-expired", 0], String(expiresAt));
		assert.deepEqual([await readFile(path, "utf8"), (await stat(path)).mtimeMs, await readdir(folder)], before);
	}
	for (const expiresAt of [NOW + 1, undefined, null]) {
		await put(credentials({ expiresAt }));
		assert.deepEqual(await resultOf(), ["found", 1], String(expiresAt));
	}
});

it("T062 asks the one address with the three headers, and keeps only the windows of the answer", async () => {
	const said = (["log", "info", "warn", "error", "debug"] as const).map((name) => mock.method(console, name));
	const { probe, requests, refresh } = fixture();
	await refresh();
	const [request] = requests;
	assert.ok(request !== undefined && requests.length === 1);
	assert.equal(request.url, "https://api.anthropic.com/api/oauth/usage");
	const { signal, ...options } = request.options;
	assert.ok(signal instanceof AbortSignal);
	assert.deepEqual(options, {
		method: "GET",
		redirect: "error",
		headers: {
			Authorization: `Bearer ${TOKEN}`,
			"anthropic-beta": "oauth-2025-04-20",
			Accept: "application/json",
		},
	});
	assert.deepEqual(probe.latest(), {
		kind: "found",
		candidate: {
			source: "claude-oauth",
			observedAtMs: NOW,
			windows: [
				{ kind: "5h", remaining: 75, resetsAtMs: NOW + 60 * MINUTE, active: true },
				{ kind: "wk-opus", remaining: 60, resetsAtMs: null, active: true },
			],
		},
	});
	assert.deepEqual(
		said.map((spy) => spy.mock.callCount()),
		[0, 0, 0, 0, 0],
	);
});

it("T063 turns every failed answer into a closed reason, and drops its body unread", async () => {
	const statuses = [
		[401, "not-signed-in"],
		[403, "not-signed-in"],
		[404, "request-failed"],
		[429, "request-failed"],
		[500, "request-failed"],
	] as const;
	for (const [status, reason] of statuses) {
		let cancelled = false;
		const cancel = () => {
			cancelled = true;
		};
		const body = new ReadableStream({ cancel });
		assert.deepEqual(await resultOf(() => new Response(body, { status })), [reason, 1], String(status));
		assert.ok(cancelled, String(status));
	}
	for (const error of [
		new TypeError("fetch failed: PLANTED"),
		new TypeError("unexpected redirect PLANTED"),
		"PLANTED",
	]) {
		assert.deepEqual(await resultOf(() => Promise.reject(error)), ["request-failed", 1]);
	}
	for (const text of ["{ PLANTED", "", "[]", "{}", '{"five_hour":{"utilization":101}}', '{"limits":"PLANTED"}']) {
		assert.deepEqual(await resultOf(() => new Response(text)), ["parse-error", 1], text);
	}
});

it("T063 refuses an answer past 256 KiB, by its stated length or as it comes", async () => {
	const limit = 256 * 1024;
	const text = JSON.stringify(USAGE);
	assert.deepEqual(await resultOf(() => new Response(text.padEnd(limit, " "))), ["found", 1], "right at the limit");
	assert.deepEqual(await resultOf(() => new Response(text.padEnd(limit + 1, " "))), ["too-large", 1]);
	const stated = { headers: { "content-length": String(limit + 1) } };
	assert.deepEqual(await resultOf(() => new Response(text, stated)), ["too-large", 1], "stated");
	let chunks = 0;
	const endless = new ReadableStream({
		pull: (controller) => {
			chunks += 1;
			assert.ok(chunks < 100, "read on past the limit");
			controller.enqueue(new Uint8Array(64 * 1024));
		},
	});
	assert.deepEqual(await resultOf(() => new Response(endless)), ["too-large", 1], "endless");
});

/** An answer that never comes, unless its signal ends it. */
const never: Answer = (signal) =>
	new Promise((_resolve, reject) => {
		signal.addEventListener("abort", () => reject(signal.reason));
	});

/** An answer whose body never ends, unless its signal ends it. */
const unfinished: Answer = (signal) =>
	new Response(
		new ReadableStream({
			start: (controller) => signal.addEventListener("abort", () => controller.error(signal.reason)),
		}),
	);

it("T063 gives up after ten seconds, before or within the answer", async () => {
	const timeout = mock.method(AbortSignal, "timeout", () => AbortSignal.abort(new DOMException("", "TimeoutError")));
	const aborted: Answer = (signal) => Promise.reject(signal.reason);
	assert.deepEqual(await resultOf(aborted), ["timeout", 1]);
	assert.deepEqual(timeout.mock.calls[0]?.arguments, [10_000]);
	const late = new AbortController();
	timeout.mock.mockImplementation(() => late.signal);
	const waiting = resultOf(unfinished);
	setTimeout(() => late.abort(new DOMException("PLANTED", "TimeoutError")), 20);
	assert.deepEqual(await waiting, ["timeout", 1]);
});

it("T063 keeps the last answer when its caller stops it, and does nothing once stopped", async () => {
	for (const pendingAnswer of [never, unfinished]) {
		let answer: Answer = usage;
		const { probe, requests, clock, refresh } = fixture((signal) => answer(signal));
		await refresh();
		const before = probe.latest();
		assert.equal(before.kind, "found");
		clock.now += 5 * MINUTE;
		await put(credentials({ expiresAt: undefined }));
		answer = pendingAnswer;
		const stop = new AbortController();
		const stopped = probe.refresh(stop.signal);
		while (requests.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
		stop.abort();
		await stopped;
		assert.equal(probe.latest(), before);
		await probe.refresh(AbortSignal.abort());
		assert.equal(requests.length, 2);
		await put(credentials());
	}
	await rm(folder, { recursive: true });
	const { probe, requests, refresh } = fixture();
	await probe.refresh(AbortSignal.abort());
	assert.deepEqual([probe.latest(), requests.length], [{ kind: "pending" }, 0], "no file was looked for");
	await refresh();
	assert.equal(probe.latest().kind, "failed");
});

it("T064 keeps an answer for five minutes and joins calls made while one runs", async () => {
	const { requests, clock, refresh } = fixture();
	await Promise.all([refresh(), refresh(), refresh()]);
	assert.equal(requests.length, 1);
	clock.now += 5 * MINUTE - 1;
	await put(credentials({ expiresAt: undefined }));
	await refresh();
	assert.equal(requests.length, 1);
	clock.now += 1;
	await refresh();
	assert.equal(requests.length, 2);
});

it("T064 waits longer after each failed request in a row, and starts over after an answer", async () => {
	await put(credentials({ expiresAt: undefined }));
	const failures: readonly Answer[] = [
		() => new Response(null, { status: 429 }),
		() => new Response("broken"),
		() => Promise.reject(new TypeError("fetch failed")),
	];
	for (const failed of failures) {
		let answer = failed;
		const { probe, requests, clock, refresh } = fixture((signal) => answer(signal));
		/** Checks that the next request is `minutes` after the last one, then lets it out. */
		const asksAfter = async (minutes: number) => {
			const before = requests.length;
			clock.now += minutes * MINUTE - 1;
			await refresh();
			assert.equal(requests.length, before, `not before ${minutes} min`);
			clock.now += 1;
			await refresh();
			assert.equal(requests.length, before + 1, `after ${minutes} min`);
		};
		await refresh();
		for (const minutes of [1, 2, 4, 5]) await asksAfter(minutes);
		answer = usage;
		await asksAfter(5);
		assert.equal(probe.latest().kind, "found");
		answer = failed;
		await asksAfter(5);
		await asksAfter(1);
	}
});

it("T064 looks again only after five minutes at what someone else must put right", async () => {
	const broken: readonly (readonly [string, () => Promise<void>])[] = [
		["not-signed-in", () => put({})],
		["credentials-expired", () => put(credentials({ expiresAt: NOW }))],
		["unsafe-permissions", () => put(credentials(), 0o644)],
		["invalid-file", () => put("broken")],
	];
	for (const [reason, breakFile] of broken) {
		await breakFile();
		const { probe, requests, clock, refresh } = fixture();
		await refresh();
		const read = probe.latest();
		assert.equal(read.kind === "failed" && read.reason, reason);
		await put(credentials({ expiresAt: undefined }));
		clock.now += 5 * MINUTE - 1;
		await refresh();
		assert.equal(requests.length, 0, reason);
		clock.now += 1;
		await refresh();
		assert.equal(requests.length, 1, reason);
	}
});
