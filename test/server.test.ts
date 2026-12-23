// The quotas on a real server: who may hold them, what a page gets from the files and the commands, that pages share
// one reading, and that it ends with the last page. `agy` and `codex` are scripts of the test's, first on `PATH`; the
// files are in the test server's own home.
import assert from "node:assert/strict";
import files, { appendFile, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, it, mock } from "node:test";
import { BACKGROUND_CONTEXT as context, type Host, type PiRoamPrincipal, until } from "@earendil-works/pi-roam/v1";
import {
	owner as machineOwner,
	type PagePerson,
	person,
	refused,
	type TestServer,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type QuotaSnapshotView, QuotaView } from "../src/own.ts";
import { pluginCopy } from "./plugin-copy.ts";

const MINUTE = 60_000;
const REAL_PATH = process.env.PATH;

const AGY_USAGE = JSON.stringify({
	command: {
		data: { groups: [{ name: "Gemini Models", buckets: [{ window: "weekly", remaining_fraction: 0.61 }] }] },
	},
});

/** `agy` and `codex` note each run in the home they are given, and answer. */
const AGY = `
	require("node:fs").appendFileSync(process.env.HOME + "/agy-runs", "run\\n");
	console.log(${JSON.stringify(AGY_USAGE)});
`;
const CODEX = `
	require("node:fs").appendFileSync(process.env.HOME + "/codex-runs", process.pid + "\\n");
	const primary = { usedPercent: 45, windowDurationMins: 300 };
	require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
		const { id } = JSON.parse(line);
		if (id !== undefined) console.log(JSON.stringify({ id, result: { rateLimits: { primary } } }));
	});
`;
/** A Codex that never answers. */
const STUCK_CODEX = `
	require("node:fs").appendFileSync(process.env.HOME + "/codex-runs", process.pid + "\\n");
	setInterval(() => {}, 1000);
`;

/** A state folder the environment names would replace the fixture's. */
delete process.env.PI_QUOTA_BAR_STATE_DIR;

let bin: string;
let plugin: string;
let server: TestServer;
let owner: PagePerson;
/** The minute timers running now, as the server set them. */
const minuteTimers = new Map<unknown, () => void>();

beforeEach(async () => {
	bin = await mkdtemp(join(tmpdir(), "quota-bar-bin-"));
	await command("agy", AGY);
	await command("codex", CODEX);
	process.env.PATH = `${bin}${delimiter}${REAL_PATH}`;
	plugin = await pluginCopy();
	server = await testServer({ plugins: [plugin] }, context);
	owner = await machineOwner(server, context);
	recordMinuteTimers();
});

afterEach(async () => {
	mock.restoreAll();
	syncBuiltinESMExports();
	minuteTimers.clear();
	await server?.close(context);
	process.env.PATH = REAL_PATH;
	for (const folder of [bin, plugin]) await rm(folder, { recursive: true, force: true });
});

function recordMinuteTimers(): void {
	const { setInterval: start, clearInterval: stop } = globalThis;
	mock.method(globalThis, "setInterval", (run: () => void, delayMs?: number, ...rest: unknown[]) => {
		const timer = start(run, delayMs, ...rest);
		if (delayMs === MINUTE) minuteTimers.set(timer, run);
		return timer;
	});
	mock.method(globalThis, "clearInterval", (timer: NodeJS.Timeout) => {
		minuteTimers.delete(timer);
		stop(timer);
	});
}

/** Lets a minute pass for every minute timer. */
function passMinute(): void {
	for (const run of [...minuteTimers.values()]) run();
}

async function command(name: string, script: string): Promise<void> {
	await writeFile(join(bin, name), `#!${process.execPath}\n${script}`);
	await chmod(join(bin, name), 0o755);
}

/** Writes both state files, observed now: Claude's with `claudeUsed` percent used, Gemini App's with 78% left. */
async function writeState(
	claudeUsed: number,
	folder = join(server.home, ".local", "state", "pi-quota-bar"),
): Promise<void> {
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const claude = { v: 1, observedAt: Date.now(), limits: { five_hour: { used: claudeUsed } }, note: "PLANTED" };
	const gemini = {
		status: "ok",
		fetchedAt: Date.now(),
		windows: [{ kind: "5h", remainingPercent: 78 }],
		email: "PLANTED",
	};
	const states = { "claude-code.json": claude, "snapshot.json": { v: 1, providers: { "gemini-app": gemini } } };
	for (const [name, content] of Object.entries(states)) {
		await writeFile(join(folder, name), JSON.stringify(content), { mode: 0o600 });
	}
}

/** How often a command ran, or what each run noted. */
async function runsOf(name: "agy" | "codex"): Promise<string[]> {
	const text = await readFile(join(server.home, `${name}-runs`), "utf8").catch(() => "");
	return text.split("\n").filter((line) => line !== "");
}

const percents = ({ tracks }: QuotaSnapshotView) => tracks.map(({ summaryPercent }) => summaryPercent);

/** Holds the quotas on `client` until every track that has an answer shows it. */
async function complete(client: Host<PiRoamPrincipal>, claude: number) {
	const held = client.hold(QuotaView, {}, context);
	const answered = (snapshot: QuotaSnapshotView) => String(percents(snapshot)) === String([claude, 61, 78, 55]);
	await until(held.snapshot, answered, within("the four quotas", context));
	return held;
}

it("T037 gives the owner the four tracks from the files and the commands", async () => {
	await writeState(58);
	const client = await server.client(owner, context);
	const held = await complete(client, 42);
	const { version, tracks } = held.snapshot.value;
	assert.equal(version, 1);
	assert.deepEqual(
		tracks.map(({ id, source, status }) => [id, source, status]),
		[
			["claude-code", "claude-statusline", "ok"],
			["google-agy", "agy-cli", "ok"],
			["google-gemini-app", "snapshot-file", "ok"],
			["openai-codex", "codex-app-server", "ok"],
		],
	);
	assert.deepEqual(server.errors, []);
});

it("T037 reads the folder the server's environment names, only if it is absolute", async (test) => {
	test.after(() => delete process.env.PI_QUOTA_BAR_STATE_DIR);
	const named = join(bin, "state");
	await writeState(58);
	await writeState(30, named);
	const first = await server.client(owner, context);
	process.env.PI_QUOTA_BAR_STATE_DIR = "state";
	await complete(first, 42);
	await first.close(context);
	await eventually(async () => minuteTimers.size === 0);
	process.env.PI_QUOTA_BAR_STATE_DIR = named;
	await complete(await server.client(owner, context), 70);
});

it("T038 refuses everyone but an owner, and the server itself", async () => {
	const ann = await person(server, { name: "Ann" }, context);
	const client = await server.client(ann, context);
	const held = client.hold(QuotaView, {}, context);
	await until(held.state, ({ kind }) => kind !== "loading", within("the refusal", context));
	assert.equal(held.state.value.kind, "failed");
	await refused(client.get(QuotaView, {}, context), "forbidden");
	await refused(
		server.host.root((ctx) => ctx.get(QuotaView, {}), context),
		"forbidden",
	);
	assert.deepEqual(await runsOf("agy"), [], "a refusal reads nothing");
});

it("T039 reads once for any number of pages", async () => {
	await writeState(58);
	const clients = await Promise.all([1, 2, 3].map(() => server.client(owner, context)));
	const before = minuteTimers.size;
	const held = await Promise.all(clients.map((client) => complete(client, 42)));
	assert.equal(minuteTimers.size, before + 1, "one minute timer");
	assert.deepEqual([(await runsOf("agy")).length, (await runsOf("codex")).length], [1, 1]);
	assert.equal(new Set(held.map(({ snapshot }) => snapshot.value.evaluatedAtMs)).size, 1);
});

it("T040 shows the next minute's changes, only when there are some, and nothing the files say beside", async () => {
	await writeState(58);
	const held = await complete(await server.client(owner, context), 42);
	const shown: QuotaSnapshotView[] = [];
	const watch = await held.snapshot.watch(context);
	watch.start(async (call) => {
		if (call.kind === "value") shown.push(call.value);
	});
	passMinute();
	passMinute();
	await writeState(95);
	passMinute();
	await until(held.snapshot, (snapshot) => percents(snapshot)[0] === 5, within("the change", context));
	assert.equal(shown.length, 1, "unchanged minutes show nothing");
	assert.deepEqual([(await runsOf("agy")).length, (await runsOf("codex")).length], [1, 1], "answers are kept");
	const wire = JSON.stringify(held.snapshot.value);
	for (const secret of ["PLANTED", server.home, bin, "run"]) assert.ok(!wire.includes(secret), secret);
});

it("T041 stops the timer and a running command with the last page, an apply, a restart and the server", async () => {
	await command("codex", STUCK_CODEX);
	const before = minuteTimers.size;
	/** Holds the quotas until Codex runs; its process. */
	const holdStuck = async (runs: number) => {
		const client = await server.client(owner, context);
		client.hold(QuotaView, {}, context);
		await eventually(async () => (await runsOf("codex")).length === runs);
		assert.equal(minuteTimers.size, before + 1);
		return { client, codex: Number((await runsOf("codex")).at(-1)) };
	};
	const ended = async (codex: number) => {
		await eventually(async () => !(await isRunning(codex)));
		assert.equal(minuteTimers.size, before);
	};

	const first = await holdStuck(1);
	const second = await server.client(owner, context);
	const alsoHeld = second.hold(QuotaView, {}, context);
	await until(alsoHeld.state, ({ kind }) => kind === "live", within("the second page", context));
	await first.client.close(context);
	assert.ok(await isRunning(first.codex), "another page still shows it");
	await second.close(context);
	await ended(first.codex);

	const applied = await holdStuck(2);
	await appendFile(join(plugin, "src", "server.ts"), "\nexport const edited = true;\n");
	await server.apply(context);
	await eventually(async () => (await runsOf("codex")).length === 3);
	await eventually(async () => !(await isRunning(applied.codex)));
	assert.equal(minuteTimers.size, before + 1, "the new version's only");
	const afterApply = Number((await runsOf("codex")).at(-1));
	assert.deepEqual([server.errors, server.pageErrors], [[], []]);

	const stopped = server;
	server = await server.restart(context);
	await eventually(async () => !(await isRunning(afterApply)));
	assert.deepEqual([stopped.errors, stopped.pageErrors], [[], []]);
	const last = await holdStuck(4);
	await server.close(context);
	await eventually(async () => !(await isRunning(last.codex)));
	assert.deepEqual([server.errors, server.pageErrors], [[], []]);
});

/** Whether process `pid` runs (one that ended and isn't reaped yet doesn't). */
async function isRunning(pid: number): Promise<boolean> {
	const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
	return stat !== "" && !stat.split(") ")[1]?.startsWith("Z");
}

/** Waits for what no watchable shows: a file or a process of the commands'. */
async function eventually(done: () => Promise<boolean>): Promise<void> {
	while (!(await done())) await new Promise((resolve) => setTimeout(resolve, 10));
}

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CLAUDE_USAGE = {
	five_hour: { utilization: 25, resets_at: null },
	limits: [{ kind: "weekly_scoped", percent: 40, scope: { model: { display_name: "Opus" } } }],
	account: "PLANTED",
};

/** Signs Claude Code in, in the server's home; counts the reads of its credentials and answers its usage requests. */
async function claudeSignedIn(
	answer: (signal: AbortSignal) => Promise<Response> = async () => Response.json(CLAUDE_USAGE),
) {
	const folder = join(server.home, ".claude");
	await mkdir(folder, { recursive: true });
	await chmod(folder, 0o755);
	const login = { accessToken: "PLANTED-SECRET-TOKEN", expiresAt: Date.now() + 60 * MINUTE };
	await writeFile(join(folder, ".credentials.json"), JSON.stringify({ claudeAiOauth: login }), { mode: 0o600 });
	const seen = { reads: 0, requests: [] as AbortSignal[], answer };
	const { open, lstat } = files;
	mock.method(files, "open", (...args: Parameters<typeof open>) => {
		if (String(args[0]).includes(".claude")) seen.reads += 1;
		return open(...args);
	});
	mock.method(files, "lstat", (...args: Parameters<typeof lstat>) => {
		if (String(args[0]).endsWith(".claude")) seen.reads += 1;
		return lstat(...args);
	});
	syncBuiltinESMExports();
	const { fetch } = globalThis;
	mock.method(globalThis, "fetch", (url: string | URL | Request, options?: RequestInit) => {
		if (String(url) !== USAGE_URL) return fetch(url, options);
		assert.ok(options?.signal);
		seen.requests.push(options.signal);
		return seen.answer(options.signal);
	});
	return seen;
}

/** An answer that never comes, unless its request is stopped. */
const never = (signal: AbortSignal) =>
	new Promise<Response>((_resolve, reject) => {
		signal.addEventListener("abort", () => reject(signal.reason));
	});

const claudeSource = ({ tracks }: QuotaSnapshotView) => tracks[0]?.source;

it("T065 asks Claude's usage for an owner without being told to, and sends its windows alone", async () => {
	await writeState(58);
	const seen = await claudeSignedIn();
	const held = await complete(await server.client(owner, context), 60);
	const [claude] = held.snapshot.value.tracks;
	assert.equal(held.claudeOAuthEnabled.value, true);
	assert.equal(claude?.source, "claude-oauth");
	assert.deepEqual(
		claude?.windows.map(({ kind, remainingPercent }) => [kind, remainingPercent]),
		[
			["5h", 75],
			["wk-opus", 60],
		],
	);
	const wire = JSON.stringify(held.snapshot.value);
	for (const secret of ["PLANTED", "display_name", "utilization", server.home])
		assert.ok(!wire.includes(secret), secret);
	assert.equal(seen.requests.length, 1);
	assert.deepEqual(server.errors, []);
});

it("T066 stops a running request at once when it is turned off, and reads and asks nothing after", async () => {
	await writeState(58);
	const seen = await claudeSignedIn();
	const held = await complete(await server.client(owner, context), 60);
	await held.setClaudeOAuth({ enabled: false }, context);
	await until(held.snapshot, (now) => claudeSource(now) === "claude-statusline", within("the files", context));
	assert.equal(held.claudeOAuthEnabled.value, false);
	assert.equal(percents(held.snapshot.value)[0], 42);

	seen.answer = never;
	await held.setClaudeOAuth({ enabled: true }, context);
	await eventually(async () => seen.requests.length === 2);
	assert.equal(seen.requests[1]?.aborted, false);
	await held.setClaudeOAuth({ enabled: false }, context);
	await eventually(async () => seen.requests[1]?.aborted === true);
	const { reads } = seen;
	assert.ok(reads > 0);
	passMinute();
	await writeState(95);
	passMinute();
	await until(held.snapshot, (now) => percents(now)[0] === 5, within("the files' change", context));
	assert.deepEqual([seen.reads, seen.requests.length], [reads, 2]);
	assert.deepEqual(server.errors, []);
});

it("T067 keeps the setting over an apply and a restart: off, it reads nothing; on again, it asks at once", async () => {
	await writeState(58);
	const seen = await claudeSignedIn();
	const first = await complete(await server.client(owner, context), 60);
	await first.setClaudeOAuth({ enabled: false }, context);
	await until(first.snapshot, (now) => claudeSource(now) === "claude-statusline", within("the files", context));
	const before = [seen.reads, seen.requests.length];

	await appendFile(join(plugin, "src", "server.ts"), "\nexport const edited = true;\n");
	await server.apply(context);
	const applied = await complete(await server.client(owner, context), 42);
	assert.equal(applied.claudeOAuthEnabled.value, false);
	server = await server.restart(context);
	const restarted = await complete(await server.client(owner, context), 42);
	assert.equal(restarted.claudeOAuthEnabled.value, false);
	passMinute();
	assert.deepEqual([seen.reads, seen.requests.length], before);

	await restarted.setClaudeOAuth({ enabled: true }, context);
	await until(restarted.snapshot, (now) => claudeSource(now) === "claude-oauth", within("the answer", context));
	assert.equal(seen.requests.length, 2);
	server = await server.restart(context);
	const last = await complete(await server.client(owner, context), 60);
	assert.equal(last.claudeOAuthEnabled.value, true);
	assert.deepEqual(server.errors, []);
});

it("T068 lets nobody but an owner see or change the setting, nor the server itself", async () => {
	const seen = await claudeSignedIn();
	const ann = await person(server, { name: "Ann" }, context);
	const client = await server.client(ann, context);
	const held = client.hold(QuotaView, {}, context);
	await until(held.state, ({ kind }) => kind !== "loading", within("the refusal", context));
	assert.equal(held.state.value.kind, "failed");
	await refused(held.setClaudeOAuth({ enabled: false }, context), "forbidden");
	await refused(client.get(QuotaView, {}, context), "forbidden");
	await refused(
		server.host.root(async (ctx) => (await ctx.get(QuotaView, {})).setClaudeOAuth({ enabled: false }, ctx), context),
		"forbidden",
	);
	assert.deepEqual([seen.reads, seen.requests.length], [0, 0]);
	const owned = (await server.client(owner, context)).hold(QuotaView, {}, context);
	await until(owned.state, ({ kind }) => kind === "live", within("the owner's", context));
	assert.equal(owned.claudeOAuthEnabled.value, true, "unchanged");
});
