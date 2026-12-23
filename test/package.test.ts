// The published package and the workflows that check and publish it, as their files say.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const read = (name: string) => readFileSync(new URL(name, root), "utf8");
const manifest = JSON.parse(read("package.json"));
const ci = read(".github/workflows/ci.yml");
const publish = read(".github/workflows/publish.yml");

/** Asserts that `steps` all stand in `text`, in this order. */
function assertInOrder(text: string, steps: readonly string[]): void {
	const places = steps.map((step) => text.indexOf(step));
	assert.ok(
		places.every((place) => place >= 0),
		String(places),
	);
	assert.deepEqual(
		places.toSorted((first, second) => first - second),
		places,
	);
}

it("T053 has one version everywhere, also where Codex is told it and in the changelog", () => {
	const lock = JSON.parse(read("package-lock.json"));
	const { version } = manifest;
	assert.deepEqual(
		[lock.version, lock.packages[""].version, JSON.parse(read("plugin.json")).version],
		[version, version, version],
	);
	assert.ok(read("src/server/codex-app-server.server.ts").includes(`name: "minty-quota-bar", version: "${version}"`));
	assert.ok(read("CHANGELOG.md").includes(`\n## [${version}]`));
});

it("T054 packs every source file of the plugin, its manifest, the README and the license, and nothing else", () => {
	const isSource = (name: string) => /\.(?:tsx?|css)$/.test(name);
	// One facet file beside package.json and Pi Roam no longer looks for the plugin in src/.
	assert.deepEqual(readdirSync(root).filter(isSource), []);
	const sources = readdirSync(new URL("src/", root), { recursive: true, withFileTypes: true })
		.filter((entry) => !entry.isDirectory())
		.map((entry) => relative(fileURLToPath(root), join(entry.parentPath, entry.name)).replaceAll(sep, "/"));
	assert.deepEqual(
		sources.filter((name) => !isSource(name)),
		[],
	);
	assert.deepEqual(manifest.files.toSorted(), [...sources, "plugin.json", "README.md", "LICENSE"].toSorted());
	assert.deepEqual([manifest.dependencies, manifest.chord], [undefined, undefined]);
});

it("T054 has npm pack exactly the listed files and package.json", () => {
	const output = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
		cwd: root,
		encoding: "utf8",
	});
	const [packed] = JSON.parse(output);
	const paths = packed.files.map(({ path }: { path: string }) => path);
	assert.deepEqual(paths.toSorted(), [...manifest.files, "package.json"].toSorted());
});

it("T055 checks pull requests and main with read access only", () => {
	assert.match(
		ci,
		/^on:\n {2}pull_request:\n {2}push:\n {4}branches:\n {6}- main\n\npermissions:\n {2}contents: read\n/m,
	);
	assert.doesNotMatch(ci, /secrets\.|id-token|contents: write/);
	assertInOrder(ci, ["npm ci --ignore-scripts", "npm run check", "npm test", "npm run test:page"]);
});

it("T056 publishes only what it verified, from the owner's v* tags, and only the publishing job may sign", () => {
	assert.match(publish, /^on:\n {2}push:\n {4}tags:\n {6}- 'v\*'\n\n/m);
	assert.equal(publish.match(/if: github\.actor == github\.repository_owner/g)?.length, 3);
	const [verifying = "", rest = ""] = publish.split("\n  publish:\n");
	const [publishing = "", releasing = ""] = rest.split("\n  release:\n");
	assertInOrder(verifying, [
		"node scripts/release-guard.mjs",
		"npm ci --ignore-scripts",
		"npm run check",
		"npm test",
		"npm run test:page",
		"npm pack --ignore-scripts",
	]);
	assert.match(publishing, /needs: verify\n/);
	assert.match(publishing, /id-token: write/);
	assert.match(publishing, /npm publish .*--access public --provenance --ignore-scripts/);
	assert.match(releasing, /needs: publish\n/);
	assert.match(releasing, /gh release create .*--generate-notes --verify-tag/);
	assert.doesNotMatch(verifying + releasing, /id-token/);
	assert.doesNotMatch(publish, /secrets\.|NPM_TOKEN|NODE_AUTH_TOKEN/);
});

it("T057 pins every action to a commit and runs the Node version the plugin needs", () => {
	const workflows = ci + publish;
	const actions = [...workflows.matchAll(/uses: (\S+)/g)].map(([, action]) => action);
	assert.equal(actions.length, 7);
	for (const action of actions) assert.match(action ?? "", /^actions\/[a-z-]+@[a-f0-9]{40}$/);
	const versions = [...workflows.matchAll(/node-version: '(.+)'/g)].map(([, version]) => `>=${version}`);
	assert.deepEqual(versions, Array(3).fill(manifest.engines.node));
});
