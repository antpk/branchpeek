// The words over each side of a file: which version of it is there.

import type { Head } from "./model.ts";
import type { Comparison, FileView } from "./view.ts";

/** A side's words in two parts: a long `name` is cut before the `rest`. */
export type Side = { name: string; rest: string };
export type Labels = { old: Side; new: Side };
/** `sign` says which lines are this side's, where one column holds both. */
export type Heading = Side & { sign: "" | "−" | "+" };
/** `columns`: one heading over each of two columns, not one line. */
export type Headings = { columns: boolean; items: Heading[] };

const words = (rest: string, name = ""): Side => ({ name, rest });

export function sideLabels(head: Head["kind"], comparison: Comparison): Labels {
  if (head === "unborn") {
    // Every file is new, so the new side is the one that is shown.
    return {
      old: words("Nothing committed yet"),
      new: words("Working files · Nothing committed yet"),
    };
  }
  return {
    old:
      comparison.mode === "branch"
        ? words(", where the branch left it", comparison.target.name)
        : words("Last commit"),
    new: words("Working files"),
  };
}

/** `split`: two files that differ are shown side by side. */
export function headings(
  labels: Labels,
  view: FileView,
  split: boolean,
): Headings {
  const one = (side: "old" | "new"): Headings => ({
    columns: false,
    items: [{ ...labels[side], sign: "" }],
  });
  if (view.kind === "message") return { columns: false, items: [] };
  if (view.kind === "full") return one("new");
  // The pane draws one column when a side has no lines at all.
  if (view.oldText === "") return one("new");
  if (view.newText === "") return one("old");
  return {
    columns: split,
    items: [
      { ...labels.old, sign: split ? "" : "−" },
      { ...labels.new, sign: split ? "" : "+" },
    ],
  };
}

/** The headings over the Rendered view's sides: a column each. */
export function sideHeadings(
  labels: Labels,
  sides: readonly ("old" | "new")[],
): Headings {
  return {
    columns: sides.length === 2,
    items: sides.map((side) => ({ ...labels[side], sign: "" })),
  };
}
