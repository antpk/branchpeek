import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canvasScale,
  codeVersions,
  losesText,
  MAX_PAGES,
  MAX_PIXELS,
  pageCount,
  pdfSentence,
  readFromPdf,
  readToFrame,
  spotOf,
  toDraw,
  topOf,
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

test("a follow is a place within the pages, and nothing else is", () => {
  assert.deepEqual(readToFrame({ type: "follow", page: 3, at: 0.5 }), {
    type: "follow",
    page: 3,
    at: 0.5,
  });
  for (const change of [
    { page: -1 },
    { page: MAX_PAGES },
    { page: 1.5 },
    { page: "2" },
    { at: -0.1 },
    { at: 1.1 },
    { at: Number.NaN },
    { at: "0" },
  ]) {
    assert.equal(
      readToFrame({ type: "follow", page: 2, at: 0.5, ...change }),
      null,
    );
  }
  assert.equal(readToFrame({ type: "follow" }), null);
});

test("a scroll report carries its lead, absent or null as null", () => {
  const report = { type: "scroll", top: 10, left: 0 };
  assert.deepEqual(readFromPdf(report), { ...report, lead: null });
  assert.deepEqual(readFromPdf({ ...report, lead: null }), {
    ...report,
    lead: null,
  });
  const lead = { page: 2, at: 0.25 };
  assert.deepEqual(readFromPdf({ ...report, lead }), { ...report, lead });
  for (const bad of [
    { page: 2 },
    { page: -1, at: 0 },
    { page: 2.5, at: 0 },
    { page: 2, at: 2 },
    5,
    "x",
  ]) {
    assert.equal(readFromPdf({ ...report, lead: bad }), null);
  }
});

test("a place in the pages is found by halving, and back to pixels", () => {
  const boxes = Array.from({ length: 1000 }, (_, i) => ({
    top: i * 100,
    height: 100,
  }));
  let asked = 0;
  const box = (index: number) => {
    asked += 1;
    return boxes[index];
  };
  assert.deepEqual(spotOf(250, 1000, box), { page: 2, at: 0.5 });
  asked = 0;
  assert.deepEqual(spotOf(50_000, 1000, box), { page: 500, at: 0 });
  assert.ok(asked <= 11, `asked for ${asked} of the boxes`);
  assert.deepEqual(spotOf(0, 1000, box), { page: 0, at: 0 });
  assert.deepEqual(spotOf(-5, 1000, box), { page: 0, at: 0 });
  assert.deepEqual(spotOf(250, 0, box), { page: 0, at: 0 });
  const spaced = [
    { top: 100, height: 100 },
    { top: 200, height: 100 },
    { top: 300, height: 100 },
  ];
  assert.deepEqual(
    spotOf(50, 3, () => spaced[0]),
    { page: 0, at: 0 },
  );
  assert.deepEqual(
    spotOf(150, 3, (i) => spaced[i]),
    { page: 0, at: 0.5 },
  );
  assert.deepEqual(
    spotOf(250, 3, () => ({ top: 0, height: 0 })),
    {
      page: 2,
      at: 0,
    },
  );
  const gap = [
    { top: 0, height: 50 },
    { top: 200, height: 50 },
  ];
  assert.deepEqual(
    spotOf(120, 2, (i) => gap[i]),
    { page: 0, at: 1 },
  );
  assert.equal(topOf({ page: 0, at: 0 }, 1000, box), 0);
  assert.equal(topOf({ page: 2, at: 0.5 }, 1000, box), 250);
  assert.equal(topOf({ page: 12, at: 0 }, 12, box), Number.MAX_SAFE_INTEGER);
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
