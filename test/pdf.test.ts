import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canvasScale,
  codeVersions,
  losesText,
  MAX_PIXELS,
  pageCount,
  pdfSentence,
  readFromPdf,
  readToFrame,
  toDraw,
  toRelease,
} from "../page/src/pdf-rules.ts";
import { renderKind } from "../page/src/rendered.ts";
import { pdfDocument } from "../scripts/pdf.ts";

test("a file named .pdf is rendered as one", () => {
  assert.equal(renderKind("docs/a.PDF"), "pdf");
  assert.equal(renderKind("a.pdf.txt"), null);
});

test("a side with bytes is asked for, whatever the file route made of it", () => {
  for (const version of [
    { type: "text", text: "%PDF-1.4" },
    { type: "binary", size: 9 },
    { type: "not_utf8", size: 9 },
    { type: "too_large", size: 9_000_000, limit: 2_097_152 },
  ] as const) {
    assert.equal(pdfSentence(version), null);
  }
  assert.equal(pdfSentence({ type: "missing" }), "Not there on this side.");
  assert.equal(pdfSentence({ type: "text", text: "" }), "Empty file.");
});

test("the Code view takes a PDF for a binary file", () => {
  assert.deepEqual(
    codeVersions({
      old: { type: "text", text: "é" },
      new: { type: "too_large", size: 3_000_000, limit: 2_097_152 },
    }),
    {
      old: { type: "binary", size: 2 },
      new: { type: "binary", size: 3_000_000 },
    },
  );
  const link = { type: "symlink", target: "a" } as const;
  assert.deepEqual(codeVersions({ old: link, new: link }).old, link);
});

test("only what may be said is read from either side", () => {
  assert.deepEqual(readFromPdf({ type: "key", key: "n" }), {
    type: "key",
    key: "n",
  });
  assert.equal(readFromPdf({ type: "key", key: "ArrowDown" }), null);
  assert.equal(readFromPdf({ type: "scroll", top: Number.NaN, left: 0 }), null);
  assert.equal(readFromPdf({ type: "link", href: "x" }), null);
  assert.equal(readToFrame({ type: "open", bytes: [1] }), null);
});

test("a huge page gets a small canvas", () => {
  const scale = canvasScale({ width: 14_400, height: 14_400 }, 1400);
  assert.ok(14_400 * scale * 14_400 * scale <= MAX_PIXELS + 1);
  assert.equal(canvasScale({ width: 600, height: 800 }, 900), 1.5);
});

test("pages near the view are drawn, and far ones let go", () => {
  assert.deepEqual(toDraw([9, 4, 5, 6], 5), [5, 4, 6, 9]);
  assert.equal(toDraw(new Array(100).keys(), 0).length, 24);
  const drawn = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  assert.deepEqual(toRelease(drawn, [8, 9], 9), [0, 1]);
  assert.deepEqual(toRelease([1, 2], [], 0), []);
});

test("the page count, and fonts that are not there", () => {
  assert.equal(pageCount(1), "1 page");
  assert.match(pageCount(3000), /^3000 pages\. Only the first 2000/);
  assert.ok(losesText("cMapUrl"));
  assert.ok(!losesText("standardFontDataUrl"));
});

test("the frame's policy allows its script and WebAssembly, and no fetch", () => {
  const { policy } = pdfDocument("1");
  assert.match(
    policy,
    /^default-src 'none'; script-src 'sha256-[\w+/=]+' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; base-uri 'none'/,
  );
  assert.ok(!policy.includes("'unsafe-eval'"));
  assert.ok(policy.endsWith("sandbox allow-scripts"));
});
