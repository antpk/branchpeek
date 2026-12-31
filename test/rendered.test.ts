import assert from "node:assert/strict";
import { test } from "node:test";
import type { Entry } from "../page/src/model.ts";
import { createQueue } from "../page/src/queue.ts";
import {
  bytesRoute,
  parsePlace,
  pictureFacts,
  pictureSide,
  renderKind,
  sameText,
  sidePath,
  sidesOf,
  svgHasSize,
} from "../page/src/rendered.ts";
import { sideHeadings, sideLabels } from "../page/src/sides.ts";

const entry = (state: Entry["state"], more: Partial<Entry> = {}): Entry => ({
  path: "a.png",
  oldPath: null,
  state,
  untracked: false,
  conflicted: false,
  symlink: false,
  submodule: false,
  ...more,
});

test("pictures and tables have a rendered view", () => {
  for (const name of [
    "a.png",
    "b.JPG",
    "c.jpeg",
    "d.gif",
    "e.webp",
    "f.avif",
    "g.ico",
    "h/i.svg",
  ]) {
    assert.equal(renderKind(name), "picture", name);
  }
  for (const name of ["a.csv", "d/b.TSV"]) {
    assert.equal(renderKind(name), "table", name);
  }
  for (const name of ["a.mmd", "d/b.Mermaid"]) {
    assert.equal(renderKind(name), "diagram", name);
  }
  for (const name of ["a.html", "d/b.HTM"]) {
    assert.equal(renderKind(name), "html", name);
  }
  for (const name of ["a.ipynb", "d/b.IPYNB"]) {
    assert.equal(renderKind(name), "notebook", name);
  }
  for (const name of ["a.mdx", "b.csvx", "png", "a.png/b", "a.svgz"]) {
    assert.equal(renderKind(name), null, name);
  }
});

test("a change shows the sides it has", () => {
  assert.deepEqual(sidesOf(entry("new")), ["new"]);
  assert.deepEqual(sidesOf(entry("deleted")), ["old"]);
  assert.deepEqual(sidesOf(entry("unchanged")), ["new"]);
  for (const state of ["modified", "moved"] as const) {
    assert.deepEqual(sidesOf(entry(state)), ["old", "new"]);
  }
  assert.deepEqual(sidesOf(entry("unchanged", { conflicted: true })), [
    "old",
    "new",
  ]);
  const moved = entry("moved", { oldPath: "b.png" });
  assert.equal(sidePath(moved, "old"), "b.png");
  assert.equal(sidePath(moved, "new"), "a.png");
  assert.equal(bytesRoute(3, 0, "old"), "bytes/3/0/old");
  const labels = sideLabels("branch", { mode: "uncommitted" });
  const two = sideHeadings(labels, ["old", "new"]);
  assert.equal(two.columns, true);
  assert.deepEqual(
    two.items.map((item) => item.rest),
    ["Last commit", "Working files"],
  );
  assert.equal(sideHeadings(labels, ["new"]).columns, false);
});

test("a side that is no picture gets a sentence, and nothing is asked", () => {
  const says = (version: Parameters<typeof pictureSide>[1], path = "a.png") => {
    const made = pictureSide(path, version);
    return "sentence" in made ? made.sentence : "";
  };
  assert.match(says({ type: "missing" }), /Not there/);
  assert.match(says({ type: "symlink", target: "b" }), /link to b/);
  assert.match(says({ type: "submodule", commit: null }), /submodule/);
  assert.match(
    says({ type: "too_large", size: 3 << 20, limit: 2 << 20 }),
    /3\.0 MiB.*2\.0 MiB/,
  );
  assert.equal(says({ type: "text", text: "" }, "a.svg"), "Empty file.");
  assert.match(says({ type: "binary", size: 9 }, "a.txt"), /by its name/);
  assert.deepEqual(pictureSide("a.png", { type: "binary", size: 9 }), {
    size: 9,
    svg: null,
  });
  assert.deepEqual(pictureSide("a.svg", { type: "text", text: "é" }), {
    size: 2,
    svg: "é",
  });
});

test("an SVG's own size is told from one that takes the room", () => {
  for (const text of [
    '<svg width="10" height="20"/>',
    "<?xml version='1.0'?><!-- <svg> --><svg height='2cm' width=' 1.5px '></svg>",
  ]) {
    assert.equal(svgHasSize(text), true, text);
  }
  for (const text of [
    '<svg viewBox="0 0 1 1"/>',
    '<svg width="100%" height="100%"/>',
    '<svg width="10"/>',
    '<svg width="0" height="0"/>',
    '<svg stroke-width="1" line-height="1"><rect width="1" height="1"/></svg>',
    "",
  ]) {
    assert.equal(svgHasSize(text), false, text);
  }
  assert.equal(
    pictureFacts({ width: 2, height: 3 }, 2048),
    "2 × 3 pixels · 2.0 KiB",
  );
  assert.equal(pictureFacts(null, 5), "No fixed size · 5 bytes");
});

test("only the first element of an SVG is read, in one pass", () => {
  const svg = '<svg width="1" height="1"/>';
  for (const before of [
    '<?xml version="1.0"?>',
    "<!-- <svg> -->",
    "<![CDATA[ <svg> ]]>",
    '<!DOCTYPE svg [ <!ENTITY a "]>"> <!-- ]> --> ]>',
  ]) {
    assert.equal(svgHasSize(before + svg), true, before);
  }
  assert.equal(svgHasSize(`<html>${svg}</html>`), false);
  // Each of these took a search for the tag minutes.
  const started = performance.now();
  for (const hostile of [
    `<?x ${"<svg ".repeat(400_000)}'?>${svg}`,
    `<!--${"<!--".repeat(400_000)}-->${svg}`,
    `<svg a="${" width='".repeat(100_000)}" width="1" height="1">`,
  ]) {
    assert.equal(svgHasSize(hostile), true);
  }
  assert.equal(svgHasSize("<svg ".repeat(400_000)), false);
  assert.ok(performance.now() - started < 2000);
});

test("a stored place that is missing or garbage is none", () => {
  for (const text of [null, "", "{", "null", "7", "{}", '{"path":1}']) {
    assert.equal(parsePlace(text), null, String(text));
  }
  assert.deepEqual(parsePlace('{"path":"a","scroll":-1,"side":"x"}'), {
    path: "a",
    deleted: false,
    scroll: 0,
    side: "new",
  });
  const place = { path: "a", deleted: true, scroll: 9, side: "old" };
  assert.deepEqual(parsePlace(JSON.stringify(place)), place);
});

test("only unchanged text is sure to draw the same", () => {
  const of = (text: string) => ({
    old: { type: "missing" as const },
    new: { type: "text" as const, text },
  });
  assert.equal(sameText(of("a"), of("a")), true);
  assert.equal(sameText(of("a"), of("b")), false);
  const bytes = { type: "binary" as const, size: 1 };
  assert.equal(
    sameText({ old: bytes, new: bytes }, { old: bytes, new: bytes }),
    false,
  );
  // Nothing but its size is known of this one either.
  const other = { type: "not_utf8" as const, size: 1 };
  assert.equal(
    sameText({ old: other, new: other }, { old: other, new: other }),
    false,
  );
});

test("the queue runs two at once, and drops what is aborted", async () => {
  const run = createQueue(2);
  const started: number[] = [];
  const release: (() => void)[] = [];
  const task = (n: number) => () => {
    started.push(n);
    return new Promise<number>((resolve) => {
      release[n] = () => resolve(n);
    });
  };
  const stays = new AbortController().signal;
  const stopped = new AbortController();
  const first = run(task(0), stays);
  const second = run(task(1), stays);
  const dropped = run(task(2), stopped.signal);
  const last = run(task(3), stays);
  assert.deepEqual(started, [0, 1]);
  stopped.abort();
  await assert.rejects(dropped);
  release[0]?.();
  assert.equal(await first, 0);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(started, [0, 1, 3]);
  release[1]?.();
  release[3]?.();
  assert.deepEqual(await Promise.all([second, last]), [1, 3]);
});
