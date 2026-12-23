// The quotas on the server: one reading (`QuotaCache`) while any owner's page shows it, however many do. The state files
// are read every minute, the commands and Claude's usage as often as their probes allow; it all stops with the last
// page. Whether Claude's usage is asked is one stored setting (`QuotaSettings`). Only owners may hold any of it
// (`admitOwner`).

import { isAbsolute, join } from "node:path";
import { bool, defineFacet, obj, oneOf, type RegistryValue } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { evaluateQuota, type ProbeRead } from "./domain/quota.ts";
import { QuotaSnapshotView, QuotaView, SetClaudeOAuth } from "./own.ts";
import { quotaBarPlugin } from "./plugin.ts";
import { agyProbe } from "./server/agy.server.ts";
import { claudeOAuthProbe } from "./server/claude-oauth.server.ts";
import { codexProbe } from "./server/codex-app-server.server.ts";
import type { Probe, ProbeUser } from "./server/probe.server.ts";
import { readStateFiles, type StateFiles } from "./server/source.server.ts";

/** The stored setting: on until an owner turns it off. */
const SettingsDoc = quotaBarPlugin.document("settings", {
	schema: obj({ claudeOAuth: bool() }),
	version: 1,
	persist: true,
	// One small value: a checkpoint each time keeps it a single row.
	checkpointWhen: () => true,
	initial: () => ({ claudeOAuth: true }),
});

/** The setting and its change. It checks no caller: `QuotaView` admits the owners. */
const QuotaSettings = quotaBarPlugin.local("settings", {
	version: 1,
	params: {},
	members: { claudeOAuthEnabled: bool(), setClaudeOAuth: SetClaudeOAuth },
});

/**
 * The one reading the pages share. Its only param has one value, and is there for the object's lifetime: Chord keeps a
 * local object without params from the server's start to its end, and one with params only while something holds it.
 */
const QuotaCache = quotaBarPlugin.local("cache", {
	version: 1,
	params: { held: oneOf("by-pages") },
	members: { snapshot: QuotaSnapshotView },
});

export default defineFacet((host) => {
	host.serve(QuotaSettings, (_params, self) => {
		const stored = self.document(SettingsDoc);
		return {
			claudeOAuthEnabled: self.derive([stored], ([{ claudeOAuth }]) => claudeOAuth),
			setClaudeOAuth: async ({ enabled }, context) => {
				await stored.change((draft) => {
					draft.claudeOAuth = enabled;
				}, context);
				return null;
			},
		};
	});
	host.serve(QuotaCache, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const settings = self.get(QuotaSettings, {});
		const snapshot = self.writable<QuotaSnapshotView>(NOTHING_YET);
		const reading = self.open(
			async () => {
				// Opened once the settings are live: with the setting off, nothing is asked even once.
				const opened = new QuotaReading(runtime, (read) => snapshot.set(read));
				opened.setClaudeOAuth(settings.claudeOAuthEnabled.value);
				await opened.start();
				return opened;
			},
			(opened) => opened.stop(),
		);
		self.on(settings.claudeOAuthEnabled, ({ value }) => reading.value.setClaudeOAuth(value));
		return { snapshot: self.derive([snapshot], ([value]) => value) };
	});
	host.serve(
		QuotaView,
		(_params, _principal, _admitted, self) => {
			const settings = self.get(QuotaSettings, {});
			return {
				snapshot: self.get(QuotaCache, { held: "by-pages" }).snapshot,
				claudeOAuthEnabled: settings.claudeOAuthEnabled,
				setClaudeOAuth: (change, context) => settings.setClaudeOAuth(change, context),
			};
		},
		{
			admit: admitOwner,
		},
	);
});

const NOT_READ: StateFiles = { claudeState: { kind: "missing" }, snapshot: { kind: "missing" } };
const PENDING: ProbeRead = { kind: "pending" };
const NOTHING_YET = evaluateQuota({ ...NOT_READ, claudeOAuth: PENDING, agy: PENDING, codex: PENDING }, 0);
const MINUTE_MS = 60_000;

/** Claude's usage while it is asked: turned off, `stop` ends its request and it is dropped with its answer. */
type ClaudeOAuth = { readonly probe: Probe; readonly stop: AbortController };

/** The files and commands read again and again from `start` to `stop`, each change told to `show`. */
class QuotaReading {
	readonly #user: ProbeUser;
	readonly #directory: string;
	readonly #probes;
	readonly #show: (snapshot: QuotaSnapshotView) => void;
	readonly #stopped = new AbortController();
	#claudeOAuth: ClaudeOAuth | undefined;
	#started = false;
	#files = NOT_READ;
	#shown = "";
	#timer: NodeJS.Timeout | undefined;

	constructor(
		{ value: { home, machine } }: RegistryValue<ServerRuntime>,
		show: (snapshot: QuotaSnapshotView) => void,
	) {
		this.#user = { home, user: machine.user };
		this.#directory = stateDirectory(home);
		this.#probes = { agy: agyProbe(this.#user), codex: codexProbe(this.#user) };
		this.#show = show;
	}

	/** Reads the files, so that the first page starts with them; the commands answer later. */
	async start(): Promise<void> {
		await this.#readFiles();
		this.#started = true;
		this.#refresh();
		this.#timer = setInterval(() => {
			void this.#readFiles();
			this.#refresh();
		}, MINUTE_MS);
	}

	/** Asks Claude's usage from now on (at once, when started), or stops asking and forgets what it said. */
	setClaudeOAuth(enabled: boolean): void {
		if (enabled === (this.#claudeOAuth !== undefined)) return;
		this.#claudeOAuth?.stop.abort();
		this.#claudeOAuth = enabled ? { probe: claudeOAuthProbe(this.#user), stop: new AbortController() } : undefined;
		if (!this.#started) return;
		this.#evaluate();
		this.#refreshClaudeOAuth();
	}

	/** Ends the timer and the commands still running; nothing is shown after it. */
	stop(): void {
		clearInterval(this.#timer);
		this.#stopped.abort();
	}

	async #readFiles(): Promise<void> {
		this.#files = await readStateFiles(this.#directory);
		this.#evaluate();
	}

	#refresh(): void {
		for (const probe of Object.values(this.#probes)) this.#ask(probe, this.#stopped.signal);
		this.#refreshClaudeOAuth();
	}

	#refreshClaudeOAuth(): void {
		if (this.#claudeOAuth === undefined) return;
		const { probe, stop } = this.#claudeOAuth;
		this.#ask(probe, AbortSignal.any([this.#stopped.signal, stop.signal]));
	}

	#ask(probe: Probe, signal: AbortSignal): void {
		void probe.refresh(signal).then(() => this.#evaluate());
	}

	/** Shows the quotas as they stand now, if a track changed. */
	#evaluate(): void {
		if (this.#stopped.signal.aborted) return;
		const { agy, codex } = this.#probes;
		const read = evaluateQuota(
			{
				...this.#files,
				claudeOAuth: this.#claudeOAuth?.probe.latest() ?? PENDING,
				agy: agy.latest(),
				codex: codex.latest(),
			},
			Date.now(),
		);
		const tracks = JSON.stringify(read.tracks);
		if (tracks === this.#shown) return;
		this.#shown = tracks;
		this.#show(read);
	}
}

/** The folder of the state files: `pi-quota-bar`'s own, or the one the server's environment names. */
function stateDirectory(home: string): string {
	const named = process.env.PI_QUOTA_BAR_STATE_DIR;
	return named !== undefined && isAbsolute(named) ? named : join(home, ".local", "state", "pi-quota-bar");
}
