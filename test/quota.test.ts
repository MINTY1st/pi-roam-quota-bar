// The pure rules: what each source's data becomes, which source wins, and what never gets through.
import assert from "node:assert/strict";
import { it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import {
	agyCandidate,
	claudeOAuthCandidate,
	codexCandidate,
	evaluateQuota,
	type QuotaCandidate,
	type QuotaInputs,
	type QuotaWindowInput,
	quotaTrack,
	shownPercent,
} from "../src/domain/quota.ts";
import { QuotaSnapshotView, type QuotaTrackId } from "../src/own.ts";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function windowOf(kind: "5h" | "wk", remaining: number, resetsAtMs: number | null = NOW + HOUR): QuotaWindowInput {
	return { kind, remaining, resetsAtMs, active: true };
}

/** An observation of the snapshot file's, `ageMs` old. */
function observed(windows: readonly QuotaWindowInput[], ageMs = 0): QuotaCandidate {
	return { source: "snapshot-file", observedAtMs: NOW - ageMs, windows };
}

const SECOND = 1000;
const NOTHING: QuotaInputs = {
	claudeOAuth: { kind: "pending" },
	claudeState: { kind: "missing" },
	snapshot: { kind: "missing" },
	agy: { kind: "failed", reason: "not-installed" },
	codex: { kind: "failed", reason: "not-installed" },
};

/** The track `id` for the inputs given, everything else missing. */
function trackOf(id: QuotaTrackId, inputs: Partial<QuotaInputs>) {
	const found = evaluateQuota({ ...NOTHING, ...inputs }, NOW).tracks.find((track) => track.id === id);
	assert.ok(found !== undefined);
	return found;
}

/** What each window has left, by kind. */
function leftOf(track: ReturnType<typeof trackOf>) {
	return track.windows.map(({ kind, remainingPercent }) => [kind, remainingPercent]);
}

/** `claude-code.json` with its two plan windows. */
function claudeState(used: number, observedAt = NOW, more: object = {}) {
	const resetsAt = (NOW + HOUR) / SECOND;
	const limits = { five_hour: { used, resetsAt }, seven_day: { used: 10, resetsAt }, ...more };
	return { kind: "found", data: { v: 1, observedAt, limits } } as const;
}

/** `snapshot.json` with these providers. */
function snapshot(providers: object) {
	return { kind: "found", data: { v: 1, providers } } as const;
}

type SnapshotWindow = {
	kind: string;
	remainingPercent: number;
	resetsAt: number;
	active: boolean;
	scope?: string;
};

/** A provider of the snapshot's, its 5h window with `remainingPercent` left. */
function provider(remainingPercent: number, more: object = {}, window: object = {}) {
	const plan: SnapshotWindow = { kind: "5h", remainingPercent, resetsAt: NOW + HOUR, active: true, ...window };
	return { status: "ok", fetchedAt: NOW, attemptAt: NOW, failures: 0, errorCode: null, windows: [plan], ...more };
}

it("T001 keeps 0, rounds a fraction below 1 up to 1, and answers null for unknown or inactive", () => {
	assert.equal(shownPercent(0, true), 0);
	assert.equal(shownPercent(0.2, true), 1);
	assert.equal(shownPercent(41.6, true), 42);
	assert.equal(shownPercent(Number.NaN, true), null);
	assert.equal(shownPercent(undefined, true), null);
	assert.equal(shownPercent(50, false), null);
});

it("T002 clamps values outside 0 to 100", () => {
	assert.equal(shownPercent(-5, true), 0);
	assert.equal(shownPercent(140, true), 100);
});

it("T003 shows a window past its reset as unknown and leaves it out of the summary", () => {
	const track = quotaTrack("claude-code", observed([windowOf("5h", 5, NOW), windowOf("wk", 60)]), NOW);
	assert.deepEqual(track.windows, [
		{ kind: "5h", remainingPercent: null, resetsAtMs: NOW, pastReset: true },
		{ kind: "wk", remainingPercent: 60, resetsAtMs: NOW + HOUR, pastReset: false },
	]);
	assert.equal(track.summaryPercent, 60);
	assert.equal(track.status, "ok");
});

it("T004 turns an observation older than 30 minutes stale and keeps when it was observed", () => {
	const fresh = quotaTrack("claude-code", observed([windowOf("5h", 50)], 30 * MINUTE), NOW);
	assert.equal(fresh.status, "ok");
	const stale = quotaTrack("claude-code", observed([windowOf("5h", 50)], 30 * MINUTE + 1), NOW);
	const { status, reason, summaryPercent, level, observedAtMs } = stale;
	assert.deepEqual(
		{ status, reason, summaryPercent, level, observedAtMs },
		{ status: "stale", reason: "stale", summaryPercent: null, level: "none", observedAtMs: NOW - 30 * MINUTE - 1 },
	);
});

it("T005 is stale when every window is past its reset, however fresh the observation", () => {
	const track = quotaTrack("claude-code", observed([windowOf("5h", 90, NOW - 1), windowOf("wk", 80, NOW - 1)]), NOW);
	assert.equal(track.status, "stale");
	assert.equal(track.reason, "stale");
	assert.equal(track.summaryPercent, null);
	assert.equal(track.observedAtMs, NOW);
});

it("T006 sums a track up by its lowest window and grades it at 10 and 25 percent", () => {
	const graded = (first: number, second: number) => {
		const track = quotaTrack("claude-code", observed([windowOf("5h", first), windowOf("wk", second)]), NOW);
		return [track.summaryPercent, track.level];
	};
	assert.deepEqual(graded(80, 10), [10, "crit"]);
	assert.deepEqual(graded(11, 80), [11, "warn"]);
	assert.deepEqual(graded(25, 80), [25, "warn"]);
	assert.deepEqual(graded(26, 80), [26, "ok"]);
	assert.deepEqual(graded(Number.NaN, Number.NaN), [null, "none"]);
});

it("T007 reads Claude's two plan windows from claude-code.json, in seconds and percent used", () => {
	const resetsAt = (NOW + HOUR) / SECOND;
	const more = { seven_day_opus: { used: 99, resetsAt }, wke: { used: 98, resetsAt } };
	const track = trackOf("claude-code", { claudeState: claudeState(30, NOW - MINUTE, more) });
	assert.equal(track.source, "claude-statusline");
	assert.equal(track.observedAtMs, NOW - MINUTE);
	assert.deepEqual(track.windows, [
		{ kind: "5h", remainingPercent: 70, resetsAtMs: NOW + HOUR, pastReset: false },
		{ kind: "wk", remainingPercent: 90, resetsAtMs: NOW + HOUR, pastReset: false },
	]);
});

it("T008 takes Claude's newer observation, and claude-code.json's when both are as new", () => {
	const older = { "claude-code": provider(44, { fetchedAt: NOW - MINUTE }) };
	const same = { "claude-code": provider(44) };
	const estimated = { kind: "wke", remainingPercent: 1, resetsAt: NOW + HOUR, active: true };
	const newer = { "claude-code": provider(44) };
	newer["claude-code"].windows.push(estimated);
	const state = claudeState(30, NOW - MINUTE);
	assert.equal(trackOf("claude-code", { claudeState: state, snapshot: snapshot(newer) }).source, "snapshot-file");
	assert.deepEqual(leftOf(trackOf("claude-code", { claudeState: state, snapshot: snapshot(newer) })), [["5h", 44]]);
	assert.equal(trackOf("claude-code", { claudeState: state, snapshot: snapshot(older) }).source, "claude-statusline");
	const tie = trackOf("claude-code", { claudeState: claudeState(30), snapshot: snapshot(same) });
	assert.equal(tie.source, "claude-statusline");
	assert.equal(trackOf("claude-code", { snapshot: snapshot(older) }).summaryPercent, 44);
});

/** What `agy usage --json` prints, with these Gemini buckets. */
function agyUsage(buckets: readonly object[]) {
	const others = [{ window: "5h", remaining_fraction: 0.01, reset_time: "2026-12-22T13:00:00Z" }];
	const groups = [
		{ name: "Claude and GPT models", buckets: others },
		{ name: "Gemini Models", buckets },
	];
	return { status: "SUCCESS", command: { data: { groups } } };
}

it("T009 reads only Antigravity's Gemini group, without disabled or counted buckets", () => {
	const usage = agyUsage([
		{ window: "weekly", remaining_fraction: 0.61, reset_time: "2026-12-22T13:00:00Z" },
		{ window: "5h", remaining_fraction: 0.02, disabled: true },
		{ window: "5h", remaining_count: 3 },
		{ window: "5h", remaining_fraction: 0.8, reset_time: "2026-12-22T13:00:00Z" },
		{ window: "monthly", remaining_fraction: 0.03 },
	]);
	const candidate = agyCandidate(usage, NOW);
	assert.ok(candidate !== undefined);
	const track = trackOf("google-agy", { agy: { kind: "found", candidate } });
	assert.equal(track.source, "agy-cli");
	assert.deepEqual(track.windows, [
		{ kind: "5h", remainingPercent: 80, resetsAtMs: NOW + HOUR, pastReset: false },
		{ kind: "wk", remainingPercent: 61, resetsAtMs: NOW + HOUR, pastReset: false },
	]);
	assert.equal(agyCandidate(agyUsage([]), NOW), undefined, "the other group never stands in");
});

/** The agy command's answer with `fraction` of the 5h window left, `ageMs` old. */
function agyFound(fraction: number, ageMs = 0): QuotaInputs["agy"] {
	const usage = agyUsage([{ window: "5h", remaining_fraction: fraction, reset_time: "2026-12-22T13:00:00Z" }]);
	const candidate = agyCandidate(usage, NOW - ageMs);
	assert.ok(candidate !== undefined);
	return { kind: "found", candidate };
}

it("T010 keeps Antigravity and the Gemini App apart when one of them has nothing", () => {
	const app = snapshot({ "gemini-app": provider(33) });
	assert.equal(trackOf("google-agy", { snapshot: app }).status, "missing");
	assert.equal(trackOf("google-agy", { snapshot: app }).reason, "not-installed");
	assert.equal(trackOf("google-gemini-app", { snapshot: app }).summaryPercent, 33);
	const failed: QuotaInputs["agy"] = { kind: "failed", reason: "timeout" };
	assert.equal(trackOf("google-agy", { snapshot: app, agy: failed }).status, "error");
	assert.equal(trackOf("google-agy", { snapshot: app, agy: failed }).reason, "timeout");
	assert.equal(trackOf("google-agy", { snapshot: app, agy: agyFound(0.5, HOUR) }).status, "stale");
	assert.equal(trackOf("google-gemini-app", { agy: agyFound(0.5) }).status, "missing");
	assert.equal(trackOf("google-gemini-app", { agy: agyFound(0.5) }).reason, "no-data");
	const both = { snapshot: app, agy: agyFound(0.5) };
	assert.deepEqual(
		[trackOf("google-agy", both).summaryPercent, trackOf("google-gemini-app", both).summaryPercent],
		[50, 33],
	);
});

it("T011 takes Antigravity's newer observation: the command's or the snapshot's Gemini scope", () => {
	const antigravity = (fetchedAt: number) => {
		const gemini = provider(20, { fetchedAt }, { scope: "gemini" });
		gemini.windows.push({ kind: "5h", remainingPercent: 1, resetsAt: NOW + HOUR, active: true, scope: "Claude/GPT" });
		gemini.windows.push({ kind: "wk", remainingPercent: 2, resetsAt: NOW + HOUR, active: false, scope: "Gemini" });
		return snapshot({ antigravity: gemini });
	};
	const newer = trackOf("google-agy", { agy: agyFound(0.5, MINUTE), snapshot: antigravity(NOW) });
	assert.equal(newer.source, "snapshot-file");
	assert.deepEqual(leftOf(newer), [["5h", 20]]);
	const older = trackOf("google-agy", { agy: agyFound(0.5), snapshot: antigravity(NOW - MINUTE) });
	assert.equal(older.source, "agy-cli");
	assert.equal(trackOf("google-agy", { agy: agyFound(0.5), snapshot: antigravity(NOW) }).source, "agy-cli");
	assert.equal(trackOf("google-agy", { snapshot: antigravity(NOW) }).status, "ok", "agy isn't installed");
});

it("T012 reads the Gemini App's own windows only, and never a failed fetch's last ones", () => {
	const scoped: SnapshotWindow = { kind: "5h", remainingPercent: 1, resetsAt: NOW + HOUR, active: true, scope: "Pro" };
	const idle: SnapshotWindow = { kind: "wk", remainingPercent: 2, resetsAt: NOW + HOUR, active: false };
	const app = provider(33);
	app.windows.push(scoped, idle);
	assert.deepEqual(leftOf(trackOf("google-gemini-app", { snapshot: snapshot({ "gemini-app": app }) })), [["5h", 33]]);
	for (const status of ["error", "pending"]) {
		const track = trackOf("google-gemini-app", { snapshot: snapshot({ "gemini-app": provider(33, { status }) }) });
		assert.deepEqual([track.status, track.reason, track.summaryPercent], ["missing", "no-data", null]);
	}
	const broken = trackOf("google-gemini-app", { snapshot: { kind: "failed", reason: "invalid-file" } });
	assert.deepEqual([broken.status, broken.reason], ["error", "invalid-file"]);
});

/** One of Codex's windows. */
function codexWindow(usedPercent: number, windowDurationMins: number, resetsAt = (NOW + HOUR) / SECOND) {
	return { usedPercent, windowDurationMins, resetsAt };
}

it("T013 tells Codex's windows apart by their length and turns percent used into percent left", () => {
	const weekly = codexWindow(75, 10_080, NOW + HOUR);
	const rateLimits = { limitId: "codex", primary: weekly, secondary: codexWindow(12, 300) };
	const candidate = codexCandidate({ rateLimits }, NOW);
	assert.ok(candidate !== undefined);
	const track = trackOf("openai-codex", { codex: { kind: "found", candidate } });
	assert.equal(track.source, "codex-app-server");
	assert.deepEqual(track.windows, [
		{ kind: "5h", remainingPercent: 88, resetsAtMs: NOW + HOUR, pastReset: false },
		{ kind: "wk", remainingPercent: 25, resetsAtMs: NOW + HOUR, pastReset: false },
	]);
	const otherLength = { rateLimits: { primary: codexWindow(1, 1440), secondary: null } };
	assert.equal(codexCandidate(otherLength, NOW), undefined);
});

it("T014 prefers Codex's own limit and never shows a custom, credit or review limit as it", () => {
	const left = (data: object) => codexCandidate(data, NOW)?.windows.map(({ remaining }) => remaining);
	const own = { limitId: "codex", primary: codexWindow(40, 300) };
	const custom = { limitId: "team-spend", primary: codexWindow(99, 300) };
	const review = { limitId: "code-review", primary: codexWindow(98, 300) };
	assert.deepEqual(left({ rateLimits: custom, rateLimitsByLimitId: { "code-review": review, codex: own } }), [60]);
	assert.equal(left({ rateLimits: custom, rateLimitsByLimitId: { "code-review": review } }), undefined);
	assert.equal(left({ rateLimits: { credits: { hasCredits: true, balance: "5" }, primary: null } }), undefined);
	assert.deepEqual(left({ rateLimits: { limitId: null, primary: codexWindow(40, 300) } }), [60]);
});

it("T015 falls back to the snapshot's Codex windows, else says safely why there are none", () => {
	const saved = snapshot({ "openai-codex": provider(55) });
	for (const reason of ["not-installed", "not-signed-in", "timeout"] as const) {
		const track = trackOf("openai-codex", { codex: { kind: "failed", reason }, snapshot: saved });
		assert.deepEqual([track.status, track.source, track.summaryPercent], ["ok", "snapshot-file", 55]);
	}
	for (const reason of ["not-installed", "not-signed-in"] as const) {
		const track = trackOf("openai-codex", { codex: { kind: "failed", reason } });
		assert.deepEqual([track.status, track.reason, track.source], ["missing", reason, "none"]);
	}
	const pending = trackOf("openai-codex", { codex: { kind: "pending" } });
	assert.deepEqual([pending.status, pending.reason], ["missing", "no-data"]);
});

it("T016 always gives the four tracks in order, with nothing of the inputs' texts", () => {
	const planted = "PLANTED-/home/someone/acct_123";
	const window = { label: planted, account: planted };
	const track = provider(50, { errorCode: planted, account: planted }, window);
	const scoped = provider(50, {}, { scope: planted });
	const usage = { ...agyUsage([{ window: "5h", remaining_fraction: 0.5, id: planted }]), account: planted };
	const agy = agyCandidate(usage, NOW);
	const rateLimits = { limitId: "codex", planType: planted, primary: { ...codexWindow(5, 300), note: planted } };
	const codex = codexCandidate({ rateLimits }, NOW);
	assert.ok(agy !== undefined && codex !== undefined);
	const view = evaluateQuota(
		{
			claudeOAuth: { kind: "pending" },
			claudeState: claudeState(5, NOW, { [planted]: { used: 1 } }),
			snapshot: snapshot({ "claude-code": track, "gemini-app": track, antigravity: scoped, [planted]: track }),
			agy: { kind: "found", candidate: agy },
			codex: { kind: "found", candidate: codex },
		},
		NOW,
	);
	const ids = ["claude-code", "google-agy", "google-gemini-app", "openai-codex"];
	assert.deepEqual(
		view.tracks.map(({ id }) => id),
		ids,
	);
	assert.deepEqual(
		evaluateQuota(NOTHING, NOW).tracks.map(({ id }) => id),
		ids,
	);
	assert.equal(checkValue(QuotaSnapshotView, view), undefined);
	assert.ok(!JSON.stringify(view).includes("PLANTED"));
});

it("T017 keeps a broken source to its own track", () => {
	const broken = snapshot({
		"claude-code": "not an object",
		antigravity: { status: "ok", fetchedAt: NOW, windows: [null, 3, { kind: {} }] },
		"gemini-app": provider(33),
		"openai-codex": { status: "ok", fetchedAt: "yesterday", windows: "none" },
	});
	const states = (inputs: Partial<QuotaInputs>) =>
		evaluateQuota({ ...NOTHING, ...inputs }, NOW).tracks.map(({ status }) => status);
	assert.deepEqual(states({ snapshot: broken }), ["missing", "missing", "ok", "missing"]);
	const unreadable = { kind: "failed", reason: "invalid-file" } as const;
	assert.deepEqual(states({ claudeState: claudeState(5), snapshot: unreadable, agy: agyFound(0.5) }), [
		"ok",
		"ok",
		"error",
		"missing",
	]);
	const endless = snapshot({ "gemini-app": provider(33, { fetchedAt: Number.POSITIVE_INFINITY }) });
	assert.deepEqual(states({ snapshot: endless }), ["missing", "missing", "missing", "missing"]);
	assert.deepEqual(states({ claudeState: unreadable, snapshot: broken }), ["error", "missing", "ok", "missing"]);
});

const RESETS_AT = "2026-12-22T13:00:00Z";

/** A window of Claude's usage answer. */
function claudeBucket(utilization: unknown, more: object = {}) {
	return { utilization, resets_at: RESETS_AT, ...more };
}

/** A model's weekly limit in the answer's `limits`. */
function scopedLimit(name: unknown, percent: unknown, more: object = {}) {
	return {
		kind: "weekly_scoped",
		percent,
		resets_at: RESETS_AT,
		scope: { model: { display_name: name } },
		...more,
	};
}

/** What is used of each window the answer has, by kind. */
function claudeLeft(data: unknown) {
	return claudeOAuthCandidate(data, NOW)?.windows.map(({ kind, remaining }) => [kind, remaining]);
}

it("T058 reads Claude's plan windows, the precise use first, with their resets", () => {
	const usage = { seven_day: claudeBucket(30), five_hour: claudeBucket(12, { utilization_precise: 12.5 }) };
	assert.deepEqual(claudeOAuthCandidate(usage, NOW), {
		source: "claude-oauth",
		observedAtMs: NOW,
		windows: [
			{ kind: "5h", remaining: 87.5, resetsAtMs: NOW + HOUR, active: true },
			{ kind: "wk", remaining: 70, resetsAtMs: NOW + HOUR, active: true },
		],
	});
	assert.deepEqual(claudeLeft({ five_hour: claudeBucket(12, { utilization_precise: "PLANTED" }) }), [["5h", 88]]);
	for (const resets_at of ["PLANTED", "5", "1960-01-01T00:00:00Z", 5, null, undefined]) {
		const read = claudeOAuthCandidate({ five_hour: claudeBucket(1, { resets_at }) }, NOW);
		assert.equal(read?.windows[0]?.resetsAtMs, null, String(resets_at));
	}
});

it("T058 reads the known models' weekly limits in a fixed order, and no other's", () => {
	const limits = [
		scopedLimit("Claude Fable 5.2", 40),
		scopedLimit("haiku", 30),
		scopedLimit("Sonnet 5.5", 20, { percent_precise: 20.5 }),
		scopedLimit("Opus", 10),
		scopedLimit("Opus", 15),
		scopedLimit("PLANTED", 99),
		scopedLimit("PLANTED-Opus", 98),
		scopedLimit("Opus PLANTED", 97),
		scopedLimit(null, 96),
		{ ...scopedLimit("Opus", 95), kind: "five_hour_scoped" },
	];
	const expected = [
		["wk", 95],
		["wk-opus", 85],
		["wk-sonnet", 79.5],
		["wk-haiku", 70],
		["wk-fable", 60],
	];
	const usage = { seven_day: claudeBucket(5), limits, seven_day_opus: claudeBucket(94) };
	assert.deepEqual(claudeLeft(usage), expected);
	const filler = Array(32).fill({ kind: "other" });
	assert.equal(claudeLeft({ limits: [...filler, scopedLimit("Opus", 1)] }), undefined, "past the first 32");
});

it("T058 falls back to the older per-model fields only without any scoped limit", () => {
	const older = {
		seven_day_fable: claudeBucket(4),
		seven_day_haiku: claudeBucket(3),
		seven_day_sonnet: claudeBucket(2, { utilization_precise: 2.5 }),
		seven_day_opus: claudeBucket(1),
		seven_day_PLANTED: claudeBucket(99),
	};
	const expected = [
		["wk-opus", 99],
		["wk-sonnet", 97.5],
		["wk-haiku", 97],
		["wk-fable", 96],
	];
	assert.deepEqual(claudeLeft(older), expected);
	assert.deepEqual(claudeLeft({ ...older, limits: [{ kind: "session" }] }), expected);
	assert.equal(claudeLeft({ ...older, limits: [scopedLimit("PLANTED", 5)] }), undefined);
});

it("T058 drops values out of range and every text, and passes the page's schema", () => {
	for (const used of [-1, 100.1, Number.NaN, Number.POSITIVE_INFINITY, "5", null, undefined]) {
		assert.equal(claudeLeft({ five_hour: claudeBucket(used), limits: [scopedLimit("Opus", used)] }), undefined);
	}
	for (const data of [undefined, null, "PLANTED", [], {}, { five_hour: "PLANTED" }, { limits: "PLANTED" }])
		assert.equal(claudeLeft(data), undefined);
	assert.equal(claudeLeft(Object.create({ five_hour: claudeBucket(5) })), undefined, "inherited");
	assert.equal(claudeOAuthCandidate({ five_hour: claudeBucket(5) }, Number.NaN), undefined);
	const note = { note: "PLANTED" };
	const models = ["Opus", "Sonnet", "Haiku", "Fable"].map((name) => scopedLimit(name, 100, note));
	const usage = { ...note, five_hour: claudeBucket(0, note), seven_day: claudeBucket(100, note), limits: models };
	const candidate = claudeOAuthCandidate(usage, NOW);
	assert.ok(candidate !== undefined);
	const track = quotaTrack("claude-code", candidate, NOW);
	assert.equal(track.windows.length, 6);
	assert.deepEqual([track.summaryPercent, track.level], [0, "crit"], "a model's limit counts too");
	const view = { ...evaluateQuota(NOTHING, NOW) };
	const [, ...others] = view.tracks;
	view.tracks = [track, ...others];
	assert.equal(checkValue(QuotaSnapshotView, view), undefined);
	assert.ok(!JSON.stringify(view).includes("PLANTED"));
});

/** Claude's own answer with `used` percent of the 5h window used, `ageMs` old. */
function claudeFound(used: number, ageMs = 0): QuotaInputs["claudeOAuth"] {
	const candidate = claudeOAuthCandidate({ five_hour: claudeBucket(used) }, NOW - ageMs);
	assert.ok(candidate !== undefined);
	return { kind: "found", candidate };
}

it("T059 takes the newest of Claude's three observations, its own answer when they are as new", () => {
	const saved = (ageMs: number) => snapshot({ "claude-code": provider(44, { fetchedAt: NOW - ageMs }) });
	const sourceOf = (oauthAgeMs: number, stateAgeMs: number, savedAgeMs: number) =>
		trackOf("claude-code", {
			claudeOAuth: claudeFound(20, oauthAgeMs),
			claudeState: claudeState(30, NOW - stateAgeMs),
			snapshot: saved(savedAgeMs),
		}).source;
	assert.equal(sourceOf(0, 0, 0), "claude-oauth");
	assert.equal(sourceOf(0, MINUTE, MINUTE), "claude-oauth");
	assert.equal(sourceOf(MINUTE, 0, 0), "claude-statusline");
	assert.equal(sourceOf(MINUTE, MINUTE, 0), "snapshot-file");
	assert.equal(sourceOf(MINUTE, MINUTE, 2 * MINUTE), "claude-oauth");
	assert.equal(trackOf("claude-code", { claudeOAuth: claudeFound(20) }).summaryPercent, 80);
});

it("T059 falls back to the files when Claude's answer fails, else says safely why there is none", () => {
	const reasons = [
		["not-signed-in", "missing"],
		["credentials-expired", "missing"],
		["request-failed", "error"],
		["timeout", "error"],
		["too-large", "error"],
		["parse-error", "error"],
		["unsafe-permissions", "error"],
		["invalid-file", "error"],
	] as const;
	for (const [reason, status] of reasons) {
		const claudeOAuth = { kind: "failed", reason } as const;
		const filed = trackOf("claude-code", { claudeOAuth, claudeState: claudeState(30) });
		assert.deepEqual([filed.status, filed.source, filed.summaryPercent], ["ok", "claude-statusline", 70]);
		const saved = trackOf("claude-code", { claudeOAuth, snapshot: snapshot({ "claude-code": provider(44) }) });
		assert.deepEqual([saved.status, saved.source, saved.summaryPercent], ["ok", "snapshot-file", 44]);
		const none = trackOf("claude-code", { claudeOAuth, claudeState: { kind: "failed", reason: "too-large" } });
		assert.deepEqual([none.status, none.reason, none.source], [status, reason, "none"]);
	}
});

it("T059 goes by the files alone while Claude's answer is pending, as when it is switched off", () => {
	const claudeOAuth = { kind: "pending" } as const;
	const filed = trackOf("claude-code", { claudeOAuth, claudeState: claudeState(30) });
	assert.deepEqual([filed.source, filed.summaryPercent], ["claude-statusline", 70]);
	const broken = trackOf("claude-code", { claudeOAuth, claudeState: { kind: "failed", reason: "invalid-file" } });
	assert.deepEqual([broken.status, broken.reason], ["error", "invalid-file"]);
	const none = trackOf("claude-code", { claudeOAuth });
	assert.deepEqual([none.status, none.reason], ["missing", "no-data"]);
});
