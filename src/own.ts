// What the server tells the page: closed enums, numbers and booleans only. There is no free text on purpose, so a
// token, an account ID, a path or an exception's words can't reach the page.

import { arr, bool, int, lit, method, nul, num, obj, Server, type Static, union } from "@earendil-works/pi-roam/v1";
import { quotaBarPlugin } from "./plugin.ts";

export const QuotaTrackId = union([
	lit("claude-code"),
	lit("google-agy"),
	lit("google-gemini-app"),
	lit("openai-codex"),
]);
export type QuotaTrackId = Static<typeof QuotaTrackId>;

export const QuotaCompany = union([lit("claude"), lit("google"), lit("gpt")]);
export type QuotaCompany = Static<typeof QuotaCompany>;

export const QuotaSourceKind = union([
	lit("none"),
	lit("claude-oauth"),
	lit("claude-statusline"),
	lit("snapshot-file"),
	lit("agy-cli"),
	lit("codex-app-server"),
]);
export type QuotaSourceKind = Static<typeof QuotaSourceKind>;

export const QuotaStatus = union([lit("ok"), lit("missing"), lit("stale"), lit("error")]);
export type QuotaStatus = Static<typeof QuotaStatus>;

/** A plan's windows, then the weekly ones of the models known to have their own. */
export const QuotaWindowKind = union([
	lit("5h"),
	lit("wk"),
	lit("wk-opus"),
	lit("wk-sonnet"),
	lit("wk-haiku"),
	lit("wk-fable"),
]);
export type QuotaWindowKind = Static<typeof QuotaWindowKind>;

export const QuotaLevel = union([lit("ok"), lit("warn"), lit("crit"), lit("none")]);
export type QuotaLevel = Static<typeof QuotaLevel>;

export const QuotaReasonCode = union([
	lit("none"),
	lit("not-installed"),
	lit("not-signed-in"),
	lit("credentials-expired"),
	lit("timeout"),
	lit("too-large"),
	lit("invalid-file"),
	lit("unsafe-permissions"),
	lit("parse-error"),
	lit("exec-failed"),
	lit("request-failed"),
	lit("stale"),
	lit("no-data"),
]);
export type QuotaReasonCode = Static<typeof QuotaReasonCode>;

export const QuotaWindowView = obj({
	kind: QuotaWindowKind,
	remainingPercent: union([int({ min: 0, max: 100 }), nul()]),
	resetsAtMs: union([num(), nul()]),
	pastReset: bool(),
});
export type QuotaWindowView = Static<typeof QuotaWindowView>;

export const QuotaTrackView = obj({
	id: QuotaTrackId,
	company: QuotaCompany,
	source: QuotaSourceKind,
	status: QuotaStatus,
	reason: QuotaReasonCode,
	/** When the quota was observed, as its source says; never a file's mtime. */
	observedAtMs: union([num(), nul()]),
	summaryPercent: union([int({ min: 0, max: 100 }), nul()]),
	level: QuotaLevel,
	windows: arr(QuotaWindowView, { max: 6 }),
});
export type QuotaTrackView = Static<typeof QuotaTrackView>;

/** The four tracks, always in the order of `QuotaTrackId`. */
export const QuotaSnapshotView = obj({
	version: lit(1),
	evaluatedAtMs: num(),
	tracks: arr(QuotaTrackView, { min: 4, max: 4 }),
});
export type QuotaSnapshotView = Static<typeof QuotaSnapshotView>;

/** Turns the reading of Claude's usage with Claude Code's credentials on or off. */
export const SetClaudeOAuth = method(obj({ enabled: bool() }), nul());

/** The quotas for the page, and their one setting; the server admits owners only (`admitOwner`). */
export const QuotaView = quotaBarPlugin.remote("view", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { snapshot: QuotaSnapshotView, claudeOAuthEnabled: bool() },
	methods: { setClaudeOAuth: SetClaudeOAuth },
});
