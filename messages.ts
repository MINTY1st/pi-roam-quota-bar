// The quota bar's texts, in English and Japanese.

import { formatNumber, formatTime } from "@earendil-works/pi-roam/v1";
import type { QuotaLevel, QuotaReasonCode, QuotaSourceKind, QuotaTrackId, QuotaWindowKind } from "./own.ts";
import { quotaBarPlugin } from "./plugin.ts";

const RESET: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };

const percentLeft = (percent: number) => formatNumber(percent / 100, { style: "percent" });

const SHORT_NAMES: Readonly<Record<QuotaTrackId, string>> = {
	"claude-code": "Claude",
	"google-agy": "AGY",
	"google-gemini-app": "Gemini",
	"openai-codex": "Codex",
};

const NAMES: Readonly<Record<QuotaTrackId, string>> = {
	"claude-code": "Claude",
	"google-agy": "Google — Antigravity",
	"google-gemini-app": "Google — Gemini App",
	"openai-codex": "GPT / Codex",
};

const SOURCES = {
	"claude-statusline": "statusLine",
	"snapshot-file": "snapshot",
	"agy-cli": "agy CLI",
	"codex-app-server": "Codex App Server",
} as const;

const REASONS: Readonly<Record<QuotaReasonCode, string>> = {
	none: "Not observed yet",
	"no-data": "Not observed yet",
	"not-installed": "Not observed: the command isn't installed",
	"not-signed-in": "Not observed: the command isn't signed in",
	timeout: "Not observed: the command took too long",
	"too-large": "Not observed: too much data",
	"invalid-file": "Not observed: the state file isn't a plain file",
	"unsafe-permissions": "Not observed: others can open the state file",
	"parse-error": "Not observed: the answer can't be read",
	"exec-failed": "Not observed: the command failed",
	stale: "Waiting for an update",
};

const REASONS_JA: Readonly<Record<QuotaReasonCode, string>> = {
	none: "未取得",
	"no-data": "未取得",
	"not-installed": "未取得（コマンド未導入）",
	"not-signed-in": "未取得（未ログイン）",
	timeout: "未取得（時間切れ）",
	"too-large": "未取得（データが大きすぎます）",
	"invalid-file": "未取得（状態ファイルが不正）",
	"unsafe-permissions": "未取得（状態ファイルの権限が不正）",
	"parse-error": "未取得（読み取れない形式）",
	"exec-failed": "未取得（コマンド失敗）",
	stale: "更新待ち",
};

export const messages = quotaBarPlugin.messages({
	en: {
		title: "Subscription quotas",
		summary: (tracks: readonly string[]) => `Subscription quotas: ${tracks.join("; ")}`,
		compact: "Quota",
		close: "Close",
		note: "Observed by this computer's commands and snapshots. Not matched to the account selected in Pi Roam.",
		shortName: (id: QuotaTrackId) => SHORT_NAMES[id],
		trackName: (id: QuotaTrackId) => NAMES[id],
		source: (source: QuotaSourceKind): string => (source === "none" ? "Not observed" : SOURCES[source]),
		percent: percentLeft,
		unknown: "—",
		spoken: (id: QuotaTrackId, percent: number, level: QuotaLevel) =>
			`${NAMES[id]}: ${percentLeft(percent)} left${level === "crit" ? ", almost used up" : level === "warn" ? ", low" : ""}`,
		spokenUnknown: (id: QuotaTrackId, reason: QuotaReasonCode) => `${NAMES[id]}: ${REASONS[reason]}`,
		reason: (reason: QuotaReasonCode) => REASONS[reason],
		windowName: (kind: QuotaWindowKind): string => (kind === "5h" ? "5 hours" : "Week"),
		bar: (id: QuotaTrackId, kind: QuotaWindowKind) => `${NAMES[id]}, ${kind === "5h" ? "5 hours" : "week"}`,
		resets: (atMs: number) => `Resets ${formatTime(atMs, RESET)}`,
		resetUnknown: "Reset —",
		pastReset: "Reset since; waiting for an update",
		observed: (minutes: number) =>
			minutes < 1
				? "Just now"
				: minutes < 60
					? `${formatNumber(minutes)} min ago`
					: `${formatNumber(Math.floor(minutes / 60))} h ago`,
	},
	ja: {
		title: "サブスク残量",
		summary: (tracks: readonly string[]) => `サブスク残量: ${tracks.join("、")}`,
		compact: "残量",
		close: "閉じる",
		note: "ローカル CLI／スナップショット観測。Roam 選択中アカウントとは未照合",
		shortName: (id: QuotaTrackId) => SHORT_NAMES[id],
		trackName: (id: QuotaTrackId) => NAMES[id],
		source: (source: QuotaSourceKind) => (source === "none" ? "未取得" : SOURCES[source]),
		percent: percentLeft,
		unknown: "—",
		spoken: (id: QuotaTrackId, percent: number, level: QuotaLevel) =>
			`${NAMES[id]}: 残り ${percentLeft(percent)}${level === "crit" ? "（残りわずか）" : level === "warn" ? "（少なめ）" : ""}`,
		spokenUnknown: (id: QuotaTrackId, reason: QuotaReasonCode) => `${NAMES[id]}: ${REASONS_JA[reason]}`,
		reason: (reason: QuotaReasonCode) => REASONS_JA[reason],
		windowName: (kind: QuotaWindowKind) => (kind === "5h" ? "5 時間" : "週"),
		bar: (id: QuotaTrackId, kind: QuotaWindowKind) => `${NAMES[id]} ${kind === "5h" ? "5 時間枠" : "週枠"}`,
		resets: (atMs: number) => `${formatTime(atMs, RESET)} にリセット`,
		resetUnknown: "リセット —",
		pastReset: "リセット済み・更新待ち",
		observed: (minutes: number) =>
			minutes < 1
				? "たった今"
				: minutes < 60
					? `${formatNumber(minutes)}分前`
					: `${formatNumber(Math.floor(minutes / 60))}時間前`,
	},
});
