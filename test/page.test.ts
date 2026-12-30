import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { showFolder } from "../page/src/folder.ts";
import { LANGUAGES, languageFor } from "../page/src/highlight.ts";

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

test("the notices cover the components, the grammars and the crate", () => {
  const notices = built("notices.txt");
  for (const heading of [
    "Branchpeek",
    "@pierre/diffs ",
    "@pierre/trees ",
    "@shikijs/langs ",
    "Grammars, as collected by tm-grammars",
    "libc ",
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

// Runs the folder's part of the page against a stand-in page and server.
async function show(reply: Response) {
  const heading = { textContent: "Branchpeek" };
  const status = { textContent: "" };
  const page = {
    title: "Branchpeek",
    querySelector: (selector: string) => (selector === "h1" ? heading : null),
    getElementById: (id: string) => (id === "status" ? status : null),
  };
  const asked: string[] = [];
  await showFolder(page, async (url) => {
    asked.push(url);
    return reply;
  });
  assert.deepEqual(asked, ["facts"]);
  return { heading, status, page };
}

test("the page shows the folder and names it in the title", async () => {
  const path = ["", "made-up", "sample-branch"].join("/");
  const shown = await show(Response.json({ path }));
  assert.equal(shown.heading.textContent, path);
  assert.equal(shown.page.title, "sample-branch · Branchpeek");
});

test("the page says when the folder is not open", async () => {
  const shown = await show(new Response("", { status: 404 }));
  assert.equal(shown.heading.textContent, "Branchpeek");
  assert.match(shown.status.textContent, /not open/);
  assert.equal(shown.page.title, "Branchpeek");
});
