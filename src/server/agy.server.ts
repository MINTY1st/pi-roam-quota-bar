// Antigravity's quota from its own command, `agy usage --json`: what it prints is parsed and dropped, and a failure is
// a closed code.

import {
	ProgramFailed,
	type ProgramFailure,
	type ProgramOutput,
	runProgram,
} from "@earendil-works/pi-roam/v1/server/shell-env";
import { agyCandidate, agyGroups, parseJson } from "../domain/quota.ts";
import { commandEnvironment, createProbe, type Probe, type ProbeOutcome, type ProbeUser } from "./probe.server.ts";

/** What the adapter reaches outside: a test gives its own. */
export type AgyOutside = {
	readonly runProgram: typeof runProgram;
	readonly environment: NodeJS.ProcessEnv;
	readonly now: () => number;
};

const OUTSIDE: AgyOutside = { runProgram, environment: process.env, now: Date.now };

/** The probe of `agy usage --json`, run as `user`. */
export function agyProbe(user: ProbeUser, outside: AgyOutside = OUTSIDE): Probe {
	return createProbe((signal) => readAgy(user, outside, signal), outside.now);
}

async function readAgy(user: ProbeUser, outside: AgyOutside, signal: AbortSignal): Promise<ProbeOutcome> {
	try {
		const output = await outside.runProgram("agy", ["usage", "--json"], {
			env: commandEnvironment(outside.environment, user),
			cwd: user.home,
			timeoutMs: 30_000,
			maxBytes: 1024 * 1024,
			signal,
			texts: FAILURE_TEXTS,
		});
		return outcomeOf(output, outside.now());
	} catch (error) {
		return error instanceof ProgramFailed ? FAILURES[error.reason] : { kind: "failed", reason: "exec-failed" };
	}
}

const FAILURES: Readonly<Record<ProgramFailure, ProbeOutcome>> = {
	start: { kind: "failed", reason: "not-installed" },
	long: { kind: "failed", reason: "timeout" },
	much: { kind: "failed", reason: "too-large" },
	stopped: { kind: "stopped" },
};

/** The ended command as an outcome: signed out, it exits with 1 and says so on stderr, which is only tested for that. */
function outcomeOf({ code, stdout, stderr }: ProgramOutput, observedAtMs: number): ProbeOutcome {
	const printed = stdout.toString("utf8");
	const answer = answerIn(printed);
	const candidate = agyCandidate(answer, observedAtMs);
	if (candidate !== undefined) return { kind: "found", candidate };
	const asksSignIn = SIGN_IN_HINT.test(printed) || SIGN_IN_HINT.test(stderr.toString("utf8"));
	if (agyGroups(answer) === undefined && asksSignIn) return { kind: "failed", reason: "not-signed-in" };
	return { kind: "failed", reason: code === 0 ? "parse-error" : "exec-failed" };
}

/** How `agy` asks for a sign-in, in place of the groups. */
const SIGN_IN_HINT = /sign(?:ed)? ?in|log(?:ged)? ?in|unauth/i;

/** `runProgram` wants a text per failure; only the failure's reason is ever read. */
const FAILURE_TEXTS = { start: "agy: start", long: "agy: long", much: "agy: much", stopped: "agy: stopped" };

/** The JSON `agy` printed, from the first line that starts with a brace: log lines may stand before it. */
function answerIn(printed: string): unknown {
	const start = printed.search(/^[ \t]*\{/m);
	return start === -1 ? undefined : parseJson(printed.slice(start));
}
