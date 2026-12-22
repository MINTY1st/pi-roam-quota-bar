// The quota bar on page stand-ins: who sees it, what its button and its details say, and how the details open and close
// at both widths. The title bar is a stand-in that shows each item with its id; the quotas are what each test sets.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";
import { allow, bool, BACKGROUND_CONTEXT as context, deny, plugin } from "@earendil-works/pi-roam/v1";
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
import { type QuotaSnapshotView, type QuotaTrackView, QuotaView } from "../own.ts";
import quotaBarWeb from "../web.tsx";

const MINUTE = 60_000;
const NAMES = ["Claude", "Google — Antigravity", "Google — Gemini App", "GPT / Codex"];

type Track = Pick<QuotaTrackView, "id" | "company"> & Partial<QuotaTrackView>;

/** A track observed four minutes ago, with `percent` of its 5 hours and more of its week left. */
function track({ id, company, ...more }: Track, percent = 42): QuotaTrackView {
	const windows = [
		{ kind: "5h", remainingPercent: percent, resetsAtMs: Date.now() + 60 * MINUTE, pastReset: false },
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

function FakeTitleBarItem({ id, children }: { readonly id?: string; readonly children: ReactNode }) {
	return <div data-title-item={id}>{children}</div>;
}

/** Whether the stand-in server takes the person for an owner still. */
const Admitted = plugin("test.quota-bar").local("admitted", { version: 1, params: {}, members: { admitted: bool() } });

let page: PageStandIns;
const admission = standInValue<boolean>(true);
const snapshot = standInValue<QuotaSnapshotView>(quotas());

async function opened(owner: boolean, more: Partial<PageStandInsOptions> = {}): Promise<void> {
	admission.set(true);
	page = await pageStandIns(
		{
			as: { person: ids.person("anna"), name: "Anna", owner },
			serve: [
				{
					serve: (host) => {
						host.serve(Admitted, (_params, self) => ({ admitted: admission.watch(self) }));
						host.serve(
							QuotaView,
							(_params, _principal, _admitted, self) => ({ snapshot: snapshot.watch(self) }),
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
			builtIns: ["things"],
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
const segments = () => [...document.querySelectorAll<HTMLElement>("[data-quota-track]")];

async function button(): Promise<HTMLElement> {
	return waitFor(() => {
		const found = item()?.querySelector("button");
		assert.ok(found instanceof HTMLElement, "the button");
		return found;
	}, SOON);
}

/** The open details, by their title. */
const details = () => page.screen.findByRole("dialog", { name: "Subscription quotas" }, SOON);
// Elements are compared before `assert`, which would print the whole window for one that is there.
const closed = () => waitFor(() => assert.ok(page.screen.queryByRole("dialog") === null, "closed"), SOON);

it("T042 shows an owner the four quotas apart, in one item of the title bar", async () => {
	snapshot.set(quotas());
	await opened(true);
	await button();
	assert.deepEqual(
		segments().map((segment) => [segment.dataset.quotaTrack, segment.dataset.quotaLevel, segment.textContent]),
		[
			["claude-code", "ok", "Claude 42%"],
			["google-agy", "ok", "AGY 61%"],
			["google-gemini-app", "ok", "Gemini 78%"],
			["openai-codex", "ok", "Codex 55%"],
		],
	);
	assert.equal(document.querySelectorAll("[data-title-item]").length, 1);
});

it("T043 shows anyone else nothing, and asks the server for nothing", async () => {
	await opened(false);
	await waitFor(() => assert.ok(page.frames.holds().length > 0, "the page asked who it is"));
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.ok(item() === null, "no item");
	assert.deepEqual(
		page.frames.holds().filter((hold) => JSON.stringify(hold).includes("minty.quota-bar")),
		[],
	);
});

it("T044 goes away as soon as the owner no longer is one", async () => {
	snapshot.set(quotas());
	await opened(true);
	await page.user.click(await button());
	await details();
	admission.set(false);
	await waitFor(() => assert.ok(item() === null, "no item"), SOON);
	assert.ok(page.screen.queryByRole("dialog") === null, "no details");
});

it("T045 opens the details under the button on a desktop, and closes them by the button, Close and Escape", async () => {
	snapshot.set(
		quotas([
			{},
			{},
			{},
			{ source: "none", status: "missing", reason: "no-data", observedAtMs: null, windows: [], ...NOTHING },
		]),
	);
	await opened(true);
	await page.user.click(await button());
	const shown = within(await details());
	assert.deepEqual(
		shown.getAllByRole("listitem").map((row) => within(row).getByRole("heading").textContent),
		NAMES,
	);
	assert.deepEqual(
		shown
			.getAllByRole("progressbar")
			.map((bar) => [bar.getAttribute("aria-label"), bar.getAttribute("aria-valuenow")]),
		NAMES.slice(0, 3).flatMap((name, place) => [
			[`${name}, 5 hours`, String([42, 61, 78][place])],
			[`${name}, week`, "90"],
		]),
	);
	assert.equal(shown.getAllByText(/^Resets /).length, 3);
	assert.equal(shown.getAllByText("Reset —").length, 3);
	assert.equal(shown.getAllByText("4 min ago").length, 3);
	for (const source of ["statusLine", "agy CLI", "snapshot", "Not observed"]) shown.getByText(source);
	shown.getByText(/Not matched to the account/);
	await page.user.click(await button());
	await closed();
	await page.user.click(await button());
	await page.user.click(within(await details()).getByRole("button", { name: "Close" }));
	await closed();
	await page.user.click(await button());
	await details();
	await page.user.keyboard("{Escape}");
	await closed();
});

it("T046 says low, almost used up and not known in words and marks, not in colour alone", async () => {
	const pastReset = { kind: "5h", remainingPercent: null, resetsAtMs: Date.now() - MINUTE, pastReset: true } as const;
	snapshot.set(
		quotas([
			{ summaryPercent: 25, level: "warn" },
			{ summaryPercent: 10, level: "crit" },
			{ status: "stale", reason: "stale", windows: [pastReset], ...NOTHING },
			{ source: "none", status: "error", reason: "timeout", observedAtMs: null, windows: [], ...NOTHING },
		]),
	);
	await opened(true, { language: "ja" });
	const summary = await button();
	assert.deepEqual(
		segments().map(({ textContent }) => textContent),
		["Claude 25%!", "AGY 10%!!", "Gemini —", "Codex —"],
	);
	assert.deepEqual(
		segments().map(({ dataset }) => dataset.quotaLevel),
		["warn", "crit", "none", "none"],
	);
	assert.equal(
		summary.getAttribute("aria-label"),
		"サブスク残量: Claude: 残り 25%（少なめ）、Google — Antigravity: 残り 10%（残りわずか）、Google — Gemini App: 更新待ち、GPT / Codex: 未取得（時間切れ）",
	);
	await page.user.click(summary);
	const shown = within(await page.screen.findByRole("dialog", { name: "サブスク残量" }));
	const [, , gemini, codex] = shown.getAllByRole("listitem").map((row) => within(row));
	gemini?.getByText("更新待ち");
	gemini?.getByText("リセット済み・更新待ち");
	const bar = gemini?.getByRole("progressbar");
	assert.deepEqual(
		["aria-valuemin", "aria-valuemax", "aria-valuenow", "aria-valuetext"].map((name) => bar?.getAttribute(name)),
		["0", "100", null, "—"],
	);
	codex?.getByText("未取得（時間切れ）");
});

it("T047 shows a short button on a phone, and the details in a sheet", async () => {
	snapshot.set(quotas([{}, { summaryPercent: 20, level: "warn" }, { summaryPercent: 5, level: "crit" }, NOTHING]));
	await opened(true, { viewport: PHONE });
	const summary = await button();
	assert.equal(summary.textContent, "Quota●!!!–");
	assert.deepEqual(
		segments().map(({ textContent }) => textContent),
		["●", "!", "!!", "–"],
	);
	assert.match(
		summary.getAttribute("aria-label") ?? "",
		/Claude: 42% left.*Google — Gemini App: 5% left, almost used up/,
	);
	assert.equal(summary.getAttribute("aria-haspopup"), null, "⋯ closes before the sheet opens");
	await page.user.click(summary);
	assert.equal(within(await details()).getAllByRole("listitem").length, 4);
	page.back();
	await closed();
	await page.user.click(await button());
	await page.user.click(within(await details()).getByRole("button", { name: "Close" }));
	await closed();
	page.behavior.setViewport(DESKTOP);
	await waitFor(() => assert.match(item()?.textContent ?? "", /Claude 42%/));
});
