import assert from "node:assert/strict";
import { test } from "node:test";
import { headings, sideLabels } from "../page/src/sides.ts";
import type { FileView } from "../page/src/view.ts";

const target = { name: "origin/main", ref: "6f6d", remote: true };
const branch = sideLabels("branch", { mode: "branch", target });
const uncommitted = sideLabels("branch", { mode: "uncommitted" });

const diff = (oldText: string, newText: string): FileView => ({
  kind: "diff",
  oldName: "a",
  newName: "a",
  oldText,
  newText,
});

const words = (made: ReturnType<typeof headings>) =>
  made.items.map(({ sign, name, rest }) => `${sign}${name}${rest}`);

test("each side is named after the comparison", () => {
  const two = (labels: typeof branch) =>
    words(headings(labels, diff("a", "b"), true));
  assert.deepEqual(two(uncommitted), ["Last commit", "Working files"]);
  assert.deepEqual(two(branch), [
    "origin/main, where the branch left it",
    "Working files",
  ]);
  // The target's name is the part that is cut.
  assert.equal(branch.old.name, "origin/main");
  const unborn = sideLabels("unborn", { mode: "uncommitted" });
  assert.equal(unborn.old.rest, "Nothing committed yet");
});

test("two columns have two headings, one column one line with signs", () => {
  assert.equal(headings(branch, diff("a", "b"), true).columns, true);
  const line = headings(uncommitted, diff("a", "b"), false);
  assert.equal(line.columns, false);
  assert.deepEqual(words(line), ["−Last commit", "+Working files"]);
});

test("a single view names its one side, and a message has no heading", () => {
  const single = (side: "old" | "new"): FileView => ({
    kind: "single",
    side,
    name: "a",
    text: "a",
    message: "",
  });
  const full: FileView = {
    kind: "full",
    name: "a",
    text: "a",
    message: null,
  };
  for (const [view, side] of [
    [single("old"), "Last commit"],
    [single("new"), "Working files"],
    [full, "Working files"],
    [diff("", "b"), "Working files"],
    [diff("a", ""), "Last commit"],
  ] as const) {
    assert.deepEqual(words(headings(uncommitted, view, true)), [side]);
  }
  const message: FileView = { kind: "message", message: "Binary file." };
  assert.deepEqual(headings(uncommitted, message, true).items, []);
});
