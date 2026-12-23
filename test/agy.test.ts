// The Antigravity adapter on a fake `runProgram`: what is run and with which variables, what its answers become, and
// when it runs again. The real `agy` never runs.
import assert from "node:assert/strict";
import { it } from "node:test";
import { ProgramFailed, type ProgramOptions, type ProgramOutput } from "@earendil-works/pi-roam/v1/server/shell-env";
import { agyProbe } from "../src/server/agy.server.ts";

const USER = { home: "/home/tester", user: "tester" };
const NOW = Date.parse("2026-12-22T12:00:00Z");
const MINUTE = 60_000;

/** What `agy usage --json` prints with 60% of the week left. */
const USAGE = JSON.stringify({
	status: "SUCCESS",
	command: {
		data: {
			groups: [
				{
					name: "Gemini Models",
					buckets: [{ window: "weekly", remaining_fraction: 0.6, reset_time: "2026-12-23T00:00:00Z" }],
				},
			],
		},
	},
});

type Run = { readonly file: string; readonly words: readonly string[]; readonly options: ProgramOptions };

/** The probe on a fake command answering what `answer` holds then (a text is its stdout), and a clock the test moves. */
function fixture(answer: () => string | Error | Partial<ProgramOutput>, environment: NodeJS.ProcessEnv = {}) {
	const runs: Run[] = [];
	const clock = { now: NOW };
	const runProgram = async (
		file: string,
		words: readonly string[],
		options: ProgramOptions,
	): Promise<ProgramOutput> => {
		runs.push({ file, words, options });
		const given = answer();
		if (given instanceof Error) throw given;
		const output = { code: 0, stdout: Buffer.alloc(0), stderr: Buffer.from("PLANTED stderr") };
		return typeof given === "string" ? { ...output, stdout: Buffer.from(given) } : { ...output, ...given };
	};
	const probe = agyProbe(USER, { runProgram, environment, now: () => clock.now });
	return { probe, runs, clock, refresh: () => probe.refresh(new AbortController().signal) };
}

it("T026 runs the fixed command with only the allowed variables", async () => {
	const secrets = {
		ANTHROPIC_API_KEY: "x",
		OPENAI_API_KEY: "x",
		CODEX_API_KEY: "x",
		GEMINI_API_KEY: "x",
		GOOGLE_API_KEY: "x",
		CLAUDE_CONFIG_DIR: "x",
		PI_HOME: "x",
		GH_TOKEN: "x",
		GITHUB_TOKEN: "x",
		AWS_PROFILE: "x",
	};
	const allowed = { PATH: "/opt/bin", TMPDIR: "/var/tmp", HTTPS_PROXY: "http://proxy:1", no_proxy: "localhost" };
	const { runs, refresh } = fixture(() => USAGE, { ...secrets, ...allowed, HOME: "/elsewhere", LANG: "ja_JP" });
	await refresh();
	assert.equal(runs.length, 1);
	const { file, words, options } = runs[0]!;
	assert.deepEqual([file, words], ["agy", ["usage", "--json"]]);
	assert.deepEqual(options.env, {
		...allowed,
		HOME: "/home/tester",
		USER: "tester",
		LOGNAME: "tester",
		LANG: "C.UTF-8",
		LC_ALL: "C.UTF-8",
		NO_COLOR: "1",
	});
	assert.deepEqual([options.timeoutMs, options.maxBytes, options.cwd], [30_000, 1_048_576, "/home/tester"]);
	const bare = fixture(() => USAGE, { TMPDIR: "relative" });
	await bare.refresh();
	assert.equal(bare.runs[0]!.options.env.PATH, "/usr/local/bin:/usr/bin:/bin");
	assert.equal(bare.runs[0]!.options.env.TMPDIR, undefined);
});

it("T027 reads the answer behind log lines printed before it", async () => {
	const { probe, refresh } = fixture(() => `Loading {settings}\n[info] ready\n${USAGE}\n`);
	await refresh();
	const resetsAtMs = NOW + 12 * 60 * MINUTE;
	assert.deepEqual(probe.latest(), {
		kind: "found",
		candidate: {
			source: "agy-cli",
			observedAtMs: NOW,
			windows: [{ kind: "wk", remaining: 60, resetsAtMs, active: true }],
		},
	});
});

it("T028 turns every failure into a closed code, without what the command printed", async () => {
	const failed = (reason: ProgramFailed["reason"]) => new ProgramFailed(reason, "PLANTED text");
	const answers = [
		[failed("start"), "not-installed"],
		[failed("long"), "timeout"],
		[failed("much"), "too-large"],
		[new Error("PLANTED"), "exec-failed"],
		['{"status":"ERROR","response":"Please sign in, PLANTED"}', "not-signed-in"],
		["You are not logged in. PLANTED", "not-signed-in"],
		["PLANTED", "parse-error"],
		['{"command":{"data":{"groups":"PLANTED"}}}', "parse-error"],
		[{ code: 1, stderr: Buffer.from("Error: Please sign in to view account usage. PLANTED") }, "not-signed-in"],
		[{ code: 1, stdout: Buffer.from("You are not logged in. PLANTED") }, "not-signed-in"],
		[{ code: 1, stderr: Buffer.from("PLANTED crash") }, "exec-failed"],
		[{ code: 2, stdout: Buffer.from("PLANTED") }, "exec-failed"],
	] as const;
	for (const [answer, reason] of answers) {
		const { probe, refresh } = fixture(() => answer);
		await refresh();
		assert.deepEqual(probe.latest(), { kind: "failed", reason });
	}
	const stopped = fixture(() => failed("stopped"));
	await stopped.refresh();
	assert.deepEqual(stopped.probe.latest(), { kind: "pending" }, "a stopped run says nothing");
});

it("T029 keeps an answer for 5 minutes and runs once for calls at the same time", async () => {
	const { runs, clock, refresh } = fixture(() => USAGE);
	await Promise.all([refresh(), refresh(), refresh()]);
	assert.equal(runs.length, 1);
	clock.now += 5 * MINUTE - 1;
	await refresh();
	assert.equal(runs.length, 1);
	clock.now += 1;
	await refresh();
	assert.equal(runs.length, 2);
});

it("T030 waits longer after each failure in a row, and starts over after an answer", async () => {
	let answer: string | Error = "broken";
	const { runs, clock, refresh } = fixture(() => answer);
	/** Checks that the next run is `waitMs` after the last one, then lets it run. */
	const runsAfter = async (waitMs: number) => {
		const before = runs.length;
		clock.now += waitMs - 1;
		await refresh();
		assert.equal(runs.length, before, `not before ${waitMs} ms`);
		clock.now += 1;
		await refresh();
		assert.equal(runs.length, before + 1, `after ${waitMs} ms`);
	};
	await refresh();
	for (const minutes of [1, 2, 4, 5, 5]) await runsAfter(minutes * MINUTE);
	answer = USAGE;
	await runsAfter(5 * MINUTE);
	answer = "broken";
	await runsAfter(5 * MINUTE);
	answer = new ProgramFailed("start", "");
	await runsAfter(MINUTE);
	answer = "not logged in";
	await runsAfter(10 * MINUTE);
	await runsAfter(5 * MINUTE);
});
