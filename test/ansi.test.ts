import assert from "node:assert/strict";
import { test } from "node:test";
import { ansiSpans, MAX_SPANS } from "../page/src/ansi.ts";

const E = "\u001b";
const sgr = (codes: string) => `${E}[${codes}m`;
const plain = (text: string) => ({ text, fg: null, bg: null, bold: false });
const flat = (text: string) =>
  ansiSpans(text)
    .map((span) => span.text)
    .join("");

test("the 16 colours, bold and their ends", () => {
  assert.deepEqual(
    ansiSpans(`a${sgr("1;31;102")}b${sgr("22;39")}c${sgr("49")}d`),
    [
      plain("a"),
      { text: "b", fg: "ansi-red", bg: "ansi-bright-green", bold: true },
      { text: "c", fg: null, bg: "ansi-bright-green", bold: false },
      plain("d"),
    ],
  );
  assert.equal(ansiSpans(`${sgr("97")}x`)[0]?.fg, "ansi-bright-white");
  assert.equal(ansiSpans(`${sgr("40")}x`)[0]?.bg, "ansi-black");
  assert.deepEqual(ansiSpans(`${sgr("31")}${sgr("")}x`), [plain("x")]);
});

test("256 colours and true colour", () => {
  const fg = (codes: string) => ansiSpans(`${sgr(codes)}x`)[0]?.fg;
  assert.equal(fg("38;5;9"), "ansi-bright-red");
  assert.equal(fg("38;5;16"), "rgb(0,0,0)");
  assert.equal(fg("38;5;208"), "rgb(255,135,0)");
  assert.equal(fg("38;5;255"), "rgb(238,238,238)");
  assert.equal(fg("38;2;1;2;3"), "rgb(1,2,3)");
  assert.equal(ansiSpans(`${sgr("48;2;4;5;6")}x`)[0]?.bg, "rgb(4,5,6)");
  for (const bad of ["38", "38;5", "38;5;999", "38;2;1;2"]) {
    assert.equal(fg(bad), null, bad);
  }
});

test("other escape sequences are taken out", () => {
  const text = `a${E}[2K${E}[?25lb${E}]0;title\u0007c${E}]8;;x${E}\\d${E}(Be${E}=f${E}`;
  assert.deepEqual(ansiSpans(text), [plain("abcdef")]);
});

test("a carriage return starts the line again", () => {
  assert.equal(flat("10%\r50%\r100%\nnext"), "100%\nnext");
  assert.equal(flat("a\r\nb\r\r\n"), "a\nb\n");
  assert.equal(flat("half\r"), "half");
  assert.equal(flat(`ab\r${E}[K`), "ab");
  assert.deepEqual(ansiSpans(`${sgr("32")}1\r2`), [
    { text: "2", fg: "ansi-green", bg: null, bold: false },
  ]);
});

test("past the cap, the rest is one plain span", () => {
  const made = ansiSpans(`${sgr("31")}a${sgr("32")}b`.repeat(MAX_SPANS));
  assert.equal(made.length, MAX_SPANS + 1);
  assert.deepEqual(made.at(-1), plain("ab".repeat(MAX_SPANS / 2)));
});

test("2 MB of any shape is read quickly", () => {
  const size = 2 * 1024 * 1024;
  const start = performance.now();
  for (const piece of [E, `${E} `, `${E}[`, `${E}]`, "\r", "a\r", sgr("1")]) {
    ansiSpans(piece.repeat(size / piece.length));
  }
  ansiSpans(`${E}${" ".repeat(size)}`);
  ansiSpans(`${E}[${"1;".repeat(size / 2)}m`);
  assert.ok(performance.now() - start < 5000);
});
