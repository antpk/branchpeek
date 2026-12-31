import assert from "node:assert/strict";
import { test } from "node:test";
import { readTheme } from "../page/src/html-rules.ts";
import {
  ansiStyle,
  canvasSize,
  MAX_CANVAS_SIDE,
  pictureSize,
} from "../page/src/notebook-rules.ts";

const bytes = (...parts: (string | number[])[]) =>
  Uint8Array.from(
    parts.flatMap((part) =>
      typeof part === "string" ? [...Buffer.from(part, "latin1")] : part,
    ),
  );
const size = { width: 300, height: 2 };

test("the pixels a picture says it has", () => {
  const png = bytes(
    "\x89PNG\r\n\x1a\n",
    [0, 0, 0, 13],
    "IHDR",
    [0, 0, 1, 44, 0, 0, 0, 2],
  );
  assert.deepEqual(pictureSize(png, "image/png"), size);
  const gif = bytes("GIF89a", [44, 1, 2, 0, 0, 0, 0, 0x3b]);
  assert.deepEqual(pictureSize(gif, "image/gif"), size);
  const jpeg = bytes(
    [0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0],
    [0xff, 0xc0, 0, 11, 8, 0, 2, 1, 44],
  );
  assert.deepEqual(pictureSize(jpeg, "image/jpeg"), size);
  const webp = bytes(
    "RIFF",
    [0, 0, 0, 0],
    "WEBPVP8X",
    [10, 0, 0, 0, 0, 0, 0, 0, 43, 1, 0, 1, 0, 0],
  );
  assert.deepEqual(pictureSize(webp, "image/webp"), size);
  for (const type of ["image/png", "image/gif", "image/webp"] as const) {
    assert.equal(pictureSize(bytes("not one"), type), null);
  }
  assert.equal(pictureSize(png.slice(0, 12), "image/png"), null);
  assert.equal(pictureSize(bytes([0xff, 0xd8, 0xff]), "image/jpeg"), null);
});

/** A GIF of a 1 x 1 screen with these blocks. */
const gif = (...blocks: number[][]) =>
  bytes("GIF89a", [1, 0, 1, 0, 0x80, 0, 0], [0, 0, 0, 9, 9, 9], ...blocks);
/** A frame, with its own table of two colours and one block of data. */
const frame = (left: number, top: number, width: number, height: number) => [
  0x2c,
  ...[left, top, width, height].flatMap((n) => [n & 255, n >> 8]),
  0x80,
  ...[0, 0, 0, 9, 9, 9],
  2,
  ...[2, 0x4c, 0x01, 0],
];

test("a GIF is as large as its furthest frame", () => {
  const of = (...blocks: number[][]) =>
    pictureSize(gif(...blocks), "image/gif");
  const extension = [0x21, 0xf9, 4, 0, 0, 0, 0, 0];
  assert.deepEqual(of(extension, frame(0, 0, 12_000, 12_000), [0x3b]), {
    width: 12_000,
    height: 12_000,
  });
  assert.deepEqual(of(frame(0, 0, 1, 1), frame(100, 7, 200, 3), [0x3b]), {
    width: 300,
    height: 10,
  });
  // Blocks that are not ones, or that the file ends inside.
  assert.equal(of([0x99]), null);
  assert.equal(of(frame(0, 0, 1, 1).slice(0, 5)), null);
  assert.equal(of(frame(0, 0, 1, 1).slice(0, -1)), null);
});

test("the markers of a JPEG that have no length", () => {
  const start = [0xff, 0xc0, 0, 11, 8, 0, 2, 1, 44];
  const of = (...between: number[]) =>
    pictureSize(bytes([0xff, 0xd8], between, start), "image/jpeg");
  assert.deepEqual(of(0xff, 0x01, 0xff, 0xd0, 0xff, 0xd7, 0xff, 0xff), size);
  // The end, the data, and a length that does not count itself.
  assert.equal(of(0xff, 0xd9), null);
  assert.equal(of(0xff, 0xda, 0, 2), null);
  assert.equal(of(0xff, 0xe0, 0, 0), null);
  // Where a decoder goes on from here is not where a length would lead.
  assert.equal(of(0xff, 0x00, 0, 6, 0, 0, 0, 0), null);
  assert.equal(of(0xff, 0xff, 0x00, 0, 2), null);
  assert.equal(of(0xff, 0xd8), null);
  assert.equal(of(0x12, 0x34), null);
  // Two frames.
  const frame = [0xff, 0xc0, 0, 8, 8, 0, 2, 1, 44, 0];
  assert.equal(
    pictureSize(bytes([0xff, 0xd8], frame, frame), "image/jpeg"),
    null,
  );
});

test("a PNG begins with its header", () => {
  const other = bytes(
    "\x89PNG\r\n\x1a\n",
    [0, 0, 0, 13],
    "CgBI",
    [0, 0, 1, 44, 0, 0, 0, 2],
  );
  assert.equal(pictureSize(other, "image/png"), null);
});

test("a canvas is capped and keeps the shape", () => {
  assert.deepEqual(canvasSize(size), size);
  assert.deepEqual(canvasSize({ width: MAX_CANVAS_SIDE * 4, height: 400 }), {
    width: MAX_CANVAS_SIDE,
    height: 100,
  });
});

test("how a span of terminal text is coloured", () => {
  const span = { text: "a", fg: null, bg: null, bold: false };
  assert.deepEqual(ansiStyle({ ...span, fg: "ansi-red", bold: true }), {
    classes: ["ansi-bold", "ansi-red"],
    color: null,
    background: null,
  });
  assert.deepEqual(ansiStyle({ ...span, bg: "ansi-bright-red" }).classes, [
    "ansi-bg-bright-red",
  ]);
  assert.equal(
    ansiStyle({ ...span, fg: "rgb(0,0,95)" }).color,
    "color-mix(in srgb, rgb(0,0,95) 70%, CanvasText)",
  );
  assert.equal(ansiStyle({ ...span, bg: "rgb(255,255,0)" }).color, "black");
  assert.equal(ansiStyle({ ...span, bg: "rgb(0,0,95)" }).color, "white");
});

test("a new colour scheme for a frame", () => {
  assert.deepEqual(readTheme({ type: "theme", dark: true }), {
    type: "theme",
    dark: true,
  });
  assert.equal(readTheme({ type: "theme", dark: "yes" }), null);
  assert.equal(readTheme({ type: "have" }), null);
});
