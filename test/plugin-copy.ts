// The plugin as it is installed: its files without this repository's `node_modules`. A server can't load the repository
// itself, as Pi Roam's own plugins lie inside it there, and plugins never lie inside one another. A test may edit it.

import { cp, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const LEFT_OUT = new Set(["node_modules", ".git", "test"]);

/** Copies the plugin into a new temporary folder, the test's to remove. */
export async function pluginCopy(): Promise<string> {
	const folder = await mkdtemp(join(tmpdir(), "quota-bar-plugin-"));
	await cp(ROOT, folder, { recursive: true, filter: (source) => !LEFT_OUT.has(basename(source)) });
	return folder;
}
