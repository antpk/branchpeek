import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseDiffFromFile } from "@pierre/diffs";
import {
  changeBlocks,
  diffStyle,
  LEAD,
  nextView,
  pickChange,
  SPLIT_WIDTH,
  stepPath,
} from "../page/src/changes.ts";

function blocks(before: string[], after: string[]) {
  const file = (name: string, lines: string[]) => ({
    name,
    contents: lines.map((line) => `${line}\n`).join(""),
  });
  return changeBlocks(
    parseDiffFromFile(file("old", before), file("new", after)).hunks,
  );
}

test("each run of changed lines is one change, on the side that has it", () => {
  const before = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
  const after = [...before];
  after[1] = "changed";
  after.splice(20, 2);
  after.push("added");
  assert.deepEqual(blocks(before, after), [
    { line: 2, side: "additions" },
    { line: 21, side: "deletions" },
    { line: 39, side: "additions" },
  ]);
  assert.deepEqual(blocks(before, before), []);
});

test("the next change is counted from the last one gone to", () => {
  const tops = [100, 130, 900];
  const last = { index: 0, scroll: 40 };
  assert.equal(pickChange(3, tops, 40, last, 1), 1);
  assert.equal(pickChange(3, tops, 40, last, -1), null);
  // Not yet measured: the last one is trusted.
  assert.equal(pickChange(3, tops, 0, { index: 2, scroll: null }, 1), null);
  assert.equal(pickChange(3, tops, 0, { index: 2, scroll: null }, -1), 1);
});

test("after scrolling by hand, the next change is counted from the screen", () => {
  const tops = [100, 500, 900];
  const last = { index: 0, scroll: 40 };
  assert.equal(pickChange(3, tops, 500 - LEAD, last, 1), 2);
  assert.equal(pickChange(3, tops, 500 - LEAD, last, -1), 0);
  assert.equal(pickChange(3, tops, 2000, last, 1), null);
  assert.equal(pickChange(3, tops, 0, null, -1), null);
  assert.equal(pickChange(0, [], 0, null, 1), null);
});

test("the next changed file is the next in tree order, and the ends stop", () => {
  // Folders come before files, as in the tree.
  const changed = ["src/a.ts", "src/b.ts", "README.md"];
  assert.equal(stepPath(changed, "src/a.ts", 1), "src/b.ts");
  assert.equal(stepPath(changed, "README.md", 1), null);
  assert.equal(stepPath(changed, "src/a.ts", -1), null);
  // From a file that did not change.
  assert.equal(stepPath(changed, "src/c.ts", 1), "README.md");
  assert.equal(stepPath(changed, "src/c.ts", -1), "src/b.ts");
  assert.equal(stepPath(changed, null, 1), "src/a.ts");
  assert.equal(stepPath([], "src/a.ts", 1), null);
});

test("auto shows one column in a narrow pane only", () => {
  assert.equal(diffStyle("auto", SPLIT_WIDTH - 1), "unified");
  assert.equal(diffStyle("auto", SPLIT_WIDTH), "split");
  assert.equal(diffStyle("split", 300), "split");
  assert.equal(diffStyle("unified", 2000), "unified");
  assert.deepEqual(
    [nextView("auto"), nextView("split"), nextView("unified")],
    ["split", "unified", "auto"],
  );
});

test("the page's copy of the theme colours is the theme's", async () => {
  const css = readFileSync(
    new URL("../page/src/style.css", import.meta.url),
    "utf8",
  );
  for (const mode of ["light", "dark"]) {
    const { default: theme } = await import(`@pierre/theme/pierre-${mode}`);
    for (const [name, key] of [
      [`--diffs-${mode}-bg`, "editor.background"],
      [`--diffs-${mode}`, "editor.foreground"],
      [
        `--diffs-${mode}-addition-color`,
        "gitDecoration.addedResourceForeground",
      ],
      [
        `--diffs-${mode}-deletion-color`,
        "gitDecoration.deletedResourceForeground",
      ],
      [
        `--diffs-${mode}-modified-color`,
        "gitDecoration.modifiedResourceForeground",
      ],
    ] as const) {
      assert.ok(css.includes(`${name}: ${theme.colors[key]};`), name);
    }
  }
});

test("with a filter, files are stepped through among the matches", () => {
  const changed = ["a", "b", "c"];
  const matches = new Set(["c"]);
  assert.equal(stepPath(changed, "a", 1, matches), "c");
  assert.equal(stepPath(changed, "c", -1, matches), null);
  assert.equal(stepPath(changed, null, 1, matches), "c");
});
