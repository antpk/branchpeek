// What the page shows for the server's answers: tree paths, marks and words.

import type { GitStatus, GitStatusEntry } from "@pierre/trees";
import type { Entry, Facts, Target, Version, Versions } from "./model.ts";

/** Above this many changes, no folder is opened at the start. */
export const EXPAND_LIMIT = 200;

export type Tree = {
  /** The tree path of each entry, by entry number. */
  paths: string[];
  /** The entry number of each file's tree path. */
  indexOf: Map<string, number>;
  gitStatus: GitStatusEntry[];
  /** Entry numbers of the changed files, in the order the tree shows them. */
  changed: number[];
  /** The tree paths of `changed`: the paths for "Changes only". */
  changedPaths: string[];
  /** Folders to open at the start. */
  expanded: string[];
};

export function isChanged(entry: Entry): boolean {
  return entry.state !== "unchanged" || entry.conflicted;
}

function foldersOf(path: string): string[] {
  const names = path.split("/");
  return names.slice(1).map((_, i) => names.slice(0, i + 1).join("/"));
}

/** A tree cannot hold two files, or a file and a folder, of one name. */
function treePaths(files: Entry[]): string[] {
  const folders = new Set(files.flatMap((file) => foldersOf(file.path)));
  const names = new Set(files.map((file) => file.path));
  const used = new Set<string>();
  return files.map((file) => {
    let path = file.path;
    if (folders.has(path) || used.has(path)) {
      const mark = file.state === "deleted" ? " (deleted)" : "";
      path = file.path + mark;
      for (
        let n = 2;
        folders.has(path) || used.has(path) || names.has(path);
      ) {
        path = `${file.path}${mark} (${n++})`;
      }
    }
    used.add(path);
    return path;
  });
}

function tokens(name: string): (string | number)[] {
  return name
    .split(/(\d+)/)
    .filter((part) => part !== "")
    .map((part) => (/^\d/.test(part) ? Number(part) : part));
}

function order(a: string | number, b: string | number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareNames(a: string, b: string): number {
  const [lowerA, lowerB] = [a.toLowerCase(), b.toLowerCase()];
  const [left, right] = [tokens(lowerA), tokens(lowerB)];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const [x, y] = [left[i] as string | number, right[i] as string | number];
    const both = typeof x === "number" && typeof y === "number";
    const result = both ? order(x, y) : order(String(x), String(y));
    if (result !== 0) return result;
  }
  return (
    order(left.length, right.length) || order(lowerA, lowerB) || order(a, b)
  );
}

/** The tree component's default order: folders first, then natural names. */
export function compareTreePaths(a: string, b: string): number {
  const [left, right] = [a.split("/"), b.split("/")];
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const [x, y] = [left[i] as string, right[i] as string];
    if (x === y) continue;
    const folderX = i < left.length - 1;
    if (folderX !== i < right.length - 1) return folderX ? -1 : 1;
    return compareNames(x, y);
  }
  return left.length - right.length;
}

function gitStatus(entry: Entry): GitStatus | null {
  if (entry.conflicted) return "modified";
  if (entry.untracked) return "untracked";
  const of = {
    unchanged: null,
    new: "added",
    modified: "modified",
    moved: "renamed",
    deleted: "deleted",
  } as const;
  return of[entry.state];
}

export function buildTree(files: Entry[]): Tree {
  const paths = treePaths(files);
  const statuses: GitStatusEntry[] = [];
  const changed: number[] = [];
  files.forEach((file, i) => {
    const path = paths[i] as string;
    const status = gitStatus(file);
    if (status !== null) statuses.push({ path, status });
    if (isChanged(file)) changed.push(i);
  });
  changed.sort((a, b) =>
    compareTreePaths(paths[a] as string, paths[b] as string),
  );
  const changedPaths = changed.map((i) => paths[i] as string);
  return {
    paths,
    indexOf: new Map(paths.map((path, i) => [path, i])),
    gitStatus: statuses,
    changed,
    changedPaths,
    expanded:
      changed.length > EXPAND_LIMIT
        ? []
        : [...new Set(changedPaths.flatMap(foldersOf))],
  };
}

/**
 * Marks the part that a narrow tree leaves out. A decoration's part can only
 * be given a colour, so the mark is a colour that falls back to the usual one.
 */
const OLD_NAME = "var(--old-name, inherit)";

/** The text after a file's name in the tree. */
export function rowDecoration(entry: Entry): {
  text: string;
  title: string;
  parts?: { text: string; color?: string }[];
} | null {
  const text: string[] = [];
  const title: string[] = [];
  if (entry.conflicted) {
    text.push("conflict");
    title.push("Conflicted");
  }
  if (entry.oldPath !== null) {
    const parts = entry.oldPath.split("/");
    const old = parts.at(-1) as string;
    // Moved under the same name: the folder it left says more, and is short.
    const same = old === entry.path.split("/").at(-1);
    text.push(`← ${same ? `${parts.at(-2) ?? "top"}/` : old}`);
    title.push(`Moved from ${entry.oldPath}`);
  }
  if (text.length === 0) return null;
  const made = { text: text.join(" · "), title: title.join(". ") };
  if (entry.oldPath === null) return made;
  const old = made.text.slice(entry.conflicted ? "conflict".length : 0);
  const kept = entry.conflicted ? [{ text: "conflict" }] : [];
  return { ...made, parts: [...kept, { text: old, color: OLD_NAME }] };
}

export function stateWord(entry: Entry): string {
  const words = {
    unchanged: "Unchanged",
    new: "New",
    modified: "Modified",
    moved: "Moved",
    deleted: "Deleted",
  };
  if (entry.conflicted) return "Conflicted";
  return entry.untracked
    ? `${words[entry.state]}, untracked`
    : words[entry.state];
}

export type Comparison =
  { mode: "uncommitted" } | { mode: "branch"; target: Target };

export function listRoute(comparison: Comparison): string {
  return comparison.mode === "branch"
    ? `list/${comparison.target.ref}`
    : "list";
}

export function defaultComparison(facts: Facts): Comparison {
  const target = facts.targets.find((t) => t.ref === facts.defaultTarget);
  if (facts.head.kind === "branch" && target) {
    // "origin/main" is the target "main" for a local branch.
    const local = target.remote
      ? target.name.slice(target.name.indexOf("/") + 1)
      : target.name;
    if (facts.head.name !== local) return { mode: "branch", target };
  }
  return { mode: "uncommitted" };
}

function short(commit: string): string {
  return commit.slice(0, 7);
}

export function comparisonSentence(
  facts: Facts,
  comparison: Comparison,
): string {
  const { kind, name } = facts.head;
  const here = kind === "detached" ? `commit ${short(name)}` : name;
  let sentence: string;
  if (kind === "unborn") {
    sentence = `No commits yet on ${name}: every file is new.`;
  } else if (comparison.mode === "branch") {
    sentence = `Everything on ${here} since it left ${comparison.target.name}, including uncommitted changes.`;
  } else {
    sentence = `Uncommitted changes on ${here}.`;
  }
  if (kind === "detached") sentence += " No branch is checked out.";
  if (facts.operation !== null) {
    sentence += ` A ${facts.operation} is in progress.`;
  }
  return sentence;
}

export function pageTitle(facts: Facts): string {
  const { kind, name } = facts.head;
  const at = kind === "detached" ? short(name) : name;
  return `${facts.name} · ${at} · ${facts.folder}`;
}

export type FileView =
  | {
      kind: "diff";
      oldName: string;
      newName: string;
      oldText: string;
      newText: string;
    }
  /** A new or deleted file: one side only. */
  | {
      kind: "single";
      side: "old" | "new";
      name: string;
      text: string;
      message: string;
    }
  /** The file as it is, with no differences to mark. */
  | { kind: "full"; name: string; text: string; message: string | null }
  | { kind: "message"; message: string };

function say(message: string): FileView {
  return { kind: "message", message };
}

function size(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function submodule(before: Version, after: Version): FileView {
  const at = (v: { commit: string | null }) =>
    v.commit === null ? "an unknown commit" : `commit ${short(v.commit)}`;
  if (before.type === "submodule" && after.type === "submodule") {
    return say(
      before.commit === after.commit
        ? `Submodule at ${at(after)}, not moved.`
        : `Submodule moved from ${at(before)} to ${at(after)}.`,
    );
  }
  if (after.type === "submodule") {
    return say(
      before.type === "missing"
        ? `New submodule at ${at(after)}.`
        : `A file became a submodule at ${at(after)}.`,
    );
  }
  const was = at(before as { commit: string | null });
  return say(
    after.type === "missing"
      ? `Deleted submodule, which was at ${was}.`
      : `A submodule at ${was} became a file.`,
  );
}

function symlink(before: Version, after: Version): FileView {
  if (before.type === "symlink" && after.type === "symlink") {
    return say(
      before.target === after.target
        ? `Symbolic link to ${after.target}, target not changed.`
        : `Symbolic link changed from ${before.target} to ${after.target}.`,
    );
  }
  if (after.type === "symlink") {
    return say(
      before.type === "missing"
        ? `New symbolic link to ${after.target}.`
        : `A file became a symbolic link to ${after.target}.`,
    );
  }
  const { target } = before as { target: string };
  return say(
    after.type === "missing"
      ? `Deleted symbolic link to ${target}.`
      : `A symbolic link to ${target} became a file.`,
  );
}

export function describeFile(entry: Entry, versions: Versions): FileView {
  const before = versions.old;
  const after = versions.new;
  const either = <T extends Version["type"]>(type: T) =>
    [after, before].find(
      (v): v is Extract<Version, { type: T }> => v.type === type,
    );

  if (either("submodule")) return submodule(before, after);
  if (either("symlink")) return symlink(before, after);
  if (before.type === "missing" && after.type === "missing") {
    return say(
      entry.conflicted
        ? "Conflicted: there is no version of this file to show on either side."
        : "This file is not there on either side.",
    );
  }
  const large = either("too_large");
  if (large) {
    return say(
      `Too large to show: ${size(large.size)}, and the limit is ${size(large.limit)}.`,
    );
  }
  const binary = either("binary");
  if (binary) return say(`Binary file of ${size(binary.size)}: not shown.`);
  if (either("not_utf8")) return say("Not UTF-8 text: not shown.");

  const name = entry.path;
  if (before.type === "text" && after.type === "text") {
    if (before.text !== after.text) {
      return {
        kind: "diff",
        oldName: entry.oldPath ?? name,
        newName: name,
        oldText: before.text,
        newText: after.text,
      };
    }
    let message: string | null = null;
    if (entry.state === "moved") message = "Moved without edits.";
    else if (isChanged(entry)) {
      message =
        "Same contents: only the file mode changed, or nothing visible did.";
    }
    return { kind: "full", name, text: after.text, message };
  }
  if (after.type === "text") {
    if (after.text === "") return say("New empty file.");
    return {
      kind: "single",
      side: "new",
      name,
      text: after.text,
      message: "New file.",
    };
  }
  const { text } = before as { text: string };
  if (text === "") return say("Deleted empty file.");
  return {
    kind: "single",
    side: "old",
    name,
    text,
    message: "Deleted file.",
  };
}
