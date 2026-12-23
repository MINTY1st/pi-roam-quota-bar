// The quota bar's texts, in English and Japanese.

import { formatNumber, formatTime } from "@earendil-works/pi-roam/v1";
import type { QuotaLevel, QuotaReasonCode, QuotaSourceKind, QuotaTrackId, QuotaWindowKind } from "../own.ts";
import { quotaBarPlugin } from "../plugin.ts";

const RESET: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };

const percentLeft = (percent: number) => formatNumber(percent / 100, { style: "percent" });

const NAMES: Readonly<Record<QuotaTrackId, string>> = {
	"claude-code": "Claude",
	"google-agy": "Google — Antigravity",
	"google-gemini-app": "Google — Gemini App",
	"openai-codex": "GPT / Codex",
};

const SOURCES = {
	"claude-oauth": "Claude OAuth",
	"claude-statusline": "statusLine",
	"snapshot-file": "snapshot",
	"agy-cli": "agy CLI",
	"codex-app-server": "Codex App Server",
} as const;

/** The models with a weekly window of their own. */
const WEEKLY_MODELS = {
	"wk-opus": "Opus",
	"wk-sonnet": "Sonnet",
	"wk-haiku": "Haiku",
	"wk-fable": "Fable",
} as const;

/** A window's name, from the words for the plan's two: a model's week says whose it is. */
function windowText(kind: QuotaWindowKind, fiveHours: string, week: string): string {
	if (kind === "5h") return fiveHours;
	return kind === "wk" ? week : `${week} (${WEEKLY_MODELS[kind]})`;
}

const REASONS: Readonly<Record<QuotaReasonCode, string>> = {
	none: "Not observed yet",
	"no-data": "Not observed yet",
	"not-installed": "Not observed: the command isn't installed",
	"not-signed-in": "Not observed: the command isn't signed in",
	"credentials-expired": "Not observed: Claude credentials expired",
	timeout: "Not observed: the command took too long",
	"too-large": "Not observed: too much data",
	"invalid-file": "Not observed: the state file isn't valid",
	"unsafe-permissions": "Not observed: others can open the state file",
	"parse-error": "Not observed: the answer can't be read",
	"exec-failed": "Not observed: the command failed",
	"request-failed": "Not observed: the usage request failed",
	stale: "Waiting for an update",
};

const REASONS_JA: Readonly<Record<QuotaReasonCode, string>> = {
	none: "未取得",
	"no-data": "未取得",
	"not-installed": "未取得（コマンド未導入）",
	"not-signed-in": "未取得（未ログイン）",
	"credentials-expired": "未取得（認証期限切れ）",
	timeout: "未取得（時間切れ）",
	"too-large": "未取得（データが大きすぎます）",
	"invalid-file": "未取得（状態ファイルが不正）",
	"unsafe-permissions": "未取得（状態ファイルの権限が不正）",
	"parse-error": "未取得（読み取れない形式）",
	"exec-failed": "未取得（コマンド失敗）",
	"request-failed": "未取得（通信失敗）",
	stale: "更新待ち",
};

/** In minutes. */
const HOUR = 60;
const DAY = 24 * HOUR;

export const messages = quotaBarPlugin.messages({
	en: {
		title: "Subscription quotas",
		summary: (tracks: readonly string[]) => `Subscription quotas: ${tracks.join("; ")}`,
		close: "Close",
		note: "Observed on this computer. Not matched to the account selected in Pi Roam.",
		claudeOAuthLabel: "Claude OAuth auto-refresh",
		claudeOAuthHint: "Reads ~/.claude/.credentials.json (read-only) to fetch Claude usage",
		claudeOAuthSaveFailed: "Couldn't save setting",
		trackName: (id: QuotaTrackId) => NAMES[id],
		source: (source: QuotaSourceKind): string => (source === "none" ? "Not observed" : SOURCES[source]),
		percent: percentLeft,
		unknown: "—",
		spoken: (id: QuotaTrackId, percent: number, level: QuotaLevel) =>
			`${NAMES[id]}: ${percentLeft(percent)} left${level === "crit" ? ", almost used up" : level === "warn" ? ", low" : ""}`,
		spokenUnknown: (id: QuotaTrackId, reason: QuotaReasonCode) => `${NAMES[id]}: ${REASONS[reason]}`,
		reason: (reason: QuotaReasonCode) => REASONS[reason],
		windowName: (kind: QuotaWindowKind) => windowText(kind, "5h", "Week"),
		bar: (id: QuotaTrackId, kind: QuotaWindowKind) => `${NAMES[id]}, ${windowText(kind, "5 hours", "week")}`,
		resets: (atMs: number) => `Resets ${formatTime(atMs, RESET)}`,
		resetUnknown: "Reset —",
		pastReset: "Reset since; waiting for an update",
		resetIn: (minutes: number) => {
			if (minutes < 1) return "<1m";
			if (minutes < HOUR) return `${minutes}m`;
			if (minutes < DAY) return `${Math.floor(minutes / HOUR)}h ${minutes % HOUR}m`;
			return `${Math.floor(minutes / DAY)}d ${Math.floor((minutes % DAY) / HOUR)}h`;
		},
		resetShort: "Reset",
		observed: (minutes: number) => {
			if (minutes < 1) return "Just now";
			if (minutes < HOUR) return `${formatNumber(minutes)} min ago`;
			if (minutes < DAY) return `${formatNumber(Math.floor(minutes / HOUR))} h ago`;
			return `${formatNumber(Math.floor(minutes / DAY))} d ago`;
		},
	},
	ja: {
		title: "サブスク残量",
		summary: (tracks: readonly string[]) => `サブスク残量: ${tracks.join("、")}`,
		close: "閉じる",
		note: "ローカルの CLI・OAuth・スナップショットで観測。Roam 選択中アカウントとは未照合",
		claudeOAuthLabel: "Claude OAuth 自動取得",
		claudeOAuthHint: "~/.claude/.credentials.json を読取専用で参照し残量を取得",
		claudeOAuthSaveFailed: "設定を保存できませんでした",
		trackName: (id: QuotaTrackId) => NAMES[id],
		source: (source: QuotaSourceKind) => (source === "none" ? "未取得" : SOURCES[source]),
		percent: percentLeft,
		unknown: "—",
		spoken: (id: QuotaTrackId, percent: number, level: QuotaLevel) =>
			`${NAMES[id]}: 残り ${percentLeft(percent)}${level === "crit" ? "（残りわずか）" : level === "warn" ? "（少なめ）" : ""}`,
		spokenUnknown: (id: QuotaTrackId, reason: QuotaReasonCode) => `${NAMES[id]}: ${REASONS_JA[reason]}`,
		reason: (reason: QuotaReasonCode) => REASONS_JA[reason],
		windowName: (kind: QuotaWindowKind) => windowText(kind, "5時間", "週"),
		bar: (id: QuotaTrackId, kind: QuotaWindowKind) => `${NAMES[id]} ${windowText(kind, "5 時間枠", "週枠")}`,
		resets: (atMs: number) => `${formatTime(atMs, RESET)} にリセット`,
		resetUnknown: "リセット —",
		pastReset: "リセット済み・更新待ち",
		resetIn: (minutes: number) => {
			if (minutes < 1) return "1分未満";
			if (minutes < HOUR) return `${minutes}分`;
			if (minutes < DAY) return `${Math.floor(minutes / HOUR)}時間${minutes % HOUR}分`;
			return `${Math.floor(minutes / DAY)}日${Math.floor((minutes % DAY) / HOUR)}時間`;
		},
		resetShort: "リセット済み",
		observed: (minutes: number) => {
			if (minutes < 1) return "たった今";
			if (minutes < HOUR) return `${formatNumber(minutes)}分前`;
			if (minutes < DAY) return `${formatNumber(Math.floor(minutes / HOUR))}時間前`;
			return `${formatNumber(Math.floor(minutes / DAY))}日前`;
		},
	},
});
