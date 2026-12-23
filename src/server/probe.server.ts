// What the adapters share: when each asks again, and the few variables a command gets.

import { isAbsolute } from "node:path";
import type { ProbeFailure, ProbeRead } from "../domain/quota.ts";

/** What a run came to; stopped: its signal ended it, which says nothing about the quota. */
export type ProbeOutcome = Exclude<ProbeRead, { readonly kind: "pending" }> | { readonly kind: "stopped" };

/** The user a command runs as: their home folder and name. */
export type ProbeUser = { readonly home: string; readonly user: string };

/** A command asked for its quota at most as often as its last answer allows. */
export type Probe = {
	/** The last answer; pending until there is one. */
	latest(): ProbeRead;
	/** Runs the command if it is due; a call while it runs waits for that run. Never rejects. */
	refresh(signal: AbortSignal): Promise<void>;
};

const MINUTE_MS = 60_000;
const ANSWER_KEPT_MS = 5 * MINUTE_MS;

/** The probe of `run`, with the clock `now`. */
export function createProbe(run: (signal: AbortSignal) => Promise<ProbeOutcome>, now: () => number): Probe {
	let latest: ProbeRead = { kind: "pending" };
	let dueAtMs = 0;
	let failuresInRow = 0;
	let running: Promise<void> | undefined;
	const runOnce = async (signal: AbortSignal) => {
		const outcome = await run(signal);
		if (outcome.kind === "stopped") return;
		latest = outcome;
		failuresInRow = outcome.kind === "found" ? 0 : failuresInRow + 1;
		dueAtMs = now() + (outcome.kind === "found" ? ANSWER_KEPT_MS : waitAfter(outcome.reason, failuresInRow));
	};
	return {
		latest: () => latest,
		refresh: (signal) => {
			if (running === undefined && now() < dueAtMs) return Promise.resolve();
			running ??= runOnce(signal).finally(() => {
				running = undefined;
			});
			return running;
		},
	};
}

/** The failures that asking again doesn't end: a person, or the command's own next run, must put them right. */
const FIXED_ELSEWHERE: ReadonlySet<ProbeFailure> = new Set([
	"not-signed-in",
	"credentials-expired",
	"unsafe-permissions",
	"invalid-file",
]);

/** How long to wait after the last of `failuresInRow` failures: what a person must fix first is asked again less often. */
function waitAfter(reason: ProbeFailure, failuresInRow: number): number {
	if (reason === "not-installed") return 10 * MINUTE_MS;
	if (FIXED_ELSEWHERE.has(reason)) return 5 * MINUTE_MS;
	return Math.min(MINUTE_MS * 2 ** (failuresInRow - 1), 5 * MINUTE_MS);
}

/**
 * The variables a command gets of the server's `from`: a fixed few, so that no API key, token or setting of another
 * tool's reaches it.
 */
export function commandEnvironment(from: NodeJS.ProcessEnv, { home, user }: ProbeUser): Record<string, string> {
	const passed = PASSED_VARIABLES.flatMap((name) => {
		const value = from[name];
		return value === undefined || value === "" ? [] : [[name, value] as const];
	});
	const temporary = from.TMPDIR;
	return {
		PATH: "/usr/local/bin:/usr/bin:/bin",
		...Object.fromEntries(passed),
		...(temporary !== undefined && isAbsolute(temporary) ? { TMPDIR: temporary } : {}),
		HOME: home,
		USER: user,
		LOGNAME: user,
		LANG: "C.UTF-8",
		LC_ALL: "C.UTF-8",
		NO_COLOR: "1",
	};
}

const PASSED_VARIABLES = ["PATH", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"];
