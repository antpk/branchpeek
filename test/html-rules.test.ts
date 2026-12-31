import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createHold,
  createSteady,
  firstCandidate,
  isDropped,
  isDroppedAttribute,
  MAX_HEIGHT,
  MIN_HEIGHT,
  readDraw,
  readFollow,
  readFromFrame,
  readHave,
  shareOf,
} from "../page/src/html-rules.ts";
import { htmlDocument } from "../scripts/frame.ts";

test("only a whole draw message is read", () => {
  const draw = {
    type: "draw",
    html: "<p>x</p>",
    mode: "fit",
    dark: false,
    scroll: { top: 1, left: 0 },
  };
  assert.deepEqual(readDraw({ ...draw, more: 1 }), draw);
  for (const change of [
    { type: "have" },
    { html: 1 },
    { mode: "wide" },
    { dark: "no" },
    { scroll: { top: Number.NaN, left: 0 } },
  ]) {
    assert.equal(readDraw({ ...draw, ...change }), null);
  }
  assert.equal(readDraw(null), null);
});

test("an answer holds pictures only as data URLs", () => {
  const have = {
    type: "have",
    sheets: [{ id: 0, css: null }],
    pictures: [{ id: 0, url: "data:image/png;base64," }],
    styles: [{ id: 0, text: "" }],
  };
  assert.deepEqual(readHave(have), have);
  for (const change of [
    { pictures: [{ id: 0, url: "picture.png" }] },
    { sheets: [{ id: -1, css: "" }] },
    { styles: [{ id: 0, text: null }] },
    { styles: undefined },
  ]) {
    assert.equal(readHave({ ...have, ...change }), null);
  }
});

test("a frame's messages are checked, and its height is bounded", () => {
  const want = {
    type: "want",
    sheets: [{ id: 0, href: "a.css" }],
    pictures: [],
    styles: [],
  };
  assert.deepEqual(readFromFrame(want), want);
  assert.equal(readFromFrame({ ...want, sheets: [{ id: 0 }] }), null);
  const height = (value: number) =>
    readFromFrame({ type: "ok", height: value });
  assert.deepEqual(height(0), { type: "ok", height: MIN_HEIGHT });
  assert.deepEqual(height(1e9), { type: "ok", height: MAX_HEIGHT });
  assert.equal(height(Number.POSITIVE_INFINITY), null);
  for (const message of [
    { type: "failed" },
    { type: "link", href: "a.html" },
    { type: "scroll", top: 2, left: -3, lead: null },
    { type: "scroll", top: 2, left: -3, lead: 0.5 },
    { type: "key", key: "j" },
    { type: "key", key: "Escape" },
  ]) {
    assert.deepEqual(readFromFrame(message), message);
  }
  for (const message of [
    { type: "key", key: "Enter" },
    { type: "link" },
    { type: "scroll", top: 2 },
    { type: "scroll", top: 2, left: 0, lead: 1.5 },
    { type: "scroll", top: 2, left: 0, lead: -0.1 },
    { type: "scroll", top: 2, left: 0, lead: "x" },
    { type: "draw" },
    "ok",
  ]) {
    assert.equal(readFromFrame(message), null);
  }
});

test("a follow is a share of the scroll range, and nothing else is", () => {
  assert.deepEqual(readFollow({ type: "follow", share: 0.5 }), {
    type: "follow",
    share: 0.5,
  });
  assert.deepEqual(readFollow({ type: "follow", share: 0 }), {
    type: "follow",
    share: 0,
  });
  for (const change of [
    { share: -0.1 },
    { share: 1.1 },
    { share: Number.NaN },
    { share: "x" },
    { share: undefined },
    { type: "scroll" },
  ]) {
    assert.equal(readFollow({ type: "follow", share: 0.5, ...change }), null);
  }
  assert.equal(readFollow(null), null);
  assert.equal(shareOf(50, 100), 0.5);
  assert.equal(shareOf(200, 100), 1);
  assert.equal(shareOf(-5, 100), 0);
  assert.equal(shareOf(10, 0), null);
  assert.equal(shareOf(10, -1), null);
});

test("a hold marks the frame's own reports", () => {
  const hold = createHold();
  assert.ok(hold.leads(10, 100), "nothing held");
  hold.hold(10);
  assert.ok(!hold.leads(10, 100), "the held place");
  assert.ok(!hold.leads(11, 100), "within a pixel");
  assert.ok(!hold.leads(9, 100), "within a pixel");
  assert.ok(hold.leads(11.5, 100), "more than a pixel away");
  assert.ok(hold.leads(0, 100), "the held place is forgotten");
  hold.hold(90);
  assert.ok(!hold.leads(40, 40), "clamped to a new, nearer end");
  assert.ok(!hold.leads(40, 80), "that place is now the held one");
  assert.ok(hold.leads(20, 80), "the reader, back from there");
  hold.hold(50);
  assert.ok(hold.leads(70, 200), "the reader, while the page grew");
});

test("what could run, load or lead away is left out", () => {
  for (const name of ["script", "SCRIPT", "iframe", "base", "template"]) {
    assert.ok(isDropped(name, null), name);
  }
  assert.ok(isDropped("animate", "href"));
  assert.ok(isDropped("set", " XLink:Href "));
  assert.ok(!isDropped("animate", "opacity"));
  assert.ok(!isDropped("style", null));

  for (const name of ["onclick", "ONLOAD", "target", "formaction", "srcdoc"]) {
    assert.ok(isDroppedAttribute("div", name), name);
  }
  assert.ok(isDroppedAttribute("A", "href"));
  assert.ok(isDroppedAttribute("area", "HREF"));
  assert.ok(isDroppedAttribute("a", "xlink:href"));
  assert.ok(isDroppedAttribute("mi", "href", true));
  assert.ok(!isDroppedAttribute("image", "href"));
  assert.ok(!isDroppedAttribute("a", "name"));
});

test("the first candidate of a srcset is taken", () => {
  assert.equal(firstCandidate(" a.png 1x, b.png 2x"), "a.png");
  assert.equal(firstCandidate("a.png, b.png 2x"), "a.png");
  assert.equal(firstCandidate(" , "), "");
  // A long run of commas inside an address is one pass.
  const long = `a${",".repeat(500_000)}b`;
  const started = performance.now();
  assert.equal(firstCandidate(long), long);
  assert.ok(performance.now() - started < 1000);
});

test("a frame that keeps resizing itself is stopped, for a while", () => {
  const steady = createSteady();
  const said = Array.from({ length: 20 }, (_, i) => steady(i * 10, 500));
  assert.equal(said.filter(Boolean).length, 8);
  assert.equal(steady(1999, 500), false);
  assert.equal(steady(2000, 500), true, "later");
  for (let i = 0; i < 20; i++) steady(2000 + i, 500);
  assert.equal(steady(2030, 600), true, "a new width");
});

test("the frame's policy allows its own script and no origin", () => {
  const { policy } = htmlDocument("");
  assert.match(
    policy,
    /^default-src 'none'; script-src 'sha256-[^']+'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts$/,
  );
});
