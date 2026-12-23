// The Codex adapter on a stand-in process: a Node script of the test's in place of `codex`, started with the very
// options the adapter gives. It pins the start, the exchange, every failure and that no process stays. The real `codex`
// never runs.
import assert from "node:assert/strict";
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { afterEach, it, type TestContext } from "node:test";
import { type CodexOutside, codexProbe } from "../src/server/codex-app-server.server.ts";

const USER = { home: tmpdir(), user: "tester" };
const NOW = Date.parse("2026-12-22T12:00:00Z");
const MINUTE = 60_000;

const RATE_LIMITS = {
	limitId: "codex",
	primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1_800_000_000 },
};

/** The stand-in's start: `say` writes a message, `heard` gets each one it is sent. */
const PRELUDE = `
	const say = (message) => process.stdout.write(JSON.stringify(message) + "\\n");
	const lines = require("node:readline").createInterface({ input: process.stdin });
	const hearing = (heard) => lines.on("line", (line) => heard(JSON.parse(line)));
`;

/** A Codex that answers as the real one does, with a notification and a log line in between. */
const ANSWERING = `
	let initialized = false;
	hearing(({ id, method }) => {
		if (method === "initialize") say({ id, result: { userAgent: "codex" } });
		if (method === "initialized") initialized = true;
		if (method !== "account/rateLimits/read" || !initialized) return;
		console.log("a log line");
		say({ method: "account/rateLimits/updated", params: { rateLimits: { primary: { usedPercent: 99 } } } });
		say({ id: 2, method: "a/request/of/its/own", params: {} });
		say({ id, result: { rateLimits: ${JSON.stringify(RATE_LIMITS)} } });
	});
`;

type Start = { readonly file: string; readonly words: readonly string[]; readonly options: object };

const children: ChildProcess[] = [];
afterEach(() => {
	for (const child of children.splice(0)) child.kill("SIGKILL");
});

/** The probe with `script` in place of Codex, and a clock the test moves. */
function fixture(script: () => string, environment: NodeJS.ProcessEnv = {}) {
	const starts: Start[] = [];
	const clock = { now: NOW };
	const outside: CodexOutside = {
		spawn: (file, words, options) => {
			starts.push({ file, words, options });
			const child = spawn(process.execPath, ["-e", PRELUDE + script()], options);
			children.push(child);
			return child;
		},
		environment,
		now: () => clock.now,
	};
	const probe = codexProbe(USER, outside);
	return { probe, starts, clock, refresh: (signal = new AbortController().signal) => probe.refresh(signal) };
}

/** Waits until a process of the test's has ended; how it ended. */
async function ended(child: ChildProcess): Promise<NodeJS.Signals | number | null> {
	if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
	return child.signalCode ?? child.exitCode;
}

it("T031 starts the fixed command without a shell and with only the allowed variables", async () => {
	const environment = { PATH: "/opt/bin", OPENAI_API_KEY: "x", CODEX_API_KEY: "x", CODEX_HOME: "x" };
	const { starts, refresh } = fixture(() => ANSWERING, environment);
	await refresh();
	assert.deepEqual(starts, [
		{
			file: "codex",
			words: ["app-server", "--listen", "stdio://"],
			options: {
				cwd: USER.home,
				env: {
					PATH: "/opt/bin",
					HOME: USER.home,
					USER: "tester",
					LOGNAME: "tester",
					LANG: "C.UTF-8",
					LC_ALL: "C.UTF-8",
					NO_COLOR: "1",
				},
				stdio: ["pipe", "pipe", "pipe"],
				shell: false,
				detached: process.platform !== "win32",
				windowsHide: true,
			},
		},
	]);
});

it("T032 initializes, then reads the limits, past everything else said, and ends the process", async () => {
	const { probe, refresh } = fixture(() => ANSWERING);
	await refresh();
	assert.deepEqual(probe.latest(), {
		kind: "found",
		candidate: {
			source: "codex-app-server",
			observedAtMs: NOW,
			windows: [{ kind: "5h", remaining: 60, resetsAtMs: 1_800_000_000_000, active: true }],
		},
	});
	assert.equal(await ended(children[0]!), "SIGTERM");
});

it("T049 leaves no timer that keeps the server from ending", async (t: TestContext) => {
	const start = globalThis.setTimeout;
	const graces: NodeJS.Timeout[] = [];
	t.mock.method(globalThis, "setTimeout", (run: () => void, delayMs?: number) => {
		const timer = start(run, delayMs);
		if (delayMs === 200) graces.push(timer);
		return timer;
	});
	await fixture(() => ANSWERING).refresh();
	assert.deepEqual(
		graces.map((timer) => timer.hasRef()),
		[false],
	);
});

it("T033 turns a missing Codex, a refusal and an early end into closed codes", async () => {
	const missing = codexProbe(USER, {
		spawn: (_file, words, options) => spawn("/nowhere/codex", words, options),
		environment: {},
		now: () => NOW,
	});
	await missing.refresh(new AbortController().signal);
	assert.deepEqual(missing.latest(), { kind: "failed", reason: "not-installed" });
	const refusing = (message: string) => `
		hearing(({ id, method }) => {
			if (method === "initialize") say({ id, result: {} });
			if (id === 2) say({ id, error: { code: -32600, message: "${message}, PLANTED" } });
		});
	`;
	const scripts = [
		[refusing("codex account authentication required to read rate limits"), "not-signed-in"],
		[refusing("boom"), "exec-failed"],
		["process.exit(3)", "exec-failed"],
		['hearing(({ id }) => say({ id, result: "PLANTED" }))', "parse-error"],
	] as const;
	for (const [script, reason] of scripts) {
		const { probe, refresh } = fixture(() => script);
		await refresh();
		assert.deepEqual(probe.latest(), { kind: "failed", reason });
	}
});

/** Codex that says it runs and never answers; it ignores a polite end and has a child of its own. */
const STUCK = `
	process.on("SIGTERM", () => {});
	const { spawn } = require("node:child_process");
	const own = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
	process.stderr.write("own " + own.pid + "\\n");
	setInterval(() => {}, 1000);
`;

/** The stuck Codex's own child, once it runs. */
async function childOfStuck(): Promise<number> {
	const [chunk] = await once(children[0]!.stderr!, "data");
	return Number(/own (\d+)/.exec(String(chunk))?.[1]);
}

/** Waits until no process `pid` is left (one that ended and isn't reaped yet counts as gone). */
async function gone(pid: number): Promise<void> {
	for (;;) {
		const stat = await readFile(`/proc/${pid}/stat`, "utf8").catch(() => "");
		if (stat === "" || stat.split(") ")[1]?.startsWith("Z")) return;
		await new Promise((resolve) => setImmediate(resolve));
	}
}

it("T034 kills Codex and its own processes at 12 seconds and when its signal ends", async (t: TestContext) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const slow = fixture(() => STUCK);
	const reading = slow.refresh();
	const own = await childOfStuck();
	t.mock.timers.tick(11_999);
	await new Promise((resolve) => setImmediate(resolve));
	assert.deepEqual(slow.probe.latest(), { kind: "pending" });
	t.mock.timers.tick(1);
	await Promise.race([reading, new Promise((resolve) => setImmediate(resolve))]);
	assert.deepEqual(slow.probe.latest(), { kind: "failed", reason: "timeout" });
	assert.equal(await ended(children[0]!), "SIGKILL");
	await gone(own);

	children.length = 0;
	const stopped = fixture(() => STUCK);
	const stop = new AbortController();
	const stoppedReading = stopped.refresh(stop.signal);
	const ownToo = await childOfStuck();
	stop.abort();
	await stoppedReading;
	assert.deepEqual(stopped.probe.latest(), { kind: "pending" }, "a stopped run says nothing");
	assert.equal(await ended(children[0]!), "SIGKILL");
	await gone(ownToo);
	const early = fixture(() => ANSWERING);
	await early.refresh(AbortSignal.abort());
	assert.equal(early.starts.length, 0, "nothing starts once stopped");
});

it("T035 cuts Codex off once it says too much", async () => {
	const talking = [
		'process.stdout.write("x".repeat(256 * 1024 + 1)); setInterval(() => {}, 1000);',
		'process.stdout.write("{}\\n".repeat(65)); setInterval(() => {}, 1000);',
		'process.stderr.write("x".repeat(64 * 1024 + 1)); setInterval(() => {}, 1000);',
	];
	for (const script of talking) {
		children.length = 0;
		const { probe, refresh } = fixture(() => script);
		await refresh();
		assert.deepEqual(probe.latest(), { kind: "failed", reason: "too-large" }, script);
		assert.equal(await ended(children[0]!), "SIGKILL");
	}
	const justEnough = `process.stdout.write("{}\\n".repeat(59)); process.stderr.write("x".repeat(64 * 1024)); ${ANSWERING}`;
	const { probe, refresh } = fixture(() => justEnough);
	await refresh();
	assert.equal(probe.latest().kind, "found");
});

it("T036 keeps an answer 5 minutes, runs once at a time, and waits after failures", async () => {
	let script = ANSWERING;
	const { starts, clock, refresh } = fixture(() => script);
	await Promise.all([refresh(), refresh()]);
	assert.equal(starts.length, 1);
	const startsAfter = async (waitMs: number) => {
		const before = starts.length;
		clock.now += waitMs - 1;
		await refresh();
		assert.equal(starts.length, before, `not before ${waitMs} ms`);
		clock.now += 1;
		await refresh();
		assert.equal(starts.length, before + 1, `after ${waitMs} ms`);
	};
	script = "process.exit(3)";
	await startsAfter(5 * MINUTE);
	await startsAfter(MINUTE);
	await startsAfter(2 * MINUTE);

	let missingStarts = 0;
	const missing = codexProbe(USER, {
		spawn: (_file, words, options) => {
			missingStarts += 1;
			return spawn("/nowhere/codex", words, options);
		},
		environment: {},
		now: () => clock.now,
	});
	const { signal } = new AbortController();
	await missing.refresh(signal);
	clock.now += 10 * MINUTE - 1;
	await missing.refresh(signal);
	assert.equal(missingStarts, 1);
	clock.now += 1;
	await missing.refresh(signal);
	assert.equal(missingStarts, 2);
});
