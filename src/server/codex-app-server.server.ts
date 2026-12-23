// Codex's quota from its own server, `codex app-server`, over JSON-RPC lines on its input and output: started for one
// read and ended at once. `runProgram` closes a program's input, so this starts the process itself.

import { type ChildProcessByStdio, type SpawnOptionsWithStdioTuple, type StdioPipe, spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { StringDecoder } from "node:string_decoder";
import { codexCandidate, fieldOf, isMissing, type ProbeFailure, parseJson } from "../domain/quota.ts";
import { commandEnvironment, createProbe, type Probe, type ProbeOutcome, type ProbeUser } from "./probe.server.ts";

type Codex = ChildProcessByStdio<Writable, Readable, Readable>;

/** What the adapter reaches outside: a test gives its own. */
export type CodexOutside = {
	readonly spawn: (
		file: string,
		words: readonly string[],
		options: SpawnOptionsWithStdioTuple<StdioPipe, StdioPipe, StdioPipe>,
	) => Codex;
	readonly environment: NodeJS.ProcessEnv;
	readonly now: () => number;
};

const OUTSIDE: CodexOutside = { spawn, environment: process.env, now: Date.now };

/** The probe of `codex app-server`, run as `user`. */
export function codexProbe(user: ProbeUser, outside: CodexOutside = OUTSIDE): Probe {
	return createProbe((signal) => readCodex(user, outside, signal), outside.now);
}

async function readCodex(user: ProbeUser, outside: CodexOutside, signal: AbortSignal): Promise<ProbeOutcome> {
	if (signal.aborted) return { kind: "stopped" };
	const codex = outside.spawn("codex", ["app-server", "--listen", "stdio://"], {
		cwd: user.home,
		env: commandEnvironment(outside.environment, user),
		stdio: ["pipe", "pipe", "pipe"],
		shell: false,
		detached: POSIX,
		windowsHide: true,
	});
	return new Promise((resolve) => {
		let settled = false;
		const settle = (outcome: ProbeOutcome, end: (codex: Codex) => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(deadline);
			signal.removeEventListener("abort", stop);
			end(codex);
			resolve(outcome);
		};
		const finish = (outcome: ProbeOutcome) => settle(outcome, endGently);
		const stop = () => settle({ kind: "stopped" }, endNow);
		const deadline = setTimeout(() => settle(failed("timeout"), endNow), DEADLINE_MS);
		signal.addEventListener("abort", stop, { once: true });
		const hear = exchange((message) => send(codex, message), outside.now, finish);
		const tooLarge = () => settle(failed("too-large"), endNow);
		codex.stdout.on("data", within(MAX_OUTPUT_BYTES, tooLarge));
		codex.stderr.on("data", within(MAX_ERROR_BYTES, tooLarge));
		codex.stdout.on("data", linesInto(hear, tooLarge));
		codex.on("error", (error) => finish(failed(isMissing(error) ? "not-installed" : "exec-failed")));
		codex.on("close", () => finish(failed("exec-failed")));
		codex.stdin.on("error", () => {}); // It ended before it read everything: its close says so.
		send(codex, INITIALIZE);
	});
}

function failed(reason: ProbeFailure): ProbeOutcome {
	return { kind: "failed", reason };
}

const INITIALIZE = {
	id: 1,
	method: "initialize",
	params: { clientInfo: { name: "minty-quota-bar", version: "0.1.0" } },
};

function send(codex: Codex, message: object): void {
	codex.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
}

/** What to do with each line Codex says: its answers move the exchange on, everything else is passed over. */
function exchange(
	reply: (message: object) => void,
	now: () => number,
	finish: (outcome: ProbeOutcome) => void,
): (line: string) => void {
	return (line) => {
		const message = parseJson(line);
		if (fieldOf(message, "method") !== undefined) return; // a notification, or a request of its own
		const id = fieldOf(message, "id");
		const error = fieldOf(message, "error");
		if ((id === 1 || id === 2) && error !== undefined) {
			finish(failed(asksForSignIn(error) ? "not-signed-in" : "exec-failed"));
		} else if (id === 1) {
			reply({ method: "initialized" });
			reply({ id: 2, method: "account/rateLimits/read", params: {} });
		} else if (id === 2) {
			const candidate = codexCandidate(fieldOf(message, "result"), now());
			finish(candidate === undefined ? failed("parse-error") : { kind: "found", candidate });
		}
	};
}

/** Whether a refusal is for want of a sign-in; its text goes no further. */
function asksForSignIn(error: unknown): boolean {
	const text = fieldOf(error, "message");
	return typeof text === "string" && /auth|sign(?:ed)? ?in|log(?:ged)? ?in/i.test(text);
}

/** Counts the bytes of an output, and calls `exceeded` once they pass `maxBytes`. */
function within(maxBytes: number, exceeded: () => void): (chunk: Buffer) => void {
	let bytes = 0;
	return (chunk) => {
		bytes += chunk.length;
		if (bytes > maxBytes) exceeded();
	};
}

/** Splits an output into lines for `hear`, up to `MAX_LINES`; a line without its end waits for the rest. */
function linesInto(hear: (line: string) => void, exceeded: () => void): (chunk: Buffer) => void {
	const decoder = new StringDecoder("utf8");
	let rest = "";
	let heard = 0;
	return (chunk) => {
		const lines = (rest + decoder.write(chunk)).split("\n");
		rest = lines.pop() ?? "";
		for (const line of lines) {
			heard += 1;
			if (heard > MAX_LINES) return exceeded();
			hear(line);
		}
	};
}

const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;
const MAX_LINES = 64;

/** Where the process gets a group of its own, ended whole. */
const POSIX = process.platform !== "win32";
const DEADLINE_MS = 12_000;
const GRACE_MS = 200;

/** Asks Codex to end, and kills what is left of it a moment later; the server's own end doesn't wait for that. */
function endGently(codex: Codex): void {
	codex.stdin.end();
	signalAll(codex, "SIGTERM");
	setTimeout(() => endNow(codex), GRACE_MS).unref();
}

/** Kills Codex and what it started, and drops what they still say. */
function endNow(codex: Codex): void {
	signalAll(codex, "SIGKILL");
	for (const stream of [codex.stdin, codex.stdout, codex.stderr]) stream.destroy();
}

function signalAll(codex: Codex, signal: NodeJS.Signals): void {
	try {
		if (POSIX && codex.pid !== undefined) process.kill(-codex.pid, signal);
		else codex.kill(signal);
	} catch {
		// Gone already.
	}
}
