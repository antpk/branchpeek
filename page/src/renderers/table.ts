// One side of a CSV or TSV file as a table. Fields reach the page as text only,
// so a formula or markup in one is shown as it is written.

import {
  delimiterFor,
  MAX_COLUMNS,
  parseTable,
  rowLimit,
  tableNotes,
  tableSide,
} from "../csv.ts";
import { sidePath } from "../rendered.ts";
import type { Renderer } from "../rendered-view.ts";

function paragraph(text: string): HTMLParagraphElement {
  const made = document.createElement("p");
  made.className = "rendered-note";
  made.textContent = text;
  return made;
}

export const drawTable: Renderer = async ({ side, chosen, versions }) => {
  const path = sidePath(chosen.entry, side);
  const found = tableSide(versions[side]);
  if ("sentence" in found) return paragraph(found.sentence);
  const parsed = parseTable(found.text, delimiterFor(path));
  const table = document.createElement("table");
  table.setAttribute("aria-label", `The ${side} version of ${path}`);
  const columns = Math.min(parsed.columnCount, MAX_COLUMNS);
  const head = table.createTHead();
  const body = table.createTBody();
  parsed.rows.slice(0, rowLimit(columns) + 1).forEach((fields, i) => {
    const row = (i === 0 ? head : body).insertRow();
    for (let column = 0; column < columns; column++) {
      const cell = document.createElement(i === 0 ? "th" : "td");
      cell.textContent = fields[column] ?? "";
      row.append(cell);
    }
  });
  // It scrolls by itself, both ways: the header stays at its top.
  const sheet = document.createElement("div");
  sheet.className = "sheet";
  sheet.tabIndex = 0;
  sheet.append(table);
  const made = document.createDocumentFragment();
  made.append(...tableNotes(parsed).map(paragraph), sheet);
  return made;
};
