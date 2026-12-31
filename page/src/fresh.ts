// The rules for reading again: when, what is kept, and what an error leaves on
// the page. Pure: the tests run it directly.

import type { Entry, Facts } from "./model.ts";
import { type Comparison, defaultComparison } from "./view.ts";

/** Automatic reloads are this far apart, in milliseconds. */
export const AUTO_GAP = 2000;
/** How often a stale answer makes the list be read again. */
export const STALE_TRIES = 2;

/**
 * `auto`: the tab came back. `manual`: asked for. `replace`: what is being
 * read is no longer wanted.
 */
export type Reason = "auto" | "manual" | "replace";

/**
 * Runs `load` one at a time. A replaced load has its signal aborted, and must
 * then show nothing.
 */
export function createRunner(
  load: (signal: AbortSignal) => Promise<void>,
  now: () => number,
): (reason: Reason) => void {
  let running: AbortController | null = null;
  let started = Number.NEGATIVE_INFINITY;
  let again = false;

  const run = () => {
    const mine = new AbortController();
    running = mine;
    started = now();
    again = false;
    void load(mine.signal).finally(() => {
      if (running !== mine) return;
      running = null;
      if (again) run();
    });
  };

  return (reason) => {
    if (reason === "replace") {
      running?.abort();
      run();
    } else if (running) {
      // The tab's two events on coming back arrive together: one load is
      // enough. One that started earlier may have read old files.
      if (reason === "manual" || now() - started >= AUTO_GAP) again = true;
    } else if (reason === "manual" || now() - started >= AUTO_GAP) {
      run();
    }
  };
}

/**
 * The comparison to show for newly read facts. The one on the page stays, also
 * when another would now be the default, unless it is no longer possible; then
 * `notice` says what happened.
 */
export function nextComparison(
  facts: Facts,
  current: Comparison | null,
): { comparison: Comparison; notice: string | null } {
  if (current === null) {
    return { comparison: defaultComparison(facts), notice: null };
  }
  if (current.mode === "uncommitted") {
    return { comparison: current, notice: null };
  }
  const unborn = facts.head.kind === "unborn";
  const { ref, name } = current.target;
  const same = facts.targets.find((t) => t.ref === ref);
  if (same && !unborn) {
    return { comparison: { mode: "branch", target: same }, notice: null };
  }
  const other = facts.targets.find((t) => t.ref === facts.defaultTarget);
  if (other && !unborn) {
    return {
      comparison: { mode: "branch", target: other },
      notice: `The branch ${name} is gone, so this now compares with ${other.name}.`,
    };
  }
  const why = unborn
    ? "There is no commit to compare from"
    : `The branch ${name} is gone`;
  return {
    comparison: { mode: "uncommitted" },
    notice: `${why}, so this now shows uncommitted changes.`,
  };
}

/** Whether two lists show the same: the tree can then be left as it is. */
export function sameFiles(a: readonly Entry[], b: readonly Entry[]): boolean {
  return (
    a.length === b.length &&
    a.every((one, i) => {
      const other = b[i] as Entry;
      return (Object.keys(one) as (keyof Entry)[]).every(
        (key) => one[key] === other[key],
      );
    })
  );
}

/**
 * The number of the file at this repository path, or null. A file and a deleted
 * one can share a path: the one in the same state as before is taken.
 */
export function findFile(
  files: readonly Entry[],
  wanted: { path: string; deleted: boolean },
): number | null {
  let found: number | null = null;
  for (const [i, file] of files.entries()) {
    if (file.path !== wanted.path) continue;
    if ((file.state === "deleted") === wanted.deleted) return i;
    found = i;
  }
  return found;
}

/**
 * The folders to open in a changed tree: those that were open, and those that
 * hold a change only now. A folder the person closed stays closed.
 */
export function openFolders(
  open: readonly string[],
  changedBefore: readonly string[],
  changedNow: readonly string[],
): string[] {
  const before = new Set(changedBefore);
  const fresh = changedNow.filter((folder) => !before.has(folder));
  return [
    ...new Set([...open.map((path) => path.replace(/\/$/, "")), ...fresh]),
  ];
}

/** Why an answer could not be had. */
export type Kind =
  | "stale"
  | "repository"
  | "folder"
  | "busy"
  | "timeout"
  | "failed"
  | "malformed"
  | "unreachable"
  | "slow"
  | "gone"
  | "aborted";

/**
 * Whether what is on the page stays, marked as possibly old. `same` says that
 * it answers the question now asked. A `repository` error says that there is no
 * answer to it.
 */
export function keepShown(kind: Kind, same: boolean): boolean {
  return same && kind !== "repository";
}

/** What the pane says when no file is shown. */
export function emptySentence(
  gone: string | null,
  files: number,
  changed: number,
): string {
  if (gone !== null) {
    return `${gone} is no longer in the list: it was removed, renamed or is no longer part of this comparison.`;
  }
  if (files === 0) return "There are no files.";
  if (changed === 0) {
    return "Nothing changed. Choose a file in the tree to read it.";
  }
  return "No file chosen.";
}
