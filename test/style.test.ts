// The stylesheet, as its text says: what no type check sees.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

it("T001 styles with Elanor's tokens only: no colour of its own, no unknown variable", () => {
	const css = readFileSync(new URL("../src/web/quota-bar.module.css", import.meta.url), "utf8");
	const tokens = readFileSync(new URL(import.meta.resolve("@earendil-works/design-tokens/pi.css")), "utf8");
	assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl|oklch|oklab|lab|lch)a?\(/i);
	const unknown = [...css.matchAll(/var\((--[\w-]+)/g)]
		.map(([, name = ""]) => name)
		// Base UI's positioner sets the room it has; the rest is a token, or set in this file.
		.filter((name) => name !== "--available-height" && !`${tokens}${css}`.includes(`${name}:`));
	assert.deepEqual(unknown, []);
});
