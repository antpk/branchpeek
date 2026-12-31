import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { LANGUAGES, languageFor } from "../page/src/highlight.ts";
import {
  MIN_WIDTH,
  maxWidth,
  parseSettings,
  startWidth,
} from "../page/src/settings.ts";

// Needs `npm run build:page` first.
const dist = new URL("../page/dist/", import.meta.url);
const built = (name: string) => readFileSync(new URL(name, dist), "utf8");

test("the built page loads its script and style, and nothing else", () => {
  const html = built("index.html");
  assert.match(html, /<title>Branchpeek<\/title>/);
  assert.match(html, /<script type="module" src="\/main\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\/style\.css" \/>/);
  assert.ok(built("style.css"));
});

test("the entrance's script is small and apart", () => {
  const script = built("open.js");
  assert.ok(script.length < 5000, `${script.length} bytes`);
  assert.ok(built("main.js").length > 100 * script.length);
});

test("the notices cover the components, the grammars and the crate", () => {
  const notices = built("notices.txt");
  for (const heading of [
    "Branchpeek",
    "@pierre/diffs ",
    "@pierre/trees ",
    "@shikijs/langs ",
    "Grammars, as collected by tm-grammars",
    "libc ",
    "Rust standard library ",
    "musl C library ",
    "LLVM libunwind ",
  ]) {
    assert.ok(notices.includes(`=\n${heading}`), heading);
  }
  assert.match(notices, /Files: +yaml\.json/);
});

test("a file gets a bundled language or plain text", () => {
  for (const [name, language] of [
    ["src/main.rs", "rust"],
    ["a.h", "cpp"],
    ["App.TSX", "tsx"],
    ["run.sh", "shellscript"],
    ["sample/Dockerfile", "dockerfile"],
    ["Dockerfile.dev", "dockerfile"],
    ["Makefile", "make"],
    ["Cargo.lock", "toml"],
    ["app.rb", "text"],
    ["index.php", "text"],
    ["README", "text"],
    ["folder.rs/plain", "text"],
    ["constructor", "text"],
    ["x.constructor", "text"],
  ] as const) {
    assert.equal(languageFor(name), language, name);
  }
  // Every name it can give is a grammar that exists.
  for (const language of LANGUAGES) {
    import.meta.resolve(`@shikijs/langs/${language}`);
  }
});

test("stored settings that are missing or garbage give the defaults", () => {
  const defaults = {
    width: null,
    hidden: false,
    changesOnly: false,
    view: "auto",
    wrap: null,
    rendered: false,
  };
  for (const text of [null, "", "{", "null", "7", '"a"', "[]"]) {
    assert.deepEqual(parseSettings(text), defaults, String(text));
  }
  assert.deepEqual(
    parseSettings('{"width":"300","hidden":1,"changesOnly":"yes"}'),
    defaults,
  );
  assert.equal(parseSettings('{"wrap":false}').wrap, false);
  assert.equal(parseSettings('{"wrap":"yes"}').wrap, null);
  assert.deepEqual(
    parseSettings(
      '{"width":300,"hidden":true,"changesOnly":true,"view":"split"}',
    ),
    {
      width: 300,
      hidden: true,
      changesOnly: true,
      view: "split",
      wrap: null,
      rendered: false,
    },
  );
});

test("the panel starts narrower in a narrow window, within its limits", () => {
  assert.equal(startWidth(null, 1400), 320);
  assert.equal(startWidth(null, 650), 230);
  assert.equal(startWidth(500, 650), 260);
  assert.equal(startWidth(500, 1400), 500);
  assert.equal(startWidth(1, 1400), MIN_WIDTH);
  assert.equal(startWidth(99999, 1400), maxWidth(1400));
});
