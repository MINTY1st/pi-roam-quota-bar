// The quota bar on page stand-ins: who sees it, what its button and its details say, and how the details open and close
// at both widths. The title bar is a stand-in that shows each item with its id; the quotas are what each test sets.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { allow, bool, BACKGROUND_CONTEXT as context, deny, invalid, plugin } from "@earendil-works/pi-roam/v1";
import { DESKTOP, ids, PHONE } from "@earendil-works/pi-roam/v1/testing";
import {
	type PageStandIns,
	type PageStandInsOptions,
	pageStandIns,
	standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { componentOf } from "@earendil-works/pi-roam/v1/web";
import { TitleBarItem } from "@earendil-works/pi-roam/v1/web/chrome";
import { waitFor, within } from "@testing-library/dom";
import type { ReactNode } from "react";
import { type QuotaSnapshotView, type QuotaTrackId, type QuotaTrackView, QuotaView } from "../src/own.ts";
import quotaBarWeb from "../src/web.tsx";

const MINUTE = 60_000;
const TRACK_IDS = ["claude-code", "google-agy", "google-gemini-app", "openai-codex"] as const;
const NAMES = ["Claude", "Google — Antigravity", "Google — Gemini App", "GPT / Codex"];

type Track = Pick<QuotaTrackView, "id" | "company"> & Partial<QuotaTrackView>;

/** A track observed four minutes ago, with `percent` of its 5 hours and more of its week left. */
function track({ id, company, ...more }: Track, percent = 42): QuotaTrackView {
	const windows = [
		{ kind: "5h", remainingPercent: percent, resetsAtMs: Date.now() + 60.5 * MINUTE, pastReset: false },
		{ kind: "wk", remainingPercent: 90, resetsAtMs: null, pastReset: false },
	] as const;
	return {
		id,
		company,
		source: "snapshot-file",
		status: "ok",
		reason: "none",
		observedAtMs: Date.now() - 4 * MINUTE - 1000,
		summaryPercent: percent,
		level: "ok",
		windows: [...windows],
		...more,
	};
}

/** The four quotas: 42, 61, 78 and 55 percent, each with what `more` says of its place. */
function quotas(more: readonly Partial<QuotaTrackView>[] = []): QuotaSnapshotView {
	const tracks = [
		track({ id: "claude-code", company: "claude", source: "claude-statusline", ...more[0] }, 42),
		track({ id: "google-agy", company: "google", source: "agy-cli", ...more[1] }, 61),
		track({ id: "google-gemini-app", company: "google", ...more[2] }, 78),
		track({ id: "openai-codex", company: "gpt", source: "codex-app-server", ...more[3] }, 55),
	];
	return { version: 1, evaluatedAtMs: Date.now(), tracks };
}

const NOTHING = { summaryPercent: null, level: "none" } as const;
const STALE = { status: "stale", reason: "stale", ...NOTHING } as const;
const UNOBSERVED: Partial<QuotaTrackView> = { source: "none", observedAtMs: null, windows: [], ...NOTHING };
const NOT_SIGNED_IN: Partial<QuotaTrackView> = { status: "missing", reason: "not-signed-in", ...UNOBSERVED };
const UNREADABLE: Partial<QuotaTrackView> = { status: "error", reason: "timeout", ...UNOBSERVED };

function FakeTitleBarItem({ id, children }: { readonly id?: string; readonly children: ReactNode }) {
	return <div data-title-item={id}>{children}</div>;
}

/** Whether the stand-in server takes the person for an owner still. */
const Admitted = plugin("test.quota-bar").local("admitted", { version: 1, params: {}, members: { admitted: bool() } });

let page: PageStandIns;
const admission = standInValue<boolean>(true);
const snapshot = standInValue<QuotaSnapshotView>(quotas());
const claudeOAuth = standInValue<boolean>(true);
/** What the stand-in server does with a change of the setting, which it notes first. */
let changeClaudeOAuth: () => Promise<void> = async () => {};
const changes: boolean[] = [];

async function opened(owner: boolean, more: Partial<PageStandInsOptions> = {}): Promise<void> {
	admission.set(true);
	claudeOAuth.set(true);
	changeClaudeOAuth = async () => {};
	changes.length = 0;
	page = await pageStandIns(
		{
			as: { person: ids.person("anna"), name: "Anna", owner },
			serve: [
				{
					serve: (host) => {
						host.serve(Admitted, (_params, self) => ({ admitted: admission.watch(self) }));
						host.serve(
							QuotaView,
							(_params, _principal, _admitted, self) => ({
								snapshot: snapshot.watch(self),
								claudeOAuthEnabled: claudeOAuth.watch(self),
								setClaudeOAuth: async ({ enabled }) => {
									changes.push(enabled);
									await changeClaudeOAuth();
									claudeOAuth.set(enabled);
									return null;
								},
							}),
							{
								admit: (_params, _principal, self) =>
									self.derive([self.get(Admitted, {}).admitted], ([admitted]) =>
										admitted ? allow({}) : deny("not an owner"),
									),
							},
						);
					},
				},
			],
			components: [componentOf(TitleBarItem, FakeTitleBarItem)],
			// With the translations: a sheet's own words are Pi Roam's.
			builtIns: ["things", "translations"],
			facets: [{ name: "minty.quota-bar", facet: quotaBarWeb }],
			...more,
		},
		context,
	);
	page.render(<main>Page</main>);
	await page.screen.findByText("Page");
}

afterEach(async () => {
	const { errors } = page;
	await page.close(context);
	assert.deepEqual(errors, []);
});

/** How long the page may take: a missing button fails by its assertion, not by the test's time. */
const SOON = { timeout: 5000 };

const item = () => document.querySelector<HTMLElement>('[data-title-item="minty.quota-bar.summary"]');
const rings = () => [...document.querySelectorAll<HTMLElement>("[data-quota-track]")];

/** A ring's arc: its percent, its start and its dashes. */
function arcOf(ring: HTMLElement) {
	const arc = ring.querySelector<SVGElement>("[data-quota-arc]");
	if (arc === null) return undefined;
	return [
		arc.dataset.quotaPercent,
		...["transform", "stroke-dasharray", "stroke-dashoffset"].map((name) => arc.getAttribute(name)),
	];
}

/** What a ring shows of its quota's state. */
function marksOf(ring: HTMLElement) {
	return {
		level: ring.dataset.quotaLevel,
		stale: ring.dataset.quotaStale,
		dashed: ring.querySelector<SVGElement>("[data-quota-ring-track]")?.dataset.quotaDashed,
		badge: ring.querySelector<SVGElement>("[data-quota-badge]")?.dataset.quotaBadge,
	};
}

const UNKNOWN_MARKS = { level: "none", stale: "true", dashed: "true", badge: undefined };

async function button(): Promise<HTMLElement> {
	return waitFor(() => {
		const found = item()?.querySelector("button");
		assert.ok(found instanceof HTMLElement, "the button");
		return found;
	}, SOON);
}

function ringOf(id: QuotaTrackId): HTMLElement {
	const ring = rings().find(({ dataset }) => dataset.quotaTrack === id);
	assert.ok(ring, id);
	return ring;
}

/** The words of each window's row in `within`, but its bar's: its name, what is left, and when it resets. */
function cellsOf(within: HTMLElement | undefined, state = "") {
	return [...(within?.querySelectorAll(`[data-quota-window]${state}`) ?? [])].map((row) =>
		[...row.querySelectorAll(":scope > span:not([aria-hidden])")].map((cell) => cell.textContent),
	);
}

const tooltips = () => [...document.querySelectorAll<HTMLElement>("[data-quota-tooltip]")];

/** The tooltip, once it is the only one and shows `id`. */
async function tooltipOf(id: QuotaTrackId): Promise<HTMLElement> {
	return waitFor(() => {
		const [shown, ...others] = tooltips();
		assert.deepEqual([shown?.dataset.quotaTooltip, others.length], [id, 0]);
		assert.ok(shown);
		return shown;
	}, SOON);
}

/** The open details, by their title. */
const details = () => page.screen.findByRole("dialog", { name: "Subscription quotas" }, SOON);
// Elements are compared before `assert`, which would print the whole window for one that is there.
const closed = () => waitFor(() => assert.ok(page.screen.queryByRole("dialog") === null, "closed"), SOON);

it("T003 shows an owner four rings in a fixed order, in one item of the title bar, each with its own glyph", async () => {
	snapshot.set(quotas());
	await opened(true);
	await button();
	assert.deepEqual(
		rings().map(({ tagName, dataset }) => [tagName, dataset.quotaTrack]),
		TRACK_IDS.map((id) => ["BUTTON", id]),
	);
	assert.equal(document.querySelectorAll("[data-title-item]").length, 1);
	const glyphs = rings().map((ring) => {
		assert.equal(ring.querySelector("svg")?.getAttribute("viewBox"), "0 0 28 28");
		assert.equal(ring.querySelector("[data-quota-ring-track]")?.getAttribute("r"), "12");
		const glyph = ring.querySelector<SVGElement>("[data-quota-glyph]");
		assert.equal(glyph?.dataset.quotaGlyph, ring.dataset.quotaTrack);
		return [...(glyph?.querySelectorAll("path") ?? [])].map((path) => path.getAttribute("d")).join();
	});
	assert.equal(new Set(glyphs).size, 4);
	assert.ok(glyphs.every((paths) => paths.startsWith("M")));
});

it("T004 draws what is left as an arc, and none for 0% or an unknown rest", async () => {
	snapshot.set(quotas([{ summaryPercent: 100 }, {}, { summaryPercent: 0, level: "crit" }, STALE]));
	await opened(true);
	await button();
	assert.deepEqual(rings().map(arcOf), [
		["100", "rotate(-90 14 14)", "75.40", "0.00"],
		["61", "rotate(-90 14 14)", "75.40", "29.41"],
		undefined,
		undefined,
	]);
});

it("T005 tells enough, low, almost used up and unknown apart without colour", async () => {
	snapshot.set(quotas([{}, { summaryPercent: 25, level: "warn" }, { summaryPercent: 0, level: "crit" }, UNREADABLE]));
	await opened(true);
	await button();
	assert.deepEqual(rings().map(marksOf), [
		{ level: "ok", stale: "false", dashed: "false", badge: undefined },
		{ level: "warn", stale: "false", dashed: "false", badge: "warn" },
		{ level: "crit", stale: "false", dashed: "false", badge: "crit" },
		UNKNOWN_MARKS,
	]);
	snapshot.set(quotas([STALE, NOT_SIGNED_IN]));
	await waitFor(() => assert.deepEqual(rings().slice(0, 2).map(marksOf), [UNKNOWN_MARKS, UNKNOWN_MARKS]), SOON);
});

it("T006 names each ring in the reader's language: its quota, what is left and how low, or why it isn't known", async () => {
	const names = () => rings().map((ring) => ring.getAttribute("aria-label"));
	snapshot.set(
		quotas([{ summaryPercent: 25, level: "warn" }, { summaryPercent: 10, level: "crit" }, STALE, UNREADABLE]),
	);
	await opened(true);
	await button();
	assert.deepEqual(names(), [
		"Claude: 25% left, low",
		"Google — Antigravity: 10% left, almost used up",
		"Google — Gemini App: Waiting for an update",
		"GPT / Codex: Not observed: the command took too long",
	]);
	await page.close(context);
	await opened(true, { language: "ja" });
	await button();
	assert.deepEqual(names(), [
		"Claude: 残り 25%（少なめ）",
		"Google — Antigravity: 残り 10%（残りわずか）",
		"Google — Gemini App: 更新待ち",
		"GPT / Codex: 未取得（時間切れ）",
	]);
});

it("T015 shows anyone else nothing, and asks the server for nothing", async () => {
	await opened(false);
	await waitFor(() => assert.ok(page.frames.holds().length > 0, "the page asked who it is"));
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.ok(item() === null, "no item");
	assert.deepEqual(
		page.frames.holds().filter((hold) => JSON.stringify(hold).includes("minty.quota-bar")),
		[],
	);
});

it("T016 goes away as soon as the owner no longer is one", async () => {
	snapshot.set(quotas());
	await opened(true);
	await page.user.click(await button());
	await details();
	admission.set(false);
	await waitFor(() => assert.ok(item() === null, "no item"), SOON);
	assert.ok(page.screen.queryByRole("dialog") === null, "no details");
});

it("T007 shows one quota at a time in a tooltip, by the pointer and by the keyboard", async () => {
	snapshot.set(quotas([{}, {}, {}, UNREADABLE]));
	await opened(true);
	await button();
	await page.user.hover(ringOf("claude-code"));
	const claude = await tooltipOf("claude-code");
	assert.ok(page.screen.queryByRole("dialog") === null, "no details");
	assert.ok(claude.querySelector('[data-quota-glyph="claude-code"]') !== null, "its glyph");
	assert.match(claude.textContent ?? "", /^Claude.*4 min ago/);
	assert.deepEqual(cellsOf(claude), [
		["5h", "42%", "1h 0m"],
		["Week", "90%", "—"],
	]);
	assert.ok(claude.querySelector('[role="progressbar"]') === null, "its bars only decorate");
	assert.deepEqual(
		[...claude.querySelectorAll<HTMLElement>("[data-quota-fill]")].map((fill) => fill.style.width),
		["42%", "90%"],
	);
	await page.user.hover(ringOf("openai-codex"));
	const codex = await tooltipOf("openai-codex");
	within(codex).getByText("Not observed: the command took too long");
	assert.deepEqual(cellsOf(codex), []);
	await page.user.unhover(ringOf("openai-codex"));
	await waitFor(() => assert.equal(tooltips().length, 0), SOON);
	await page.user.tab();
	await tooltipOf("claude-code");
	await page.user.tab();
	await tooltipOf("google-agy");
});

it("T008 opens every quota's details on a click, in the rings' order, with the clicked one marked", async () => {
	snapshot.set(quotas([{}, {}, {}, { ...UNREADABLE, status: "missing", reason: "no-data" }]));
	await opened(true);
	await button();
	await page.user.click(ringOf("google-agy"));
	const dialog = await details();
	const shown = within(dialog);
	const rows = shown.getAllByRole("listitem");
	assert.deepEqual(
		rows.map((row) => within(row).getByRole("heading").textContent),
		NAMES,
	);
	assert.deepEqual(
		rows.map((row) => row.querySelector<SVGElement>("[data-quota-glyph]")?.dataset.quotaGlyph),
		TRACK_IDS,
	);
	assert.deepEqual(
		rows.map((row) => row.dataset.selected),
		["false", "true", "false", "false"],
	);
	assert.deepEqual(cellsOf(rows[0]), [
		["5h", "42%", "1h 0m"],
		["Week", "90%", "—"],
	]);
	assert.deepEqual(
		shown
			.getAllByRole("progressbar")
			.map((bar) => [bar.getAttribute("aria-label"), bar.getAttribute("aria-valuenow")]),
		NAMES.slice(0, 3).flatMap((name, place) => [
			[`${name}, 5 hours`, String([42, 61, 78][place])],
			[`${name}, week`, "90"],
		]),
	);
	assert.match(shown.getAllByText("1h 0m")[0]?.title ?? "", /^Resets .*\d/);
	assert.equal(shown.getAllByText("—")[0]?.title, "Reset —");
	for (const source of [/statusLine/, /agy CLI/, /snapshot ·/, /^Not observed$/]) shown.getByText(source);
	assert.equal(shown.getAllByText(/4 min ago/).length, 3);
	shown.getByText("Not observed yet");
	assert.match(dialog.textContent ?? "", /Not matched to the account selected in Pi Roam\.$/);
});

it("T009 shows no tooltip over the open details, which stay open for another ring", async () => {
	snapshot.set(quotas());
	await opened(true);
	await button();
	const pressed = () => rings().map((ring) => ring.getAttribute("aria-expanded"));
	const selected = (dialog: HTMLElement) =>
		[...dialog.querySelectorAll<HTMLElement>('[data-selected="true"]')].map((row) => row.dataset.quotaDetailTrack);
	await page.user.click(ringOf("claude-code"));
	const dialog = await details();
	assert.deepEqual(selected(dialog), ["claude-code"]);
	await page.user.hover(ringOf("openai-codex"));
	// Longer than a tooltip waits.
	await new Promise((resolve) => setTimeout(resolve, 400));
	assert.equal(tooltips().length, 0);
	await page.user.click(ringOf("openai-codex"));
	await waitFor(() => assert.deepEqual(pressed(), ["false", "false", "false", "true"]), SOON);
	assert.ok((await details()) === dialog, "the same details");
	assert.deepEqual(selected(dialog), ["openai-codex"]);
	assert.equal(tooltips().length, 0);
});

it("T010 closes the details by the same ring, Close, Escape and a click elsewhere", async () => {
	snapshot.set(quotas());
	await opened(true);
	const ring = await button();
	const ways = [
		() => page.user.click(ring),
		async () => page.user.click(within(await details()).getByRole("button", { name: "Close" })),
		() => page.user.keyboard("{Escape}"),
		() => page.user.click(page.screen.getByText("Page")),
	];
	for (const close of ways) {
		await page.user.click(ring);
		await details();
		assert.equal(ring.getAttribute("aria-expanded"), "true");
		await close();
		await closed();
		assert.equal(ring.getAttribute("aria-expanded"), "false");
	}
});

it("T011 says that a window has reset, also once that happens while the details are open", async (t) => {
	/** The clocks that go, by their timers: a strict render starts one more, and stops it. */
	const clocks = new Map<unknown, () => void>();
	const { setInterval: start, clearInterval: stop } = globalThis;
	t.mock.method(globalThis, "setInterval", (run: () => void, delayMs?: number, ...rest: unknown[]) => {
		const timer = start(run, delayMs, ...rest);
		if (delayMs === 30_000) clocks.set(timer, run);
		return timer;
	});
	t.mock.method(globalThis, "clearInterval", (timer: NodeJS.Timeout) => {
		clocks.delete(timer);
		stop(timer);
	});
	const RESET = ["5時間", "—", "リセット済み"];
	const past = { kind: "5h", remainingPercent: null, resetsAtMs: Date.now() - MINUTE, pastReset: true } as const;
	snapshot.set(quotas([{ ...STALE, windows: [past] }]));
	await opened(true, { language: "ja" });
	await page.user.click(await button());
	const dialog = await page.screen.findByRole("dialog", { name: "サブスク残量" }, SOON);
	const rows = within(dialog).getAllByRole("listitem");
	const resets = () => rows.map((row) => cellsOf(row, '[data-quota-window-state="reset"]'));
	within(dialog).getByText("更新待ち");
	assert.deepEqual(resets(), [[RESET], [], [], []]);
	assert.equal(within(dialog).getByText("リセット済み").title, "リセット済み・更新待ち");
	assert.deepEqual(
		["aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"].map((name) =>
			rows[0]?.querySelector('[role="progressbar"]')?.getAttribute(name),
		),
		["0", "100", null, "—"],
	);
	const later = Date.now() + 61 * MINUTE;
	t.mock.method(Date, "now", () => later);
	assert.equal(clocks.size, 1, "one clock for all the rows");
	for (const tick of clocks.values()) tick();
	await waitFor(() => assert.deepEqual(resets(), Array(4).fill([RESET])), SOON);
	assert.equal(rows[1]?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow"), null);
	assert.doesNotMatch(dialog.textContent ?? "", /-\d/);
});

const HOUR = 60 * MINUTE;
const TIMES = [
	{
		language: "en",
		observed: ["Just now", "59 min ago", "23 h ago", "2 d ago"],
		left: ["<1m", "59m", "2h 5m", "2d 3h"],
	},
	{
		language: "ja",
		observed: ["たった今", "59分前", "23時間前", "2日前"],
		left: ["1分未満", "59分", "2時間5分", "2日3時間"],
	},
] as const;

for (const { language, observed, left } of TIMES) {
	it(`T012 says how long ago and how long until in minutes, hours and days (${language})`, async () => {
		const ago = [0, 59 * MINUTE, 24 * HOUR - MINUTE, 49 * HOUR];
		const until = [0, 59 * MINUTE, 2 * HOUR + 5 * MINUTE, 51 * HOUR];
		// Half a minute more than each, so the test's own time changes none of them.
		snapshot.set(
			quotas(
				ago.map((agoMs, place) => ({
					observedAtMs: Date.now() - agoMs - MINUTE / 2,
					windows: [
						{
							kind: "wk",
							remainingPercent: 90,
							resetsAtMs: Date.now() + (until[place] ?? 0) + MINUTE / 2,
							pastReset: false,
						},
					],
				})),
			),
		);
		await opened(true, { language });
		await page.user.click(await button());
		const rows = within(await page.screen.findByRole("dialog", {}, SOON)).getAllByRole("listitem");
		assert.deepEqual(
			rows.map((row) => cellsOf(row)[0]?.[2]),
			left,
		);
		for (const [place, words] of observed.entries()) {
			assert.ok(rows[place]?.textContent?.includes(` · ${words}`), `${words}: ${rows[place]?.textContent}`);
		}
	});
}

it("T013 shows the four rings in one button on a phone, which names every quota", async () => {
	snapshot.set(quotas([{}, { summaryPercent: 20, level: "warn" }, { summaryPercent: 5, level: "crit" }, STALE]));
	await opened(true, { viewport: PHONE });
	const summary = await button();
	assert.equal(item()?.querySelectorAll("button").length, 1);
	assert.equal(summary.textContent, "");
	assert.deepEqual(
		[...summary.querySelectorAll<HTMLElement>("[data-quota-track]")].map((ring) => [
			ring.dataset.quotaTrack,
			ring.querySelector("svg")?.getAttribute("width"),
			marksOf(ring),
		]),
		[
			["claude-code", "22", { level: "ok", stale: "false", dashed: "false", badge: undefined }],
			["google-agy", "22", { level: "warn", stale: "false", dashed: "false", badge: "warn" }],
			["google-gemini-app", "22", { level: "crit", stale: "false", dashed: "false", badge: "crit" }],
			["openai-codex", "22", UNKNOWN_MARKS],
		],
	);
	assert.equal(
		summary.getAttribute("aria-label"),
		"Subscription quotas: Claude: 42% left; Google — Antigravity: 20% left, low; Google — Gemini App: 5% left, almost used up; GPT / Codex: Waiting for an update",
	);
	assert.equal(summary.getAttribute("aria-haspopup"), null, "⋯ closes before the sheet opens");
});

it("T014 opens the details in a sheet on a phone, and has a button for each ring once the window is wide", async () => {
	snapshot.set(quotas());
	await opened(true, { viewport: PHONE });
	await page.user.click(await button());
	assert.equal(within(await details()).getAllByRole("listitem").length, 4);
	page.back();
	await closed();
	await page.user.click(await button());
	await page.user.click(within(await details()).getByRole("button", { name: "Close" }));
	await closed();
	page.behavior.setViewport(DESKTOP);
	await waitFor(() => assert.equal(item()?.querySelectorAll("button[data-quota-track]").length, 4), SOON);
});

const MODEL_TEXTS = [
	{
		language: "en",
		title: "Subscription quotas",
		names: ["5h", "Week", "Week (Opus)", "Week (Sonnet)", "Week (Haiku)", "Week (Fable)"],
		bars: [
			"Claude, 5 hours",
			"Claude, week",
			...["Opus", "Sonnet", "Haiku", "Fable"].map((model) => `Claude, week (${model})`),
		],
		reasons: ["Not observed: Claude credentials expired", "Not observed: the usage request failed"],
	},
	{
		language: "ja",
		title: "サブスク残量",
		names: ["5時間", "週", "週 (Opus)", "週 (Sonnet)", "週 (Haiku)", "週 (Fable)"],
		bars: [
			"Claude 5 時間枠",
			"Claude 週枠",
			...["Opus", "Sonnet", "Haiku", "Fable"].map((model) => `Claude 週枠 (${model})`),
		],
		reasons: ["未取得（認証期限切れ）", "未取得（通信失敗）"],
	},
] as const;

for (const { language, title, names, bars, reasons } of MODEL_TEXTS) {
	it(`T070 shows Claude's own answer with each model's week, and why there is none (${language})`, async () => {
		const kinds = ["5h", "wk", "wk-opus", "wk-sonnet", "wk-haiku", "wk-fable"] as const;
		const windows = kinds.map((kind, place) => ({
			kind,
			remainingPercent: 90 - place,
			resetsAtMs: null,
			pastReset: false,
		}));
		const expired = { ...UNOBSERVED, status: "missing", reason: "credentials-expired" } as const;
		const failed = { ...UNOBSERVED, status: "error", reason: "request-failed" } as const;
		snapshot.set(quotas([{ source: "claude-oauth", windows }, expired, failed]));
		await opened(true, { language });
		await page.user.click(await button());
		const dialog = await page.screen.findByRole("dialog", { name: title }, SOON);
		const [claude, ...others] = within(dialog).getAllByRole("listitem");
		assert.ok(claude);
		within(claude).getByText(/^Claude OAuth · /);
		assert.deepEqual(
			cellsOf(claude),
			names.map((name, place) => [name, `${90 - place}%`, "—"]),
		);
		assert.deepEqual(
			within(claude)
				.getAllByRole("progressbar")
				.map((bar) => bar.getAttribute("aria-label")),
			bars,
		);
		for (const [place, reason] of reasons.entries()) {
			assert.ok(others[place]?.textContent?.includes(reason), reason);
			assert.ok(rings()[place + 1]?.getAttribute("aria-label")?.endsWith(`: ${reason}`), reason);
		}
	});
}

const SETTING_TEXTS = [
	{
		language: "en",
		label: "Claude OAuth auto-refresh",
		hint: "Reads ~/.claude/.credentials.json (read-only) to fetch Claude usage",
		failed: "Couldn't save setting",
		note: "Observed on this computer. Not matched to the account selected in Pi Roam.",
	},
	{
		language: "ja",
		label: "Claude OAuth 自動取得",
		hint: "~/.claude/.credentials.json を読取専用で参照し残量を取得",
		failed: "設定を保存できませんでした",
		note: "ローカルの CLI・OAuth・スナップショットで観測。Roam 選択中アカウントとは未照合",
	},
] as const;

for (const { language, label, hint, failed, note } of SETTING_TEXTS) {
	for (const [form, viewport] of [
		["popover", DESKTOP],
		["sheet", PHONE],
	] as const) {
		it(`T069 has the switch of Claude's usage under the four quotas (${form}, ${language})`, async () => {
			snapshot.set(quotas());
			await opened(true, { language, viewport });
			await page.user.click(await button());
			const dialog = await page.screen.findByRole("dialog", {}, SOON);
			const shown = within(dialog);
			const toggle = shown.getByRole("switch", { name: label });
			const isChecked = (checked: string) =>
				waitFor(() => assert.equal(toggle.getAttribute("aria-checked"), checked), SOON);
			const isBusy = () => toggle.getAttribute("aria-disabled") === "true" || toggle.hasAttribute("disabled");
			await isChecked("true");
			shown.getByText(hint);
			assert.equal(shown.getAllByRole("listitem").length, 4);
			assert.ok(dialog.textContent?.endsWith(note), "the note stays last");

			const saving = Promise.withResolvers<void>();
			changeClaudeOAuth = () => saving.promise;
			await page.user.click(toggle);
			await waitFor(() => assert.deepEqual([changes, isBusy()], [[false], true]), SOON);
			await page.user.click(toggle);
			assert.deepEqual(changes, [false], "one change at a time");
			saving.resolve();
			await isChecked("false");
			await waitFor(() => assert.equal(isBusy(), false), SOON);

			changeClaudeOAuth = () => Promise.reject(invalid("args", "PLANTED-ERROR-BODY"));
			await page.user.click(shown.getByText(label));
			assert.equal((await shown.findByRole("alert", {}, SOON)).textContent, failed);
			assert.deepEqual([changes, toggle.getAttribute("aria-checked")], [[false, true], "false"]);
			assert.doesNotMatch(document.body.textContent ?? "", /PLANTED/);

			changeClaudeOAuth = async () => {};
			toggle.focus();
			await page.user.keyboard(" ");
			await isChecked("true");
			assert.equal(shown.queryByRole("alert"), null);
		});
	}
}

it("T069 has no switch in a ring's tooltip", async () => {
	snapshot.set(quotas());
	await opened(true);
	await button();
	await page.user.hover(ringOf("claude-code"));
	assert.equal(within(await tooltipOf("claude-code")).queryByRole("switch"), null);
});
