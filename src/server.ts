// The quotas on the server: one reading (`QuotaCache`) while any owner's page shows it, however many do. The state files
// are read every minute and the commands as often as their probes allow; it all stops with the last page. Only owners
// may hold it (`admitOwner`).

import { isAbsolute, join } from "node:path";
import { defineFacet, oneOf, type RegistryValue } from "@earendil-works/pi-roam/v1";
import { admitOwner, ServerRuntime } from "@earendil-works/pi-roam/v1/server";
import { evaluateQuota, type ProbeRead } from "./domain/quota.ts";
import { QuotaSnapshotView, QuotaView } from "./own.ts";
import { quotaBarPlugin } from "./plugin.ts";
import { agyProbe } from "./server/agy.server.ts";
import { codexProbe } from "./server/codex-app-server.server.ts";
import { readStateFiles, type StateFiles } from "./server/source.server.ts";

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
	host.serve(QuotaCache, (_params, self) => {
		const runtime = self.registry(ServerRuntime);
		const snapshot = self.writable<QuotaSnapshotView>(NOTHING_YET);
		self.open(
			async () => {
				const reading = new QuotaReading(runtime, (read) => snapshot.set(read));
				await reading.start();
				return reading;
			},
			(reading) => reading.stop(),
		);
		return { snapshot: self.derive([snapshot], ([value]) => value) };
	});
	host.serve(
		QuotaView,
		(_params, _principal, _admitted, self) => ({ snapshot: self.get(QuotaCache, { held: "by-pages" }).snapshot }),
		{
			admit: admitOwner,
		},
	);
});

const NOT_READ: StateFiles = { claudeState: { kind: "missing" }, snapshot: { kind: "missing" } };
const PENDING: ProbeRead = { kind: "pending" };
const NOTHING_YET = evaluateQuota({ ...NOT_READ, claudeOAuth: PENDING, agy: PENDING, codex: PENDING }, 0);
const MINUTE_MS = 60_000;

/** The files and commands read again and again from `start` to `stop`, each change told to `show`. */
class QuotaReading {
	readonly #directory: string;
	readonly #probes;
	readonly #show: (snapshot: QuotaSnapshotView) => void;
	readonly #stopped = new AbortController();
	#files = NOT_READ;
	#shown = "";
	#timer: NodeJS.Timeout | undefined;

	constructor(
		{ value: { home, machine } }: RegistryValue<ServerRuntime>,
		show: (snapshot: QuotaSnapshotView) => void,
	) {
		const user = { home, user: machine.user };
		this.#directory = stateDirectory(home);
		this.#probes = { agy: agyProbe(user), codex: codexProbe(user) };
		this.#show = show;
	}

	/** Reads the files, so that the first page starts with them; the commands answer later. */
	async start(): Promise<void> {
		await this.#readFiles();
		this.#runCommands();
		this.#timer = setInterval(() => {
			void this.#readFiles();
			this.#runCommands();
		}, MINUTE_MS);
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

	#runCommands(): void {
		for (const probe of Object.values(this.#probes)) {
			void probe.refresh(this.#stopped.signal).then(() => this.#evaluate());
		}
	}

	/** Shows the quotas as they stand now, if a track changed. */
	#evaluate(): void {
		if (this.#stopped.signal.aborted) return;
		const { agy, codex } = this.#probes;
		const read = evaluateQuota(
			{ ...this.#files, claudeOAuth: PENDING, agy: agy.latest(), codex: codex.latest() },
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
