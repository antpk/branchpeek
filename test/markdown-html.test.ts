import assert from "node:assert/strict";
import { test } from "node:test";
import type { Piece } from "../page/src/markdown-html.ts";
import { htmlTokens } from "../page/src/markdown-html.ts";

/** The pieces of one raw HTML string. */
const tokens = (html: string): Piece[] => htmlTokens(html);

test("plain text between tags is kept as it is written", () => {
  assert.deepEqual(tokens("hello"), [{ kind: "text", value: "hello" }]);
  // Entities are decoded later, not here.
  assert.deepEqual(tokens("a &amp; b"), [{ kind: "text", value: "a &amp; b" }]);
  assert.deepEqual(tokens(""), []);
});

test("comments are dropped and an unclosed one stays", () => {
  assert.deepEqual(tokens("a<!-- hidden -->b"), [
    { kind: "text", value: "ab" },
  ]);
  assert.deepEqual(tokens("<!-- x -->"), []);
  assert.deepEqual(tokens("<!---->"), []);
  assert.deepEqual(tokens("a<!-- never closes"), [
    { kind: "text", value: "a<!-- never closes" },
  ]);
});

test("an allowed tag opens and closes with its raw text", () => {
  assert.deepEqual(tokens("<p>hi</p>"), [
    { kind: "open", name: "p", attrs: {}, raw: "<p>" },
    { kind: "text", value: "hi" },
    { kind: "close", name: "p", raw: "</p>" },
  ]);
  assert.deepEqual(tokens("<DIV>x</DIV>"), [
    { kind: "open", name: "div", attrs: {}, raw: "<DIV>" },
    { kind: "text", value: "x" },
    { kind: "close", name: "div", raw: "</DIV>" },
  ]);
  assert.deepEqual(tokens("<h1> </h1 >"), [
    { kind: "open", name: "h1", attrs: {}, raw: "<h1>" },
    { kind: "text", value: " " },
    { kind: "close", name: "h1", raw: "</h1 >" },
  ]);
});

test("a split tag stands on its own", () => {
  assert.deepEqual(tokens('<div align="center">'), [
    {
      kind: "open",
      name: "div",
      attrs: { align: "center" },
      raw: '<div align="center">',
    },
  ]);
  assert.deepEqual(tokens("</div>"), [
    { kind: "close", name: "div", raw: "</div>" },
  ]);
  // A close of a name that is not allowed is a literal.
  assert.deepEqual(tokens("</marquee>"), [
    { kind: "literal", value: "</marquee>" },
  ]);
});

test("void tags need no close and `/>` on others is ignored", () => {
  for (const raw of ["<br>", "<hr>", '<img src="a.png">', "<br/>", "<img />"]) {
    const pieces = tokens(raw);
    assert.equal(pieces.length, 1, raw);
    assert.equal(pieces[0]?.kind, "open", raw);
  }
  // `<div/>` is an open div, not a closed one.
  assert.deepEqual(tokens("<div/>x"), [
    { kind: "open", name: "div", attrs: {}, raw: "<div/>" },
    { kind: "text", value: "x" },
  ]);
});

test("only the listed attributes are kept", () => {
  assert.deepEqual(
    tokens('<p align="center" style="x" class="y" id="z" onclick="q">'),
    [
      {
        kind: "open",
        name: "p",
        attrs: { align: "center" },
        raw: '<p align="center" style="x" class="y" id="z" onclick="q">',
      },
    ],
  );
  assert.deepEqual(tokens('<a href="ok" rel="nofollow">')[0], {
    kind: "open",
    name: "a",
    attrs: { href: "ok" },
    raw: '<a href="ok" rel="nofollow">',
  });
  assert.deepEqual(
    tokens(
      '<img src="a.png" alt="t" title="T" width="50%" height="10" srcset="b.png">',
    )[0],
    {
      kind: "open",
      name: "img",
      attrs: { src: "a.png", alt: "t", title: "T", width: "50%", height: "10" },
      raw: '<img src="a.png" alt="t" title="T" width="50%" height="10" srcset="b.png">',
    },
  );
  // Attributes of other elements are dropped where they are not listed.
  assert.deepEqual(tokens('<p title="t" src="a.png">')[0], {
    kind: "open",
    name: "p",
    attrs: {},
    raw: '<p title="t" src="a.png">',
  });
  assert.deepEqual(tokens('<td align="center" width="10">')[0], {
    kind: "open",
    name: "td",
    attrs: { align: "center", width: "10" },
    raw: '<td align="center" width="10">',
  });
});

test("align keeps only left, center and right, lower cased", () => {
  assert.deepEqual(tokens('<div align="CENTER">')[0], {
    kind: "open",
    name: "div",
    attrs: { align: "center" },
    raw: '<div align="CENTER">',
  });
  for (const value of ["top", "justify", "", "left ", " center"]) {
    const pieces = tokens(`<div align="${value}"></div>`);
    assert.deepEqual(
      pieces[0],
      {
        kind: "open",
        name: "div",
        attrs: {},
        raw: `<div align="${value}">`,
      },
      value,
    );
  }
});

test("width and height keep 1 to 4 digits with an optional percent", () => {
  assert.deepEqual(tokens('<img width="100%" height="50">')[0], {
    kind: "open",
    name: "img",
    attrs: { width: "100%", height: "50" },
    raw: '<img width="100%" height="50">',
  });
  for (const value of ["10000%", "12.5%", "abc", "12px", "-5", " 5", "5 "]) {
    const pieces = tokens(`<img width="${value}">`);
    assert.deepEqual(
      pieces[0],
      {
        kind: "open",
        name: "img",
        attrs: {},
        raw: `<img width="${value}">`,
      },
      value,
    );
  }
  // On an element where they are not listed, they go.
  assert.deepEqual(tokens('<p width="10">')[0], {
    kind: "open",
    name: "p",
    attrs: {},
    raw: '<p width="10">',
  });
});

test("attribute names are case-insensitive and the first occurrence wins", () => {
  assert.deepEqual(tokens('<img SRC="a.png" src="b.png">')[0], {
    kind: "open",
    name: "img",
    attrs: { src: "a.png" },
    raw: '<img SRC="a.png" src="b.png">',
  });
  assert.deepEqual(tokens('<DIV ALIGN="left" align="right">')[0], {
    kind: "open",
    name: "div",
    attrs: { align: "left" },
    raw: '<DIV ALIGN="left" align="right">',
  });
  // A first occurrence that fails its rule drops the name for good.
  assert.deepEqual(tokens('<div align="bad" align="center">')[0], {
    kind: "open",
    name: "div",
    attrs: {},
    raw: '<div align="bad" align="center">',
  });
});

test("kept values are decoded and a bare open is the empty value", () => {
  assert.deepEqual(tokens('<a href="a&amp;b">')[0], {
    kind: "open",
    name: "a",
    attrs: { href: "a&b" },
    raw: '<a href="a&amp;b">',
  });
  assert.deepEqual(tokens('<img alt="&#65;">')[0], {
    kind: "open",
    name: "img",
    attrs: { alt: "A" },
    raw: '<img alt="&#65;">',
  });
  assert.deepEqual(tokens("<details open>x</details>"), [
    {
      kind: "open",
      name: "details",
      attrs: { open: "" },
      raw: "<details open>",
    },
    { kind: "text", value: "x" },
    { kind: "close", name: "details", raw: "</details>" },
  ]);
  // A value that is not empty is not the boolean open.
  assert.deepEqual(tokens('<details open="open">')[0], {
    kind: "open",
    name: "details",
    attrs: {},
    raw: '<details open="open">',
  });
});

test("a javascript: address is returned as it is, to be checked later", () => {
  assert.deepEqual(tokens('<a href="javascript:alert(1)">x</a>')[0], {
    kind: "open",
    name: "a",
    attrs: { href: "javascript:alert(1)" },
    raw: '<a href="javascript:alert(1)">',
  });
});

test("names such as __proto__ are never set", () => {
  const pieces = tokens('<img __proto__="x" src="a.png" constructor="y">');
  assert.deepEqual(pieces[0], {
    kind: "open",
    name: "img",
    attrs: { src: "a.png" },
    raw: '<img __proto__="x" src="a.png" constructor="y">',
  });
  const piece = pieces[0];
  if (piece?.kind === "open") {
    assert.equal(Object.hasOwn(piece.attrs, "__proto__"), false);
    assert.equal(Object.hasOwn(piece.attrs, "constructor"), false);
    assert.equal(Object.hasOwn(piece.attrs, "toString"), false);
  }
});

test("source is kept only for the two schemes with one address", () => {
  for (const scheme of ["dark", "light"]) {
    const raw = `<source media="(prefers-color-scheme: ${scheme})" srcset="a.png">`;
    assert.deepEqual(tokens(raw), [
      {
        kind: "open",
        name: "source",
        attrs: {
          media: `(prefers-color-scheme: ${scheme})`,
          srcset: "a.png",
        },
        raw,
      },
    ]);
  }
  // Anything else: the whole tag is dropped, with no piece at all.
  for (const raw of [
    '<source srcset="a.png">',
    '<source media="(prefers-color-scheme: dark)">',
    '<source media="(prefers-color-scheme: dark)" srcset="a.png 1x, b.png 2x">',
    '<source media="(prefers-color-scheme: dark)" srcset="a.png b.png">',
    '<source media="(prefers-color-scheme: dark)" srcset="">',
    '<source media="(max-width: 10px)" srcset="a.png">',
    '<source media="(prefers-color-scheme: dark), light" srcset="a.png">',
  ]) {
    assert.deepEqual(tokens(raw), [], raw);
  }
  // Other attributes on a kept source are dropped.
  assert.deepEqual(
    tokens(
      '<source media="(prefers-color-scheme: dark)" srcset="a.png" onload="x">',
    ),
    [
      {
        kind: "open",
        name: "source",
        attrs: {
          media: "(prefers-color-scheme: dark)",
          srcset: "a.png",
        },
        raw: '<source media="(prefers-color-scheme: dark)" srcset="a.png" onload="x">',
      },
    ],
  );
  // A picture keeps its source children.
  assert.deepEqual(
    tokens(
      '<picture><source media="(prefers-color-scheme: dark)" srcset="d.png"><img src="l.png"></picture>',
    ).map((piece) => (piece.kind === "open" ? piece.name : piece.kind)),
    ["picture", "source", "img", "close"],
  );
});

test("a well formed tag of a name that is not allowed is a literal", () => {
  assert.deepEqual(tokens("<marquee>x</marquee>"), [
    { kind: "literal", value: "<marquee>" },
    { kind: "text", value: "x" },
    { kind: "literal", value: "</marquee>" },
  ]);
  assert.deepEqual(tokens('<blink align="center">'), [
    { kind: "literal", value: '<blink align="center">' },
  ]);
});

test("a raw content element is one literal, never looked into", () => {
  for (const name of [
    "script",
    "style",
    "textarea",
    "title",
    "pre",
    "xmp",
    "noscript",
    "iframe",
    "template",
    "svg",
    "math",
    "form",
    "select",
    "plaintext",
    "object",
  ]) {
    const raw = `<${name}>a<b</${name}>`;
    assert.deepEqual(tokens(raw), [{ kind: "literal", value: raw }], name);
    // Whatever the case of the closing tag.
    assert.deepEqual(
      tokens(`<${name}>a</${name.toUpperCase()}>`),
      [{ kind: "literal", value: `<${name}>a</${name.toUpperCase()}>` }],
      name,
    );
  }
  // With no closing tag, it runs to the end of the file.
  assert.deepEqual(tokens("x<script>alert(1)"), [
    { kind: "text", value: "x" },
    { kind: "literal", value: "<script>alert(1)" },
  ]);
  // Nested look-alikes do not end it.
  assert.deepEqual(tokens("<svg><script>a</script></svg>"), [
    { kind: "literal", value: "<svg><script>a</script></svg>" },
  ]);
  // The literal holds the opening tag as it was written.
  assert.deepEqual(tokens('<script type="text/plain">x</script>'), [
    { kind: "literal", value: '<script type="text/plain">x</script>' },
  ]);
});

test("a nested open, a kept title on `a`, and an unquoted value with a slash", () => {
  // A second opening tag does not end a raw content element: everything up
  // to the first closing tag is one literal, as a browser reads it.
  assert.deepEqual(tokens("<script><script><b>x</b></script>"), [
    { kind: "literal", value: "<script><script><b>x</b></script>" },
  ]);
  // `title` is one of the two attributes `a` may hold.
  assert.deepEqual(tokens('<a href="ok" title="Tip">')[0], {
    kind: "open",
    name: "a",
    attrs: { href: "ok", title: "Tip" },
    raw: '<a href="ok" title="Tip">',
  });
  // An unquoted value runs to the `>`: the `/` of `/>` is part of it, as a
  // browser reads `<img src=logo.png/>`.
  assert.deepEqual(tokens("<img src=logo.png/>")[0], {
    kind: "open",
    name: "img",
    attrs: { src: "logo.png/" },
    raw: "<img src=logo.png/>",
  });
});

test("what is not a well formed tag is text and nothing is lost", () => {
  for (const raw of [
    "a < b",
    "<",
    "<!DOCTYPE html>",
    "<?php x ?>",
    "<9>",
    "<a",
    "<a ",
    "<a x",
    "<a x=",
    '<a x="unclosed',
    "<a < b>",
    "</",
    "</>",
    "</ div>",
    "<a href=>",
  ]) {
    const pieces = tokens(raw);
    // Every character is in some piece.
    assert.equal(
      pieces
        .map((piece) => ("value" in piece ? piece.value : piece.raw))
        .join(""),
      raw,
      raw,
    );
  }
  assert.deepEqual(tokens("a < b"), [{ kind: "text", value: "a < b" }]);
  assert.deepEqual(tokens("<!DOCTYPE html>"), [
    { kind: "text", value: "<!DOCTYPE html>" },
  ]);
  // An unterminated quoted value takes the rest of the file as text.
  assert.deepEqual(tokens('<div>x<a y="never'), [
    { kind: "open", name: "div", attrs: {}, raw: "<div>" },
    { kind: "text", value: 'x<a y="never' },
  ]);
  // An unquoted value or name stops at `<`; scanning resumes there.
  assert.deepEqual(tokens("<a x=<b>>"), [
    { kind: "text", value: "<a x=" },
    { kind: "open", name: "b", attrs: {}, raw: "<b>" },
    { kind: "text", value: ">" },
  ]);
});

test("adjacent text is merged into one piece", () => {
  assert.deepEqual(tokens("a<b>c</b>d"), [
    { kind: "text", value: "a" },
    { kind: "open", name: "b", attrs: {}, raw: "<b>" },
    { kind: "text", value: "c" },
    { kind: "close", name: "b", raw: "</b>" },
    { kind: "text", value: "d" },
  ]);
  // Text around a dropped source tag merges too.
  assert.deepEqual(tokens('a<source srcset="x">b'), [
    { kind: "text", value: "ab" },
  ]);
  // Malformed fragments merge with the text around them.
  assert.deepEqual(tokens("a < b <c>"), [
    { kind: "text", value: "a < b " },
    { kind: "literal", value: "<c>" },
  ]);
});

test("the pieces of a made-up README hold every character", () => {
  const html = [
    '<div align="center">',
    "",
    "# Made-up title",
    "",
    "</div>",
    "",
    "a <sub>b</sub> c",
    "",
    "<script>alert(1)</script>",
    "<!-- a comment -->",
    "<p>text &amp; more</p>",
  ].join("\n");
  const pieces = tokens(html);
  assert.equal(
    pieces
      .map((piece) => ("value" in piece ? piece.value : piece.raw))
      .join(""),
    // The comment is the only thing that does not stay.
    html.replace("<!-- a comment -->", ""),
  );
});

test("hostile input of 512 KiB is scanned in linear time", () => {
  const size = 512 * 1024;
  const repeat = (fragment: string) =>
    fragment.repeat(Math.ceil(size / fragment.length)).slice(0, size);
  const cases: [string, string][] = [
    ["<a ", repeat("<a ")],
    ['<a "', repeat('<a "')],
    ["<", repeat("<")],
    ["<script>", repeat("<script>")],
    ['<a x="', repeat('<a x="')],
    ["</script", repeat("</script")],
    ["<script>a", repeat("<script>a")],
    ['<img src="', repeat('<img src="')],
  ];
  for (const [name, input] of cases) {
    assert.equal(input.length, size, name);
    const start = performance.now();
    const pieces = tokens(input);
    const seconds = (performance.now() - start) / 1000;
    assert.ok(pieces.length > 0, name);
    assert.ok(seconds < 1, `${name} took ${seconds}s`);
  }
});
