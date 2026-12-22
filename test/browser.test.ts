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

/** Writes Claude's file, observed now, with `used` percent of its 5 hours used. */
async function writeClaude({ server }: OpenedPage, used: number): Promise<void> {
	const folder = join(server.home, ".local", "state", "pi-quota-bar");
	await mkdir(folder, { recursive: true, mode: 0o700 });
	const state = { v: 1, observedAt: Date.now(), limits: { five_hour: { used } } };
	await writeFile(join(folder, "claude-code.json"), JSON.stringify(state), { mode: 0o600 });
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

const SUMMARY = "button:has([data-quota-track])";
const CLAUDE = '[data-quota-track="claude-code"]';
const DETAILS = '[role="dialog"]:has([role="progressbar"])';
const MORE = "button[data-title-bar-more]:not([hidden])";
/** Narrow enough that the item no longer fits beside the logo and the account. */
const NARROWEST: Viewport = { ...PHONE, width: 150 };

const gone = (selector: string) => `document.querySelector('${selector}') === null`;

/** Cuts the page's connection, then sees a new quota come over the one it makes next. */
async function reconnected(started: OpenedPage, shown: string): Promise<void> {
	const { browser } = started;
	const before = await browser.evaluate<number>("testSockets.length");
	await browser.evaluate("testSockets.forEach((socket) => socket.close())");
	await browser.wait(`testSockets.length > ${before} && testSockets.at(-1).readyState === WebSocket.OPEN`);
	await writeClaude(started, 95);
	for (const run of [...eachMinute]) run();
	await browser.wait(`document.querySelector('${CLAUDE}')?.textContent === ${JSON.stringify(shown)}`);
}

/** Neither the page nor the server reported anything. */
async function assertQuiet({ browser, server }: OpenedPage): Promise<void> {
	assert.deepEqual(await browser.leave(), []);
	assert.deepEqual(browser.errors, []);
	assert.deepEqual([server.errors, server.pageErrors], [[], []]);
}

it("T048 opens and closes the details on a desktop, also after a reconnect", { skip: BROWSER_SKIP }, async () => {
	const started = await opened(DESKTOP);
	const { browser } = started;
	assert.equal(await browser.text(CLAUDE), "Claude 20%!");
	await browser.click(SUMMARY);
	await browser.settled(DETAILS);
	await browser.screenshot(join(SHOTS, "quota-bar-desktop.png"));
	await browser.click(SUMMARY);
	await browser.wait(gone(DETAILS));
	await reconnected(started, "Claude 5%!!");
	await browser.click(SUMMARY);
	await browser.settled(DETAILS);
	await browser.escape();
	await browser.wait(gone(DETAILS));
	await assertQuiet(started);
});

it("T048 opens the details on a phone, also out of ⋯ and after a reconnect", { skip: BROWSER_SKIP }, async () => {
	const started = await opened(PHONE);
	const { browser } = started;
	await browser.click(SUMMARY);
	await browser.settled(DETAILS);
	await browser.screenshot(join(SHOTS, "quota-bar-phone.png"));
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
	await reconnected(started, "!!");
	await browser.click(SUMMARY);
	await browser.settled(DETAILS);
	await assertQuiet(started);
});
