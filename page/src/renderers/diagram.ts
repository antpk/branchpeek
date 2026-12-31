// One side of a `.mmd` or `.mermaid` file: its source, drawn where it can be.

import { diagramBlock } from "../diagram.ts";
import { sidePath, textSide } from "../rendered.ts";
import type { Renderer } from "../rendered-view.ts";

export const drawDiagram: Renderer = async ({ side, chosen, versions }) => {
  const found = textSide(versions[side], "a diagram");
  if ("sentence" in found) {
    const made = document.createElement("p");
    made.className = "rendered-note";
    made.textContent = found.sentence;
    return made;
  }
  const source = found.text.replace(/^\uFEFF/, "");
  const shown = document.createElement("pre");
  shown.tabIndex = 0;
  shown.textContent = source;
  const path = sidePath(chosen.entry, side);
  return diagramBlock(source, `The ${side} version of ${path}`, shown);
};
