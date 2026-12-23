// Raw observations into the four tracks the page shows. Pure: no I/O, no clock, no state.

import type {
	QuotaCompany,
	QuotaLevel,
	QuotaReasonCode,
	QuotaSnapshotView,
	QuotaSourceKind,
	QuotaTrackId,
	QuotaTrackView,
	QuotaWindowKind,
	QuotaWindowView,
} from "../own.ts";

/** One quota window as a source gave it, its values not checked yet. */
export type QuotaWindowInput = {
	readonly kind: QuotaWindowKind;
	readonly remaining: unknown;
	readonly resetsAtMs: unknown;
	readonly active: boolean;
};

/** What one source observed. */
export type QuotaCandidate = {
	readonly source: QuotaSourceKind;
	readonly observedAtMs: number;
	readonly windows: readonly QuotaWindowInput[];
};

/** A track's observation, or why there is none. */
export type QuotaObservation = QuotaCandidate | { readonly source: "none"; readonly reason: QuotaReasonCode };

/** Why a file gave nothing though it is there. */
export type FileFailure = Extract<QuotaReasonCode, "unsafe-permissions" | "too-large" | "invalid-file">;

/** A state file as read: its JSON, or why there is none. */
export type FileRead =
	| { readonly kind: "found"; readonly data: unknown }
	| { readonly kind: "missing" }
	| { readonly kind: "failed"; readonly reason: FileFailure };

/** Why a command gave no quota. */
export type ProbeFailure = Extract<
	QuotaReasonCode,
	"not-installed" | "not-signed-in" | "timeout" | "too-large" | "parse-error" | "exec-failed"
>;

/** A command's last answer; pending: it hasn't answered yet. */
export type ProbeRead =
	| { readonly kind: "found"; readonly candidate: QuotaCandidate }
	| { readonly kind: "failed"; readonly reason: ProbeFailure }
	| { readonly kind: "pending" };

/** Everything the four tracks are worked out from. */
export type QuotaInputs = {
	readonly claudeState: FileRead;
	readonly snapshot: FileRead;
	readonly agy: ProbeRead;
	readonly codex: ProbeRead;
};

const COMPANIES: Readonly<Record<QuotaTrackId, QuotaCompany>> = {
	"claude-code": "claude",
	"google-agy": "google",
	"google-gemini-app": "google",
	"openai-codex": "gpt",
};

/** The four tracks, always all of them and in this order. */
export function evaluateQuota(inputs: QuotaInputs, nowMs: number): QuotaSnapshotView {
	const { claudeState, snapshot, agy, codex } = inputs;
	const claude = newerOf(claudeCandidate(claudeState), snapshotCandidate(snapshot, "claude-code", planWindow));
	const antigravity = newerOf(probed(agy), snapshotCandidate(snapshot, "antigravity", geminiWindow));
	const geminiApp = snapshotCandidate(snapshot, "gemini-app", activePlanWindow);
	const openai = newerOf(probed(codex), snapshotCandidate(snapshot, "openai-codex", planWindow));
	return {
		version: 1,
		evaluatedAtMs: nowMs,
		tracks: [
			quotaTrack("claude-code", claude ?? nothingOf(claudeState, snapshot), nowMs),
			quotaTrack("google-agy", antigravity ?? nothingOf(agy, snapshot), nowMs),
			quotaTrack("google-gemini-app", geminiApp ?? nothingOf(snapshot), nowMs),
			quotaTrack("openai-codex", openai ?? nothingOf(codex, snapshot), nowMs),
		],
	};
}

/** Claude's plan windows in `claude-code.json`; its per-model and estimated windows are not read. */
function claudeCandidate(read: FileRead): QuotaCandidate | undefined {
	const data = read.kind === "found" ? read.data : undefined;
	const limits = fieldOf(data, "limits");
	const windows = CLAUDE_LIMITS.flatMap(([key, kind]): QuotaWindowInput[] => {
		const used = fieldOf(fieldOf(limits, key), "used");
		if (typeof used !== "number") return [];
		const resetsAt = fieldOf(fieldOf(limits, key), "resetsAt");
		const resetsAtMs = typeof resetsAt === "number" ? resetsAt * 1000 : null;
		return [{ kind, remaining: 100 - used, resetsAtMs, active: true }];
	});
	return candidateOf("claude-statusline", fieldOf(data, "observedAt"), windows);
}

const CLAUDE_LIMITS = [
	["five_hour", "5h"],
	["seven_day", "wk"],
] as const;

/** Antigravity's own Gemini windows in what `agy usage --json` printed. */
export function agyCandidate(data: unknown, observedAtMs: number): QuotaCandidate | undefined {
	const gemini = agyGroups(data)?.filter((group) => isGemini(fieldOf(group, "name")));
	const buckets = gemini?.flatMap((group) => listOf(fieldOf(group, "buckets"))) ?? [];
	const windows = buckets.flatMap((bucket): QuotaWindowInput[] => {
		const kind = AGY_WINDOWS.get(fieldOf(bucket, "window"));
		const fraction = fieldOf(bucket, "remaining_fraction");
		if (kind === undefined || typeof fraction !== "number" || fieldOf(bucket, "disabled") === true) return [];
		const resetTime = fieldOf(bucket, "reset_time");
		const resetsAtMs = typeof resetTime === "string" ? Date.parse(resetTime) : null;
		return [{ kind, remaining: fraction * 100, resetsAtMs, active: true }];
	});
	return candidateOf("agy-cli", observedAtMs, windows);
}

/** The plan windows in Codex's answer to `account/rateLimits/read`. */
export function codexCandidate(data: unknown, observedAtMs: number): QuotaCandidate | undefined {
	const limits = codexLimits(data);
	const windows = ["primary", "secondary"].flatMap((name): QuotaWindowInput[] => {
		const window = fieldOf(limits, name);
		const kind = CODEX_WINDOWS.get(fieldOf(window, "windowDurationMins"));
		const used = fieldOf(window, "usedPercent");
		if (kind === undefined || typeof used !== "number") return [];
		return [{ kind, remaining: 100 - used, resetsAtMs: millisecondsOf(fieldOf(window, "resetsAt")), active: true }];
	});
	return candidateOf("codex-app-server", observedAtMs, windows);
}

/** Codex's own limit; any other (a spend limit, code review) is not the plan's. */
function codexLimits(data: unknown): unknown {
	const own = fieldOf(fieldOf(data, "rateLimitsByLimitId"), "codex");
	if (typeof own === "object" && own !== null) return own;
	const limits = fieldOf(data, "rateLimits");
	const limitId = fieldOf(limits, "limitId") ?? "codex";
	return limitId === "codex" ? limits : undefined;
}

/** Codex's windows by their length in minutes: which of them comes first depends on the plan. */
const CODEX_WINDOWS: ReadonlyMap<unknown, QuotaWindowKind> = new Map([
	[300, "5h"],
	[10_080, "wk"],
]);

/** A time in seconds or milliseconds, in milliseconds: seconds stay below 1e12 for the next 30,000 years. */
function millisecondsOf(time: unknown): number | null {
	if (typeof time !== "number") return null;
	return time < 1e12 ? time * 1000 : time;
}

/** The model groups `agy usage --json` printed; undefined: it printed something else. */
export function agyGroups(data: unknown): readonly unknown[] | undefined {
	const groups = fieldOf(fieldOf(fieldOf(data, "command"), "data"), "groups");
	return Array.isArray(groups) ? groups : undefined;
}

const AGY_WINDOWS: ReadonlyMap<unknown, QuotaWindowKind> = new Map([
	["5h", "5h"],
	["weekly", "wk"],
]);

function isGemini(name: unknown): boolean {
	return typeof name === "string" && /^gemini/i.test(name);
}

function listOf(value: unknown): readonly unknown[] {
	return Array.isArray(value) ? value : [];
}

/** Which of a provider's windows count, by their scope and whether they apply now. */
type WindowFilter = (scope: unknown, active: boolean) => boolean;

const planWindow: WindowFilter = (scope) => scope === undefined;
const activePlanWindow: WindowFilter = (scope, active) => active && scope === undefined;
const geminiWindow: WindowFilter = (scope, active) =>
	active && typeof scope === "string" && scope.toLowerCase() === "gemini";

/** A provider's windows that `counts` keeps in `snapshot.json`, if its last fetch went well. */
function snapshotCandidate(read: FileRead, provider: string, counts: WindowFilter): QuotaCandidate | undefined {
	const state = read.kind === "found" ? fieldOf(fieldOf(read.data, "providers"), provider) : undefined;
	const listed = fieldOf(state, "windows");
	if (fieldOf(state, "status") !== "ok" || !Array.isArray(listed)) return undefined;
	const windows = listed.slice(0, MAX_SNAPSHOT_WINDOWS).flatMap((window: unknown): QuotaWindowInput[] => {
		const kind = fieldOf(window, "kind");
		const active = fieldOf(window, "active") !== false;
		if ((kind !== "5h" && kind !== "wk") || !counts(fieldOf(window, "scope"), active)) return [];
		const remaining = fieldOf(window, "remainingPercent");
		return [{ kind, remaining, resetsAtMs: fieldOf(window, "resetsAt"), active }];
	});
	return candidateOf("snapshot-file", fieldOf(state, "fetchedAt"), windows);
}

/** As many windows as `pi-quota-bar` keeps of a provider. */
const MAX_SNAPSHOT_WINDOWS = 8;

/** Why a track has no observation: the first of its sources that failed says it. */
function nothingOf(...reads: readonly (FileRead | ProbeRead)[]): QuotaObservation {
	const failed = reads.find((read) => read.kind === "failed");
	return { source: "none", reason: failed?.reason ?? "no-data" };
}

/** What a command observed. */
function probed(read: ProbeRead): QuotaCandidate | undefined {
	return read.kind === "found" ? read.candidate : undefined;
}

/** The newer of two observations; `first` when they are as new. */
function newerOf(first: QuotaCandidate | undefined, second: QuotaCandidate | undefined): QuotaCandidate | undefined {
	if (first === undefined || second === undefined) return first ?? second;
	return second.observedAtMs > first.observedAtMs ? second : first;
}

/**
 * A candidate, if it says when it was observed and has a window: one window per kind, 5h first, the lowest where a
 * source has several of a kind.
 */
function candidateOf(
	source: QuotaSourceKind,
	observedAtMs: unknown,
	found: readonly QuotaWindowInput[],
): QuotaCandidate | undefined {
	const windows = WINDOW_KINDS.flatMap((kind) => {
		const [first, ...rest] = found.filter((window) => window.kind === kind);
		return first === undefined ? [] : [rest.reduce(lowerOf, first)];
	});
	if (typeof observedAtMs !== "number" || !Number.isFinite(observedAtMs) || observedAtMs <= 0 || windows.length === 0)
		return undefined;
	return { source, observedAtMs, windows };
}

const WINDOW_KINDS: readonly QuotaWindowKind[] = ["5h", "wk"];

/** The window with less left; one with an unknown rest gives way. */
function lowerOf(first: QuotaWindowInput, second: QuotaWindowInput): QuotaWindowInput {
	const left = ({ remaining, active }: QuotaWindowInput) =>
		shownPercent(remaining, active) ?? Number.POSITIVE_INFINITY;
	return left(second) < left(first) ? second : first;
}

/** JSON text's value without prototype keys at any depth; undefined: it is no JSON. */
export function parseJson(text: string): unknown {
	try {
		return JSON.parse(text, (key, value: unknown) => (PROTOTYPE_KEYS.has(key) ? undefined : value));
	} catch {
		return undefined;
	}
}

const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

/** `value`'s own field `key`, if it is an object with one: never something inherited. */
export function fieldOf(value: unknown, key: string): unknown {
	if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
	return (value as Readonly<Record<string, unknown>>)[key];
}

/** How old an observation may be and still count as the quota now. */
const STALE_AFTER_MS = 30 * 60 * 1000;

/** The track the page shows for an observation at `nowMs`. */
export function quotaTrack(id: QuotaTrackId, observation: QuotaObservation, nowMs: number): QuotaTrackView {
	const track = { id, company: COMPANIES[id], source: observation.source };
	if (!("windows" in observation)) {
		const { reason } = observation;
		return {
			...track,
			status: MISSING_REASONS.has(reason) ? "missing" : "error",
			reason,
			observedAtMs: null,
			summaryPercent: null,
			level: "none",
			windows: [],
		};
	}
	const { observedAtMs } = observation;
	const windows = observation.windows.map((window) => windowView(window, nowMs));
	if (nowMs - observedAtMs > STALE_AFTER_MS || windows.every(({ pastReset }) => pastReset)) {
		return { ...track, status: "stale", reason: "stale", observedAtMs, summaryPercent: null, level: "none", windows };
	}
	const known = windows.flatMap(({ remainingPercent }) => (remainingPercent === null ? [] : [remainingPercent]));
	const summaryPercent = known.length === 0 ? null : Math.min(...known);
	const level = levelOf(summaryPercent);
	return { ...track, status: "ok", reason: "none", observedAtMs, summaryPercent, level, windows };
}

/** How low a percent is. */
export function levelOf(percent: number | null): QuotaLevel {
	if (percent === null) return "none";
	if (percent <= 10) return "crit";
	return percent <= 25 ? "warn" : "ok";
}

/** The reasons that say there is no quota to read, rather than that reading it went wrong. */
const MISSING_REASONS: ReadonlySet<QuotaReasonCode> = new Set(["not-installed", "not-signed-in", "no-data"]);

/** A window as shown: past its reset, what is left isn't known (never assumed to be 100%). */
function windowView({ kind, remaining, resetsAtMs, active }: QuotaWindowInput, nowMs: number): QuotaWindowView {
	const resets = typeof resetsAtMs === "number" && Number.isFinite(resetsAtMs) && resetsAtMs > 0 ? resetsAtMs : null;
	const pastReset = resets !== null && resets <= nowMs;
	return { kind, remainingPercent: pastReset ? null : shownPercent(remaining, active), resetsAtMs: resets, pastReset };
}

/** A quota's remaining percent as shown: 0 only when it is used up; null: not known. */
export function shownPercent(remaining: unknown, active: boolean): number | null {
	if (!active || typeof remaining !== "number" || !Number.isFinite(remaining)) return null;
	const clamped = Math.min(100, Math.max(0, remaining));
	return clamped > 0 && clamped < 1 ? 1 : Math.round(clamped);
}

/** Whether a system error says that a file or program isn't there. */
export function isMissing(error: unknown): boolean {
	return error instanceof Error && fieldOf(error, "code") === "ENOENT";
}
