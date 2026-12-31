import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { prepareFileTreeInput } from "@pierre/trees";
import {
  type Entry,
  type Facts,
  parseError,
  parseFacts,
  parseList,
  parseVersions,
  type Version,
} from "../page/src/model.ts";
import {
  buildTree,
  compareTreePaths,
  comparisonSentence,
  defaultComparison,
  describeFile,
  EXPAND_LIMIT,
  listRoute,
  pageTitle,
  rowDecoration,
  stateWord,
} from "../page/src/view.ts";

const main = { name: "origin/main", ref: "6f6d", remote: true };

function facts(change: Partial<Facts> = {}): Facts {
  return {
    folder: "sample-folder",
    root: "sample-folder",
    name: "sample",
    head: { kind: "branch", name: "topic" },
    operation: null,
    defaultTarget: main.ref,
    targets: [main],
    ...change,
  };
}

function files(...list: unknown[]): Entry[] {
  return parseList({ snapshot: 1, base: null, files: list }).files;
}

function entry(item: unknown): Entry {
  return files(item)[0] as Entry;
}

test("good answers are read", () => {
  assert.deepEqual(parseFacts(facts()), facts());
  assert.deepEqual(entry(["b", "Ruc", "a"]), {
    path: "b",
    oldPath: "a",
    state: "moved",
    untracked: true,
    conflicted: true,
    symlink: false,
    submodule: false,
  });
  assert.equal(entry("a").state, "unchanged");
  assert.deepEqual(
    parseVersions({ old: { type: "missing" }, new: { type: "submodule" } }),
    { old: { type: "missing" }, new: { type: "submodule", commit: null } },
  );
  const error = { error: "stale", message: "Read the list again." };
  assert.deepEqual(parseError(error), error);
});

test("malformed answers are refused", () => {
  const bad = [
    () => parseFacts(null),
    () => parseFacts({ ...facts(), defaultTarget: "abcd" }),
    () => parseFacts({ ...facts(), targets: [{ ...main, ref: "x" }] }),
    () => parseList({ snapshot: -1, base: null, files: [] }),
    () => files(["a", "X"]),
    () => files(["a", "Muu"]),
    () => files(["a", "R"]),
    () => files(["a", "M", "b"]),
    () => files("a//b"),
    () => files("/a"),
    () => parseVersions({ old: { type: "text" }, new: { type: "missing" } }),
    () => parseVersions({ old: { type: "other" }, new: { type: "missing" } }),
    () => parseError({ error: "other", message: "" }),
  ];
  for (const parse of bad) assert.throws(parse, /malformed/);
});

test("tree paths are unique", () => {
  const list = files(["a", "D"], ["a/b", "N"], "c", "c", "c (2)", "d", "d/e", [
    "d (2)/f",
    "N",
  ]);
  const tree = buildTree(list);
  assert.deepEqual(tree.paths, [
    "a (deleted)",
    "a/b",
    "c",
    "c (3)",
    "c (2)",
    "d (3)",
    "d/e",
    "d (2)/f",
  ]);
  tree.paths.forEach((path, i) => {
    assert.equal(tree.indexOf.get(path), i);
  });
  prepareFileTreeInput(tree.paths);
});

test("the order is the tree component's", () => {
  const paths = [
    "b/x",
    "a.txt",
    "a (deleted)",
    "a10",
    "a2",
    "A2",
    ".env",
    "_x",
    "B/y/z",
    "b/1",
    "a/b",
    "v1.10/n",
    "v1.9/n",
    "x007",
    "x7",
    "x7a",
    "Ab",
    "aB",
    "é",
    "z",
  ];
  assert.deepEqual(
    [...paths].sort(compareTreePaths),
    prepareFileTreeInput(paths).paths,
  );
});

test("changes, marks and open folders", () => {
  const tree = buildTree(
    files(
      ["z", "N"],
      ["keep/same", "."],
      ["src/new", "Nu"],
      ["src/deep/gone", "D"],
      ["src/moved", "R", "old/name"],
      ["src/both", ".c"],
    ),
  );
  assert.deepEqual(tree.changedPaths, [
    "src/deep/gone",
    "src/both",
    "src/moved",
    "src/new",
    "z",
  ]);
  assert.deepEqual(tree.changed, [3, 5, 4, 2, 0]);
  assert.deepEqual(tree.expanded, ["src", "src/deep"]);
  assert.deepEqual(
    tree.gitStatus.map((s) => s.status),
    ["added", "untracked", "deleted", "renamed", "modified"],
  );
  const many = Array.from({ length: EXPAND_LIMIT + 1 }, (_, i) => [
    `d/${i}`,
    "M",
  ]);
  assert.deepEqual(buildTree(files(...many)).expanded, []);
});

test("row decorations and state words", () => {
  assert.equal(rowDecoration(entry("a")), null);
  assert.deepEqual(rowDecoration(entry(["d/new", "Rc", "d/old"])), {
    text: "conflict · ← old",
    title: "Conflicted. Moved from d/old",
    parts: [
      { text: "conflict" },
      { text: " · ← old", color: "var(--old-name, inherit)" },
    ],
  });
  assert.equal(rowDecoration(entry(["b/n", "R", "a/n"]))?.text, "← a/");
  assert.equal(stateWord(entry(["a", "Nu"])), "New, untracked");
  assert.equal(stateWord(entry(["a", "Mc"])), "Conflicted");
  assert.equal(stateWord(entry("a")), "Unchanged");
});

test("the default comparison", () => {
  const branch = defaultComparison(facts());
  assert.deepEqual(branch, { mode: "branch", target: main });
  assert.equal(listRoute(branch), "list/6f6d");
  const none = [
    facts({ head: { kind: "branch", name: "main" } }),
    facts({ head: { kind: "detached", name: "0123456789" } }),
    facts({ head: { kind: "unborn", name: "topic" } }),
    facts({ defaultTarget: null }),
  ];
  for (const each of none) {
    assert.equal(listRoute(defaultComparison(each)), "list");
  }
  // A local branch with a slash is not taken for a remote one.
  const local = { name: "team/main", ref: "6c", remote: false };
  const other = facts({
    head: { kind: "branch", name: "main" },
    targets: [local],
    defaultTarget: local.ref,
  });
  assert.equal(defaultComparison(other).mode, "branch");
});

test("sentences and title", () => {
  assert.equal(
    comparisonSentence(facts(), { mode: "branch", target: main }),
    "Everything on topic since it left origin/main, including uncommitted changes.",
  );
  const detached = facts({
    head: { kind: "detached", name: "0123456789" },
    operation: "rebase",
  });
  assert.equal(
    comparisonSentence(detached, { mode: "uncommitted" }),
    "Uncommitted changes on commit 0123456. No branch is checked out. A rebase is in progress.",
  );
  assert.match(
    comparisonSentence(facts({ head: { kind: "unborn", name: "topic" } }), {
      mode: "uncommitted",
    }),
    /No commits yet/,
  );
  assert.equal(pageTitle(detached), "sample · 0123456 · sample-folder");
  assert.equal(pageTitle(facts()), "sample · topic · sample-folder");
});

test("what is shown for a file", () => {
  const missing: Version = { type: "missing" };
  const text = (t: string): Version => ({ type: "text", text: t });
  const link = (target: string): Version => ({ type: "symlink", target });
  const view = (item: unknown, before: Version, after: Version) =>
    describeFile(entry(item), { old: before, new: after });
  const message = (before: Version, after: Version) => {
    const shown = view(["a", "M"], before, after);
    assert.equal(shown.kind, "message");
    return shown.kind === "message" ? shown.message : "";
  };

  assert.equal(view(["a", "M"], text("1"), text("2")).kind, "diff");
  // Every line of a new file is added, of a deleted one removed.
  assert.deepEqual(view(["a", "N"], missing, text("2")), {
    kind: "diff",
    oldName: "a",
    newName: "a",
    oldText: "",
    newText: "2",
  });
  assert.deepEqual(view(["a", "D"], text("1"), missing), {
    kind: "diff",
    oldName: "a",
    newName: "a",
    oldText: "1",
    newText: "",
  });
  assert.equal(message(text(""), missing), "Deleted empty file.");
  assert.deepEqual(view("a", text("1"), text("1")), {
    kind: "full",
    name: "a",
    text: "1",
    message: null,
  });
  const moved = view(["b", "R", "a"], text("1"), text("1"));
  assert.equal(moved.kind === "full" && moved.message, "Moved without edits.");
  const mode = view(["a", "M"], text("1"), text("1"));
  assert.match(String(mode.kind === "full" && mode.message), /mode/);

  assert.match(
    message(missing, { type: "binary", size: 9 }),
    /Binary.*9 bytes/,
  );
  assert.match(
    message(text(""), { type: "too_large", size: 3145728, limit: 2097152 }),
    /3\.0 MiB.*limit is 2\.0 MiB/,
  );
  assert.match(message({ type: "not_utf8", size: 1 }, text("")), /UTF-8/);
  assert.match(message(link("one"), link("two")), /from one to two/);
  assert.match(message(text(""), link("two")), /became a symbolic link/);
  assert.match(
    message(
      { type: "submodule", commit: "1111111aaa" },
      { type: "submodule", commit: null },
    ),
    /commit 1111111 to an unknown commit/,
  );
  assert.match(message(missing, missing), /either side/);
  assert.equal(message(missing, text("")), "New empty file.");
});

test("the tree's style hides the part that a row marks as the old name", () => {
  const moved = parseList({
    snapshot: 1,
    base: null,
    files: [["d/new", "R", "d/old"]],
  }).files[0];
  assert.ok(moved);
  const marked = rowDecoration(moved)?.parts?.find((part) => part.color);
  const [marker] = marked?.color?.match(/--[a-z-]+/) ?? [];
  assert.ok(marker, "no marker on the old name");
  const style = readFileSync(
    new URL("../page/src/tree-style.ts", import.meta.url),
    "utf8",
  );
  assert.ok(style.includes(`[style*="${marker}"]`), marker);
});

test("a very large list becomes a tree in time", () => {
  const list = Array.from({ length: 50_000 }, (_, i) => {
    const path = `folder${i % 100}/part${i % 7}/file${i}.txt`;
    return i % 2 === 0 ? [path, "M"] : path;
  });
  const parsed = files(...list);
  const started = performance.now();
  const tree = buildTree(parsed);
  // Generous: it is far faster, unless it grows with the square of the list.
  assert.ok(performance.now() - started < 10_000);
  assert.equal(tree.paths.length, 50_000);
  assert.equal(tree.changedPaths.length, 25_000);
});
