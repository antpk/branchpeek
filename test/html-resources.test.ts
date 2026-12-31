import assert from "node:assert/strict";
import test from "node:test";
import {
  cssReferences,
  MAX_BYTES,
  MAX_FILES,
  MAX_REFERENCES,
  resolveResources,
  type Source,
} from "../page/src/html-resources.ts";
import type { Want } from "../page/src/html-rules.ts";

const found = (css: string) =>
  cssReferences(css).map(({ href, condition }) =>
    condition === undefined ? href : [href, condition],
  );

test("url() and @import are found, but not in comments or strings", () => {
  assert.deepEqual(found("a{b:url(x.png)} c{d:URL( 'y z.png' )}"), [
    "x.png",
    "y z.png",
  ]);
  assert.deepEqual(found('a{b:url("q\\"r.png")}b{c:url(a\\ b.png)}'), [
    'q"r.png',
    "a b.png",
  ]);
  assert.deepEqual(found('/* url(no.png) */ a{content:"url(no.png)"}'), []);
  assert.deepEqual(found("a{b:myurl(no.png)} @imports 'no.css';"), []);
  assert.deepEqual(
    found(
      "@import 'a.css'; @import url(b.css) screen and (min-width: 1px);\n" +
        "@import/* c */\"c.css\" /* d */ print;@import url('d.css')",
    ),
    [
      ["a.css", ""],
      ["b.css", "screen and (min-width: 1px)"],
      ["c.css", "print"],
      ["d.css", ""],
    ],
  );
  assert.deepEqual(found("url(unclosed.png"), []);
});

test("long runs of spaces and quotes take no quadratic time", () => {
  const start = performance.now();
  const spaces = " ".repeat(500_000);
  cssReferences(`url(${spaces}x${spaces}y @import ${spaces}`);
  cssReferences('url("'.repeat(20_000));
  cssReferences("/*".repeat(100_000));
  assert.ok(performance.now() - start < 2000);
});

/** A made-up side: each path's content, by its number. */
function side(files: Record<string, string>) {
  const paths = Object.keys(files);
  const read: string[] = [];
  const source: Source = {
    text: async (number) => {
      read.push(paths[number] as string);
      return files[paths[number] as string] as string;
    },
    bytes: async (number) => {
      const content = files[paths[number] as string] as string;
      read.push(paths[number] as string);
      return { url: `data:x/y,${content}`, size: content.length };
    },
  };
  const listed = new Map(paths.map((path, number) => [path, number]));
  return { source, listed, read };
}

const want = (over: Partial<Want>): Want => ({
  type: "want",
  sheets: [],
  pictures: [],
  styles: [],
  ...over,
});

test("references are resolved from the file that names them", async () => {
  const { source, listed } = side({
    "site/css/main.css": "@import 'more.css' screen; a{b:url(../img/a.png)}",
    "site/css/more.css": "c{d:url(../font/f.woff2)}",
    "site/img/a.png": "A",
    "site/font/f.woff2": "F",
    "site/img/b.svg": "B",
    "site/notes.txt": "N",
  });
  const { have, leftOut } = await resolveResources(
    want({
      sheets: [{ id: 0, href: "css/main.css" }],
      pictures: [
        { id: 0, href: "img/b.svg" },
        { id: 1, href: "../../out.png" },
        { id: 2, href: "img/unlisted.png" },
        { id: 3, href: "https://example.test/a.png" },
        { id: 4, href: "notes.txt" },
        { id: 5, href: "/site/img/a.png" },
      ],
      styles: [
        {
          id: 0,
          text: "@import url(https://example.test/x.css);x{y:url(img/b.svg#part)}z{w:url(#f)}",
        },
      ],
    }),
    "site/page.html",
    listed,
    source,
  );
  assert.equal(leftOut, false);
  assert.equal(
    have.sheets[0]?.css,
    '@media screen{\nc{d:url("data:x/y,F")}\n} a{b:url("data:x/y,A")}',
  );
  assert.deepEqual(
    have.pictures.map(({ url }) => url),
    ["data:x/y,B", null, null, null, null, "data:x/y,A"],
  );
  assert.equal(have.styles[0]?.text, 'x{y:url("data:x/y,B#part")}z{w:url(#f)}');
  const none = await resolveResources(
    want({ styles: [{ id: 0, text: "a{b:url(//host/x.png)}" }] }),
    "a.html",
    listed,
    source,
  );
  assert.equal(none.have.styles[0]?.text, 'a{b:url("data:,")}');
});

test("imports stop at depth three, also of a file that imports itself", async () => {
  const { source, listed, read } = side({
    "a.css": "@import 'a.css';@import 'a.css';p{}",
  });
  const { have } = await resolveResources(
    want({ sheets: [{ id: 0, href: "a.css" }] }),
    "a.html",
    listed,
    source,
  );
  assert.equal(have.sheets[0]?.css?.match(/p\{\}/g)?.length, 15);
  assert.deepEqual(read, ["a.css"]);
  const { leftOut } = await resolveResources(
    want({ sheets: [{ id: 0, href: "a.css" }] }),
    "a.html",
    listed,
    source,
  );
  assert.equal(leftOut, true);
});

test("an @import with a condition is wrapped, and one with supports dropped", async () => {
  const { source, listed, read } = side({
    "a.css": "p{}",
    "b.css": "q{}",
  });
  const { have, leftOut } = await resolveResources(
    want({
      styles: [
        { id: 0, text: "@import 'a.css' layer(base) screen;" },
        { id: 1, text: "@import 'b.css' supports(display: grid);x{}" },
        { id: 2, text: 'y{z:url(" #grad")}' },
      ],
    }),
    "a.html",
    listed,
    source,
  );
  assert.deepEqual(
    have.styles.map(({ text }) => text),
    ["@layer base{\n@media screen{\np{}\n}\n}", "x{}", 'y{z:url(" #grad")}'],
  );
  assert.deepEqual(read, ["a.css"]);
  assert.equal(leftOut, false);
});

test("the limits on files, bytes and repeats leave the rest out", async () => {
  const many = Object.fromEntries(
    Array.from({ length: MAX_FILES + 1 }, (_, i) => [`${i}.png`, "x"]),
  );
  const pictures = Object.keys(many).map((href, id) => ({ id, href }));
  const files = side(many);
  const counted = await resolveResources(
    want({ pictures }),
    "a.html",
    files.listed,
    files.source,
  );
  assert.equal(counted.leftOut, true);
  assert.equal(files.read.length, MAX_FILES);
  assert.equal(counted.have.pictures.at(-1)?.url, null);

  const big = "x".repeat(MAX_BYTES / 2 + 1);
  const large = side({ "a.png": big, "b.png": big, "c.png": "c" });
  const sized = await resolveResources(
    want({
      pictures: ["a.png", "b.png", "c.png"].map((href, id) => ({ id, href })),
    }),
    "a.html",
    large.listed,
    large.source,
  );
  assert.equal(sized.leftOut, true);
  assert.deepEqual(
    sized.have.pictures.map(({ url }) => url !== null),
    [true, false, true],
  );

  const repeated = side({ "a.png": "x".repeat(MAX_BYTES - 100) });
  const inserted = await resolveResources(
    want({ styles: [{ id: 0, text: "a{b:url(a.png)}".repeat(100) }] }),
    "a.html",
    repeated.listed,
    repeated.source,
  );
  assert.equal(inserted.leftOut, true);
  assert.ok((inserted.have.styles[0]?.text.length ?? 0) < 5 * MAX_BYTES);
});

test("hostile CSS of 2 MiB takes no more than one pass", async () => {
  const size = 2 * 1024 * 1024;
  const full = (part: string, head = "", tail = "") =>
    head + part.repeat(Math.ceil(size / part.length)) + tail;
  const shapes = [
    `@import ${"/**/".repeat(30)}x;`,
    full("/**/", "@import ", "x;"),
    full(" ", "@import", "x;"),
    full("@import /**/ "),
    full("@import /*"),
    full("/* ", "@import 'a' "),
    full("/*a", "@import 'a' "),
    full("*", "/*"),
    full("a", '"'),
    full('\\"', "url('"),
    full("url("),
    full("url( "),
    full("url(a)"),
    full("url(#a)"),
    full('url("'),
    full(" ", "url(", "x y"),
    full(" ", "url(x", "y"),
    full("a", "url("),
    full("\\a ", "url(", ")"),
  ];
  const { source, listed } = side({ a: "" });
  for (const [i, css] of shapes.entries()) {
    const started = performance.now();
    cssReferences(css);
    await resolveResources(
      want({ styles: [{ id: 0, text: css }] }),
      "a.html",
      listed,
      source,
    );
    const took = performance.now() - started;
    assert.ok(took < 3000, `shape ${i} took ${Math.round(took)} ms`);
  }
});

test("references and searched text have one budget for a whole file", async () => {
  const twice = "@import 'a.css';@import 'a.css';";
  const full = (part: string) =>
    twice + part.repeat(Math.floor((2 * 1024 * 1024 - 100) / part.length));
  for (const [name, part] of [
    ["outside", "url(http:)"],
    ["long", `url(${"%41/".repeat(500)}a)`],
    ["plain", ";"],
    ["listed", "url(a.png)"],
  ] as const) {
    const { source, listed } = side({ "a.css": full(part), "a.png": "" });
    const started = performance.now();
    const { leftOut } = await resolveResources(
      want({ sheets: [{ id: 0, href: "a.css" }] }),
      "a.html",
      listed,
      source,
    );
    const took = performance.now() - started;
    assert.equal(leftOut, true, name);
    assert.ok(took < 2000, `${name} took ${Math.round(took)} ms`);
  }
  // Past the budget, a reference of any place loads nothing.
  const { source, listed, read } = side({ "a.png": "A", "b.css": "p{}" });
  const { have } = await resolveResources(
    want({
      styles: [
        { id: 0, text: "url(#a)".repeat(MAX_REFERENCES) },
        { id: 1, text: "@import 'b.css';x{y:url(a.png)}" },
      ],
    }),
    "a.html",
    listed,
    source,
  );
  assert.equal(have.styles[1]?.text, 'x{y:url("data:,")}');
  assert.deepEqual(read, []);
});
