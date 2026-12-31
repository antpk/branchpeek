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
  const gif = bytes("GIF89a", [44, 1, 2, 0]);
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
