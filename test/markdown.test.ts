import assert from "node:assert/strict";
import { test } from "node:test";
import {
  classify,
  createSlugger,
  decodeEntities,
  dropComments,
  htmlPieces,
  MAX_CELLS,
  MAX_CHARS,
  pictureTarget,
  sideFiles,
  slug,
  tooMuch,
  trimBreaks,
} from "../page/src/markdown-rules.ts";
import type { Entry } from "../page/src/model.ts";
import { renderKind } from "../page/src/rendered.ts";

const entry = (
  path: string,
  state: Entry["state"] = "unchanged",
  more: Partial<Entry> = {},
): Entry => ({
  path,
  oldPath: null,
  state,
  untracked: false,
  conflicted: false,
  symlink: false,
  submodule: false,
  ...more,
});

test("Markdown files have a rendered view", () => {
  assert.equal(renderKind("README.md"), "markdown");
  assert.equal(renderKind("docs/a.MARKDOWN"), "markdown");
  assert.equal(renderKind("a.md/b.rs"), null);
});

test("a reference is followed from the document's folder", () => {
  const path = (href: string, from = "docs/guide/a.md") => {
    const target = classify(href, from);
    return target.kind === "path" ? target.path : target.kind;
  };
  assert.equal(path("b.md"), "docs/guide/b.md");
  assert.equal(path("./img/c%20d.png"), "docs/guide/img/c d.png");
  assert.equal(path("../b.md#part"), "docs/b.md");
  assert.equal(path("/b.md?plain=1"), "b.md");
  assert.equal(path("%zz.md"), "docs/guide/%zz.md");
  assert.equal(path("../../b.md"), "b.md");
  for (const href of [
    "../../../b.md",
    "%2e%2e/%2e%2e/%2e%2e/b.md",
    "/../b.md",
    "a%2F..%2Fb.md",
    "sub/",
    "..",
    "?x",
    "",
  ]) {
    assert.equal(path(href), "none", href);
  }
});

test("only web and mail addresses open, whatever the spelling", () => {
  for (const href of [
    "javascript:alert(1)",
    "JaVaScRiPt:alert(1)",
    "  javascript:alert(1)",
    "\u00a0javascript:alert(1)",
    "java\tscript:alert(1)",
    "java\nscript:alert(1)",
    "\u0001javascript:alert(1)",
    "vbscript:x",
    "data:text/html,x",
    "file:///etc",
    "ftp://host/a",
    "//host/a",
    "\\\\host\\a",
    "/\\host/a",
    "http://[",
  ]) {
    assert.equal(classify(href, "a.md").kind, "none", JSON.stringify(href));
  }
  assert.deepEqual(classify("HTTPS://Example.test/x", "a.md"), {
    kind: "external",
    url: "https://example.test/x",
    web: true,
  });
  assert.equal(
    classify(["mailto:a", "example.test"].join("@"), "a.md").kind,
    "external",
  );
  assert.deepEqual(classify("#A%20b", "a.md"), { kind: "anchor", name: "a b" });
});

test("a picture is drawn only from a listed file of the same side", () => {
  const files = [
    entry("new.png", "new"),
    entry("gone.png", "deleted"),
    entry("img/now.png", "moved", { oldPath: "was.png" }),
    entry("link.png", "unchanged", { symlink: true }),
    entry("a.txt"),
  ];
  const found = (href: string, side: "old" | "new") => {
    const target = pictureTarget(href, "a.md", files, sideFiles(files, side));
    return "number" in target ? target.number : target.instead;
  };
  assert.equal(found("new.png", "new"), 0);
  assert.equal(found("new.png", "old"), "Picture not in the list: new.png");
  assert.equal(found("gone.png", "old"), 1);
  assert.equal(found("gone.png", "new"), "Picture not in the list: gone.png");
  assert.equal(found("was.png", "old"), 2);
  assert.equal(found("img/now.png", "new"), 2);
  assert.equal(found("was.png", "new"), "Picture not in the list: was.png");
  assert.equal(found("link.png", "new"), "Not a picture: link.png");
  assert.equal(found("a.txt", "new"), "Not a picture: a.txt");
  for (const href of [
    "http://example.test/a.png",
    "//example.test/a.png",
    "data:image/png;base64,AAAA",
    "../a.png",
    "javascript:x",
  ]) {
    assert.equal(found(href, "new"), `Picture not loaded: ${href}`);
  }
});

test("character references are decoded once", () => {
  assert.equal(
    decodeEntities("&amp;lt; &lt; &#65;&#x42; &copy;"),
    "&lt; < AB ©",
  );
  assert.equal(
    decodeEntities("&constructor; &nope; &amp"),
    "&constructor; &nope; &amp",
  );
  assert.equal(decodeEntities("&#0;&#xD800;&#9999999;"), "\ufffd".repeat(3));
});

test("comments are hidden and br breaks a line in raw HTML", () => {
  assert.equal(dropComments("a<!-- b -->c<!---->d<!-- e"), "acd<!-- e");
  assert.deepEqual(htmlPieces("a<BR />b<br>c"), ["a", "b", "c"]);
  // Fast on many comments that never close.
  assert.equal(dropComments("<!--".repeat(100_000)).length, 400_000);
});

test("headings get anchors as GitHub makes them, each its own", () => {
  assert.equal(slug(" The `API`, v2.0 – a_b! "), "the-api-v20--a_b");
  assert.equal(slug("Ünïcode 見出し"), "ünïcode-見出し");
  const next = createSlugger();
  assert.deepEqual(["a", "a", "a-1", "a"].map(next), [
    "a",
    "a-1",
    "a-1-1",
    "a-2",
  ]);
});

test("a document that could freeze the page is not lexed", () => {
  assert.equal(tooMuch("# A\n\n- b\n  - c\n\n|a|b|\n|-|-|\n|1|2|\n"), false);
  assert.equal(tooMuch("a".repeat(MAX_CHARS + 1)), true);
  assert.equal(tooMuch(`${">".repeat(100_000)}a`), true);
  assert.equal(tooMuch("- ".repeat(100) + "a"), true);
  assert.equal(tooMuch(`${" ".repeat(500)}- a`), true);
  // Every short row is padded to the header's width.
  const wide = `${"|a".repeat(1000)}|\n${"|-".repeat(1000)}|\n`;
  assert.equal(tooMuch(`${wide}${"|x|\n".repeat(10_000)}`), true);
  assert.equal(
    tooMuch(`> ${wide.replaceAll("\n", "\n> ")}x\n`.repeat(100)),
    true,
  );
});

test("the line breaks around raw HTML go, in no time", () => {
  assert.equal(trimBreaks("\n\na\n\nb\n\n"), "\na\n\nb");
  assert.equal(trimBreaks("\n"), "");
  const long = `<pre>${"\n".repeat(MAX_CHARS)}</pre>`;
  const started = performance.now();
  assert.equal(trimBreaks(long), long);
  assert.ok(performance.now() - started < 1000);
});

test("texts drawn together share the cells of their tables", () => {
  const table = `${"|x".repeat(100)}|\n${"|-".repeat(100)}|\n${"|x|\n".repeat(98)}`;
  const room = { cells: MAX_CELLS };
  assert.equal(tooMuch(table), false);
  const taken = Array.from({ length: 30 }, () => tooMuch(table, room));
  assert.equal(taken.indexOf(true), Math.floor(MAX_CELLS / 10_100));
  assert.equal(tooMuch("no table", room), false);
});
