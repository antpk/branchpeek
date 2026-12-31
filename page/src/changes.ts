// The right pane's rules: where the changes are, which one is next, which file
// is next, and how the two sides are laid out. Pure: the tests run it directly.

import type { Hunk } from "@pierre/diffs";
import { compareTreePaths } from "./view.ts";

/** One run of changed lines: the line to scroll to, and its side. */
export type Change = { line: number; side: "additions" | "deletions" };

export type Direction = 1 | -1;

export function changeBlocks(hunks: readonly Hunk[]): Change[] {
  return hunks.flatMap((hunk) =>
    hunk.hunkContent.flatMap((part): Change[] => {
      if (part.type !== "change") return [];
      return part.additions > 0
        ? [{ line: part.additionLineIndex + 1, side: "additions" }]
        : [{ line: part.deletionLineIndex + 1, side: "deletions" }];
    }),
  );
}

/** How far below the top edge a change is put, in pixels. */
export const LEAD = 60;

/** The change last gone to, and where the view was then (null: not known yet). */
export type Last = { index: number; scroll: number | null };

/**
 * The change to go to, or null when there is none that way. Right after going
 * to one, the next is counted from it: near the end of a file the view cannot
 * scroll far enough to tell them apart. After scrolling by hand, it is counted
 * from what is on the screen. `tops` are the changes' places in the file.
 */
export function pickChange(
  count: number,
  tops: readonly number[],
  scroll: number,
  last: Last | null,
  direction: Direction,
): number | null {
  const there =
    last !== null &&
    (last.scroll === null || Math.abs(scroll - last.scroll) < 2);
  if (there || tops.length !== count) {
    const next =
      last === null ? (direction > 0 ? 0 : -1) : last.index + direction;
    return next >= 0 && next < count ? next : null;
  }
  const at = scroll + LEAD;
  const found =
    direction > 0
      ? tops.findIndex((top) => top > at + 2)
      : tops.findLastIndex((top) => top < at - 2);
  return found < 0 ? null : found;
}

/**
 * The changed file after or before `current`, which need not be a changed one.
 * `changed` is in tree order; there is no going round from an end. With
 * `matches`, only the files in it count.
 */
export function stepPath(
  changed: readonly string[],
  current: string | null,
  direction: Direction,
  matches: ReadonlySet<string> | null = null,
): string | null {
  if (matches) changed = changed.filter((path) => matches.has(path));
  if (current === null) {
    return (direction > 0 ? changed[0] : changed.at(-1)) ?? null;
  }
  const found =
    direction > 0
      ? changed.find((path) => compareTreePaths(path, current) > 0)
      : changed.findLast((path) => compareTreePaths(path, current) < 0);
  return found ?? null;
}

export const VIEW_CHOICES = ["auto", "split", "unified"] as const;
export type ViewChoice = (typeof VIEW_CHOICES)[number];

/** Below this pane width, "Auto" shows one column. */
export const SPLIT_WIDTH = 700;

export function diffStyle(
  choice: ViewChoice,
  paneWidth: number,
): "split" | "unified" {
  if (choice !== "auto") return choice;
  return paneWidth < SPLIT_WIDTH ? "unified" : "split";
}

export function nextView(choice: ViewChoice): ViewChoice {
  const at = VIEW_CHOICES.indexOf(choice);
  return VIEW_CHOICES[(at + 1) % VIEW_CHOICES.length] as ViewChoice;
}
