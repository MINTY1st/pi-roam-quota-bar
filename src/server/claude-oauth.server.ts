// Claude's quota from its own usage answer, asked with the credentials Claude Code keeps: they are read only, never
// renewed or written, and an answer is parsed and dropped. A failure is a closed code.

import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { claudeOAuthCandidate, type FileFailure, fieldOf, isMissing, parseJson } from "../domain/quota.ts";
import { createProbe, type Probe, type ProbeOutcome, type ProbeUser } from "./probe.server.ts";
import { isPrivate, readPrivateFile } from "./source.server.ts";

/** What the adapter reaches outside: a test gives its own. */
export type ClaudeOAuthOutside = { readonly fetch: typeof fetch; readonly now: () => number };

const OUTSIDE: ClaudeOAuthOutside = { fetch: (url, options) => globalThis.fetch(url, options), now: Date.now };

const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";
const CREDENTIALS_BYTES = 64 * 1024;
const ANSWER_BYTES = 256 * 1024;
const TIMEOUT_MS = 10_000;

/** The probe of Claude's usage, with the credentials in `user`'s home. */
export function claudeOAuthProbe(user: ProbeUser, outside: ClaudeOAuthOutside = OUTSIDE): Probe {
	return createProbe((signal) => readClaude(user, outside, signal), outside.now);
}

async function readClaude(
	{ home }: ProbeUser,
	outside: ClaudeOAuthOutside,
	signal: AbortSignal,
): Promise<ProbeOutcome> {
	if (signal.aborted) return STOPPED;
	const credentials = await readCredentials(join(home, ".claude"));
	if (signal.aborted) return STOPPED;
	if (credentials.kind === "failed") return credentials;
	if (credentials.expiresAtMs <= outside.now()) return { kind: "failed", reason: "credentials-expired" };
	const timeout = AbortSignal.timeout(TIMEOUT_MS);
	try {
		return await askUsage(credentials.token, outside, AbortSignal.any([signal, timeout]));
	} catch {
		// What was thrown is never looked at: it could quote the request.
		if (signal.aborted) return STOPPED;
		return { kind: "failed", reason: timeout.aborted ? "timeout" : "request-failed" };
	}
}

const STOPPED: ProbeOutcome = { kind: "stopped" };

/** Claude's answer as an outcome; throws when none comes, or `signal` ends it. */
async function askUsage(token: string, outside: ClaudeOAuthOutside, signal: AbortSignal): Promise<ProbeOutcome> {
	const headers = {
		Authorization: `Bearer ${token}`,
		"anthropic-beta": "oauth-2025-04-20",
		Accept: "application/json",
	};
	// Following a redirect could hand the token to another address.
	const response = await outside.fetch(USAGE_URL, { method: "GET", redirect: "error", headers, signal });
	if (!response.ok) {
		dropBody(response);
		const refused = response.status === 401 || response.status === 403;
		return { kind: "failed", reason: refused ? "not-signed-in" : "request-failed" };
	}
	const text = await answerWithin(response, ANSWER_BYTES);
	if (text === undefined) return { kind: "failed", reason: "too-large" };
	const candidate = claudeOAuthCandidate(parseJson(text), outside.now());
	return candidate === undefined ? { kind: "failed", reason: "parse-error" } : { kind: "found", candidate };
}

/** Ends an answer nobody reads, whether or not its connection still stands. */
function dropBody({ body }: Response): void {
	body?.cancel().catch(() => undefined);
}

/** The answer's text; undefined, and the rest left unread, once it is longer than `maxBytes` or says it is. */
async function answerWithin(response: Response, maxBytes: number): Promise<string | undefined> {
	if (Number(response.headers.get("content-length")) > maxBytes) {
		dropBody(response);
		return undefined;
	}
	const chunks: Uint8Array[] = [];
	let length = 0;
	for await (const chunk of response.body ?? []) {
		length += chunk.length;
		if (length > maxBytes) return undefined;
		chunks.push(chunk);
	}
	return Buffer.concat(chunks).toString("utf8");
}

type CredentialsFailure = { readonly kind: "failed"; readonly reason: FileFailure | "not-signed-in" };
type Credentials =
	| { readonly kind: "found"; readonly token: string; readonly expiresAtMs: number }
	| CredentialsFailure;

const NOT_SIGNED_IN: CredentialsFailure = { kind: "failed", reason: "not-signed-in" };
const UNSAFE: CredentialsFailure = { kind: "failed", reason: "unsafe-permissions" };

/** The access token Claude Code keeps in `folder`, and until when it holds; nothing else in the file is looked at. */
async function readCredentials(folder: string): Promise<Credentials> {
	const refused = await refusedFolder(folder);
	if (refused !== undefined) return refused;
	const read = await readPrivateFile(join(folder, ".credentials.json"), CREDENTIALS_BYTES);
	if (read.kind === "missing") return NOT_SIGNED_IN;
	if (read.kind === "failed") return read;
	const login = fieldOf(read.data, "claudeAiOauth");
	const token = fieldOf(login, "accessToken");
	const expiresAt = fieldOf(login, "expiresAt");
	const expiresAtMs = typeof expiresAt === "number" ? expiresAt : Number.POSITIVE_INFINITY;
	return isToken(token) ? { kind: "found", token, expiresAtMs } : NOT_SIGNED_IN;
}

/** Why nothing in `folder` is read: it is missing, a link, or others can change it. Claude Code lets others list it. */
async function refusedFolder(folder: string): Promise<CredentialsFailure | undefined> {
	try {
		const stats = await lstat(folder);
		return stats.isDirectory() && isPrivate(stats, OTHERS_WRITE) ? undefined : UNSAFE;
	} catch (error) {
		return isMissing(error) ? NOT_SIGNED_IN : UNSAFE;
	}
}

const OTHERS_WRITE = 0o022;

/** A text that can stand in a header: neither empty nor endless, with no control characters. */
function isToken(value: unknown): value is string {
	return typeof value === "string" && value.trim() !== "" && value.length <= 8192 && !/\p{Cc}/u.test(value);
}
