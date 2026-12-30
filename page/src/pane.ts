// The right pane. The diff comes in a later part: for now, the chosen path.

import type { Entry } from "./model.ts";

/** The file of `file/<snapshot>/<number>`. */
export type Chosen = { snapshot: number; number: number; entry: Entry };

export function showChosen(pane: HTMLElement, chosen: Chosen | null): void {
  const line = document.createElement("p");
  line.className = "chosen";
  line.textContent = chosen ? chosen.entry.path : "No file chosen.";
  pane.replaceChildren(line);
}
