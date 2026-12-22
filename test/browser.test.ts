// The quota bar in the real title bar, in Chromium: at both widths its details open and close, on a phone also out of
// ⋯, and it goes on after the page's connection was cut. Runs with `npm run test:browser`.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, it, mock } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import {
	BROWSER_SKIP,
	DESKTOP,
	type OpenedPage,
	openPage,
	owner,
	PHONE,
	SHOTS,
	type Viewport,
} from "@earendil-works/pi-roam/v1/testing";
import { pluginCopy } from "./plugin-copy.ts";

const REAL_PATH = process.env.PATH;
const MINUTE = 60_000;

/** `agy` and `codex` that aren't signed in: no test asks a real account. */
const SIGNED_OUT = `#!${process.execPath}\nconsole.error("not signed in"); process.exit(1);\n`;

/** Keeps the page's sockets, so a test can cut them. */
const KEEP_SOCKETS = `
	window.testSockets = [];
	window.WebSocket = class extends WebSocket {
		constructor(...given) { super(...given); window.testSockets.push(this); }
	};
`;

/** A state folder the environment names would replace the fixture's. */
delete process.env.PI_QUOTA_BAR_STATE_DIR;

let folders: string[] = [];
let page: OpenedPage | undefined;
/** What the server runs each minute. */
let eachMinute: (() => void)[] = [];

beforeEach(async () => {
	if (BROWSER_SKIP) return;
	const bin = await mkdtemp(join(tmpdir(), "quota-bar-bin-"));
	folders = [bin];
	for (const name of ["agy", "codex"]) {
		await writeFile(join(bin, name), SIGNED_OUT);
		await chmod(join(bin, name), 0o755);
	}
	process.env.PATH = `${bin}${delimiter}${REAL_PATH}`;
	const start = globalThis.setInterval;
	mock.method(globalThis, "setInterval", (run: () => void, delayMs?: number, ...rest: unknown[]) => {
		if (delayMs === MINUTE) eachMinute.push(run);
		return start(run, delayMs, ...rest);
	});
});

afterEach(async () => {
	mock.restoreAll();
	eachMinute = [];
	await page?.close(context);
	page = undefined;
	process.env.PATH = REAL_PATH;
	for (const folder of folders) await rm(folder, { recursive: true, force: true });
	folders = [];
});

/** Writes `state` as one of the state files. */
async function writeState({ server }: OpenedPage, file: string, state: object): Promise<void> {
	const folder = join(server.home, ".local", "state", "pi-quota-bar");
	await mkdir(folder, { recursive: true, mode: 0o700 });
	await writeFile(join(folder, file), JSON.stringify({ v: 1, ...state }), { mode: 0o600 });
}

/** Writes Claude's file, observed now, with `used` percent of its 5 hours used. */
function writeClaude(started: OpenedPage, used: number): Promise<void> {
	return writeState(started, "claude-code.json", { observedAt: Date.now(), limits: { five_hour: { used } } });
}

/** Writes the other three quotas, observed now: 61, 78 and 5 percent left of their 5 hours. */
function writeSnapshot(started: OpenedPage): Promise<void> {
	const now = Date.now();
	const windowOf = (kind: string, remainingPercent: number, hours: number) => ({
		kind,
		remainingPercent,
		resetsAt: now + hours * 60 * MINUTE,
		active: true,
	});
	const provider = (left: number, more: object = {}) => ({
		status: "ok",
		fetchedAt: now,
		attemptAt: now,
		failures: 0,
		errorCode: null,
		windows: [
			{ ...windowOf("5h", left, 1.5), ...more },
			{ ...windowOf("wk", 90, 51), ...more },
		],
	});
	return writeState(started, "snapshot.json", {
		providers: {
			antigravity: provider(61, { scope: "gemini" }),
			"gemini-app": provider(78),
			"openai-codex": provider(5),
		},
	});
}

/** Pi's home at `viewport`, with 20% of Claude's 5 hours left and nothing known of the others. */
async function opened(viewport: Viewport): Promise<OpenedPage> {
	const plugin = await pluginCopy();
	folders.push(plugin);
	const started = await openPage({ plugins: [plugin], as: owner, viewport }, context);
	page = started;
	await writeClaude(started, 80);
	await started.browser.call("Page.addScriptToEvaluateOnNewDocument", { source: KEEP_SOCKETS });
	await started.open("/");
	await started.browser.wait(`document.querySelector('${SUMMARY}')`);
	return started;
}

/** The phone's one button, or the desktop's first ring. */
const SUMMARY = "button:is([data-quota-track], :has([data-quota-track]))";
const CLAUDE = '[data-quota-track="claude-code"]';
const RINGS = "button[data-quota-track] > svg";
/** Claude's ring: its level, how much of the arc isn't drawn, and its badge. */
const CLAUDE_RING = `(() => {
	const ring = document.querySelector('${CLAUDE}');
	const arc = ring.querySelector("[data-quota-arc]");
	return [ring.dataset.quotaLevel, arc?.getAttribute("stroke-dashoffset"), ring.querySelector("[data-quota-badge]")?.dataset.quotaBadge];
})()`;
const LOW = ["warn", "60.32", "warn"];
const ALMOST_USED_UP = ["crit", "71.63", "crit"];
const DETAILS = '[role="dialog"]:has([role="progressbar"])';
const MORE = "button[data-title-bar-more]:not([hidden])";
/** Narrow enough that the item no longer fits beside the logo and the account. */
const NARROWEST: Viewport = { ...PHONE, width: 150 };

const gone = (selector: string) => `document.querySelector('${selector}') === null`;

/** Cuts the page's connection, then sees a new quota come over the one it makes next. */
async function reconnected(started: OpenedPage): Promise<void> {
	const { browser } = started;
	const before = await browser.evaluate<number>("testSockets.length");
	await browser.evaluate("testSockets.forEach((socket) => socket.close())");
	await browser.wait(`testSockets.length > ${before} && testSockets.at(-1).readyState === WebSocket.OPEN`);
	await writeClaude(started, 95);
	for (const run of [...eachMinute]) run();
	await browser.wait(`${CLAUDE_RING}[0] === "crit"`);
	assert.deepEqual(await browser.evaluate(CLAUDE_RING), ALMOST_USED_UP);
}

/** Neither the page nor the server reported anything. */
async function assertQuiet({ browser, server }: OpenedPage): Promise<void> {
	assert.deepEqual(await browser.leave(), []);
	assert.deepEqual(browser.errors, []);
	assert.deepEqual([server.errors, server.pageErrors], [[], []]);
}

it("T017 opens and closes the details on a desktop, also after a reconnect", { skip: BROWSER_SKIP }, async () => {
	const started = await opened(DESKTOP);
	const { browser } = started;
	assert.equal(await browser.evaluate(`document.querySelectorAll('${RINGS}').length`), 4);
	const ring = await browser.box(CLAUDE);
	const bar = await browser.box('*:has(> [data-title-bar-slot="items"])');
	assert.ok(ring.height > 0 && ring.height <= 44, `${ring.height}px tall`);
	assert.ok(ring.y >= bar.y && ring.y + ring.height <= bar.y + bar.height, "within the title bar");
	assert.deepEqual(await browser.evaluate(CLAUDE_RING), LOW);
	await browser.click(SUMMARY);
	await browser.settled(DETAILS);
	await browser.click(SUMMARY);
	await browser.wait(gone(DETAILS));
	await reconnected(started);
	await browser.click(SUMMARY);
	await browser.settled(DETAILS);
	await browser.escape();
	await browser.wait(gone(DETAILS));
	await assertQuiet(started);
});

it("T018 opens the details on a phone, also out of ⋯ and after a reconnect", { skip: BROWSER_SKIP }, async () => {
	const started = await opened(PHONE);
	const { browser } = started;
	assert.equal(await browser.evaluate(`document.querySelectorAll('${SUMMARY} [data-quota-track] > svg').length`), 4);
	assert.deepEqual(await browser.evaluate(CLAUDE_RING), LOW);
	await browser.click(SUMMARY);
	await browser.settled(DETAILS);
	await browser.back();
	await browser.wait(gone(DETAILS));
	await browser.size(NARROWEST);
	await browser.click(MORE);
	await browser.click(`[data-title-bar-panel] ${SUMMARY}`);
	await browser.settled(DETAILS);
	await browser.wait(gone("[data-title-bar-panel]"));
	await browser.click(`${DETAILS} [data-sheet-close]`);
	await browser.wait(gone(DETAILS));
	await browser.size(PHONE);
	await reconnected(started);
	await browser.click(SUMMARY);
	await browser.settled(DETAILS);
	await assertQuiet(started);
});

/** What each part of the rings is drawn with: its token, or none where the style mixes two. */
const DRAWN = {
	'[data-quota-track="google-gemini-app"] [data-quota-arc]': "--semantic-color-icon-primary",
	[`${CLAUDE} [data-quota-arc]`]: "--semantic-color-border-warning",
	'[data-quota-track="openai-codex"] [data-quota-arc]': "--semantic-color-border-negative",
	[`${CLAUDE} [data-quota-ring-track]`]: "--semantic-color-border-primary",
	'[data-quota-glyph="google-agy"] path': "--semantic-color-text-message-sender-4",
	'[data-quota-glyph="google-gemini-app"] path': "--semantic-color-text-message-sender-1",
	'[data-quota-glyph="openai-codex"] path': "--semantic-color-text-message-sender-3",
	'[data-quota-glyph="claude-code"] path': undefined,
} as const;

/** Each part's stroke as the page draws it, beside its token's colour in the page's scheme. */
function strokes({ browser }: OpenedPage): Promise<[part: string, stroke: string, token: string | null][]> {
	return browser.evaluate(`(() => {
		const probe = document.body.appendChild(document.createElement("i"));
		const found = Object.entries(${JSON.stringify(Object.fromEntries(Object.entries(DRAWN).map(([part, token]) => [part, token ?? null])))}).map(([part, token]) => {
			if (token !== null) probe.style.color = "var(" + token + ")";
			return [part, getComputedStyle(document.querySelector(part)).stroke, token && getComputedStyle(probe).color];
		});
		probe.remove();
		return found;
	})()`);
}

for (const [name, viewport] of [
	["desktop", DESKTOP],
	["phone", PHONE],
] as const) {
	it(`T019 draws the rings in Elanor's colours, light and dark (${name})`, { skip: BROWSER_SKIP }, async () => {
		const started = await opened(viewport);
		const { browser } = started;
		await writeSnapshot(started);
		for (const run of [...eachMinute]) run();
		await browser.wait(
			`document.querySelectorAll('${SUMMARY} [data-quota-arc], ${RINGS} [data-quota-arc]').length === 4`,
		);
		const drawn = new Set<string>();
		for (const scheme of ["light", "dark"] as const) {
			await browser.evaluate(`document.documentElement.dataset.colorScheme = "${scheme}"`);
			const found = await strokes(started);
			for (const [part, stroke, token] of found) {
				assert.match(stroke, /^(?:rgb|oklch|color|oklab)\(/, part);
				assert.doesNotMatch(stroke, /(?:, 0|\/ 0)\)$/, part);
				if (token !== null) assert.equal(stroke, token, part);
			}
			drawn.add(JSON.stringify(found));
			await browser.screenshot(join(SHOTS, `quota-bar-${name}-${scheme}.png`));
			await browser.click(SUMMARY);
			await browser.settled(DETAILS);
			await browser.screenshot(join(SHOTS, `quota-bar-${name}-${scheme}-details.png`));
			await browser.escape();
			await browser.wait(gone(DETAILS));
		}
		assert.equal(drawn.size, 2, "each scheme has its own colours");
		await assertQuiet(started);
	});
}
