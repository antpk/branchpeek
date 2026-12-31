// One side of a `.pdf` file.

import { pdfView } from "../pdf.ts";
import { pdfSentence } from "../pdf-rules.ts";
import { bytesRoute, sidePath } from "../rendered.ts";
import type { Renderer } from "../rendered-view.ts";

export const drawPdf: Renderer = async ({ side, chosen, versions }) => {
  const sentence = pdfSentence(versions[side]);
  if (sentence !== null) {
    const made = document.createElement("p");
    made.className = "rendered-note";
    made.textContent = sentence;
    return made;
  }
  const view = pdfView(
    `The ${side} version of ${sidePath(chosen.entry, side)}`,
  );
  return {
    node: view.node,
    load: (now, signal) =>
      view.load(bytesRoute(now.snapshot, now.number, side), signal),
  };
};
