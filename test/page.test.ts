import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

// Needs `npm run build:page` first.
const dist = new URL("../page/dist/", import.meta.url);

test("the built page loads its script as a module", () => {
  const html = readFileSync(new URL("index.html", dist), "utf8");
  assert.match(html, /<title>Branchpeek<\/title>/);
  assert.match(html, /<script type="module" src="\/main\.js"><\/script>/);
  assert.ok(existsSync(new URL("main.js", dist)));
});
