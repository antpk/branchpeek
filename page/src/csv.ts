// Comma and tab separated values: the parser, and what a side of a table says.
// Pure.

import type { Version } from "./model.ts";
import { byteSize, shortCommit } from "./view.ts";

/** How much of a table is drawn: rows under the header, and columns. */
export const MAX_ROWS = 1000;
export const MAX_COLUMNS = 100;
/** And how many cells: a wide table gets fewer rows, so it draws quickly. */
export const MAX_CELLS = 20_000;

export type Table = {
  /** The header and the rows under it that are drawn, not padded. */
  rows: string[][];
  /** All rows of the file, the header too. */
  rowCount: number;
  /** The fields of the widest row of the file. */
  columnCount: number;
  /** A quoted field is never closed. */
  broken: boolean;
};

/**
 * RFC 4180, with LF and CR alone as line ends too. What is not drawn is only
 * counted. One pass: the time grows with the length of the text.
 */
export function parseTable(text: string, delimiter: "," | "\t"): Table {
  const rows: string[][] = [];
  let rowCount = 0;
  let columnCount = 0;
  let broken = false;
  const end = text.length;
  let at = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  // The next of each from `at` on, or the end. Looked for again when passed.
  const next = (mark: string) => {
    const found = text.indexOf(mark, at);
    return found < 0 ? end : found;
  };
  let comma = next(delimiter);
  let lf = next("\n");
  let cr = next("\r");
  while (at < end) {
    const row: string[] | null = rowCount <= MAX_ROWS ? [] : null;
    let fields = 0;
    for (;;) {
      const kept = row !== null && fields < MAX_COLUMNS;
      let value = "";
      if (text[at] === '"') {
        let from = ++at;
        for (;;) {
          const quote = text.indexOf('"', from);
          if (quote < 0) {
            broken = true;
            if (kept) value += text.slice(from);
            at = end;
            break;
          }
          const doubled = text[quote + 1] === '"';
          if (kept) value += text.slice(from, doubled ? quote + 1 : quote);
          at = quote + (doubled ? 2 : 1);
          if (!doubled) break;
          from = at;
        }
        // A line break in a field is one, however the file writes it.
        if (kept) value = value.replace(/\r\n?/g, "\n");
      }
      if (comma < at) comma = next(delimiter);
      if (lf < at) lf = next("\n");
      if (cr < at) cr = next("\r");
      // Also what follows a closing quote, which is kept as it is.
      const stop = Math.min(comma, lf, cr);
      if (kept) row.push(value + text.slice(at, stop));
      fields++;
      at = stop;
      if (stop === end || stop !== comma) break;
      at++;
    }
    if (text[at] === "\r") at++;
    if (text[at] === "\n") at++;
    rowCount++;
    columnCount = Math.max(columnCount, fields);
    if (row) rows.push(row);
  }
  return { rows, rowCount, columnCount, broken };
}

export const delimiterFor = (path: string): "," | "\t" =>
  /\.tsv$/i.test(path) ? "\t" : ",";

export const BROKEN_TABLE =
  "This file looks broken: a quoted field is never closed. What there is of it is shown.";

/** How many rows under the header are drawn, for this many columns. */
export function rowLimit(columnCount: number): number {
  const columns = Math.max(1, Math.min(columnCount, MAX_COLUMNS));
  return Math.min(MAX_ROWS, Math.floor(MAX_CELLS / columns));
}

/** The sentences over a table: what is wrong with it, and what is left out. */
export function tableNotes(table: Table): string[] {
  const notes: string[] = [];
  if (table.broken) notes.push(BROKEN_TABLE);
  const count = (n: number) => n.toLocaleString("en-US");
  const cut = (n: number, max: number, what: string) => {
    if (n > max) {
      notes.push(`${count(n)} ${what}; the first ${count(max)} are shown.`);
    }
  };
  cut(table.rowCount - 1, rowLimit(table.columnCount), "rows under the header");
  cut(table.columnCount, MAX_COLUMNS, "columns");
  return notes;
}

/** What to do with one side of a table: say a sentence, or parse its text. */
export function tableSide(
  version: Version,
): { sentence: string } | { text: string } {
  const say = (sentence: string) => ({ sentence });
  switch (version.type) {
    case "missing":
      return say("Not there on this side.");
    case "symlink":
      return say(`A symbolic link to ${version.target}, not a table.`);
    case "submodule":
      return say(
        version.commit === null
          ? "A submodule, not a table."
          : `A submodule at commit ${shortCommit(version.commit)}, not a table.`,
      );
    case "too_large":
      return say(
        `Too large to show: ${byteSize(version.size)}, and the limit is ${byteSize(version.limit)}.`,
      );
    case "binary":
      return say(`Binary file of ${byteSize(version.size)}: not a table.`);
    case "not_utf8":
      return say("Not UTF-8 text: not shown.");
    default:
      return version.text === "" || version.text === "\uFEFF"
        ? say("Empty file.")
        : { text: version.text };
  }
}
