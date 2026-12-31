// Draws one Mermaid diagram inside `iframe sandbox="allow-scripts"`. The frame
// has an opaque origin and takes its text from a reviewed file, so it tells the
// page only whether it drew and how high: never the SVG or an error's text.
import mermaid from "mermaid";
import { MAX_EDGES, MAX_TEXT, tooLarge } from "../src/diagram-rules.ts";

// A wide diagram shrinks to this much of its own size, then scrolls sideways.
const MIN_SCALE = 0.6;

type Draw = { type: "draw"; source: string; dark: boolean };
type Reply = { state: "ok"; height: number } | { state: "failed" };

let taken = false;

addEventListener("message", (event) => {
  if (event.source !== window.parent || taken) return;
  const data = event.data as Partial<Draw> | null;
  if (
    data?.type !== "draw" ||
    typeof data.source !== "string" ||
    typeof data.dark !== "boolean"
  ) {
    return;
  }
  taken = true;
  void draw(data.source, data.dark).then(
    (height) => {
      reply({ state: "ok", height });
      follow(height);
    },
    () => reply({ state: "failed" }),
  );
});

// The parent's origin cannot be named from an opaque one.
function reply(message: Reply): void {
  window.parent.postMessage(message, "*");
}

// Another width of the frame makes another height of the drawing.
function follow(first: number): void {
  const box = document.getElementById("drawn");
  if (!box) return;
  let last = first;
  new ResizeObserver(() => {
    const height = Math.ceil(box.getBoundingClientRect().height);
    if (height === last) return;
    last = height;
    reply({ state: "ok", height });
  }).observe(box);
}

async function draw(source: string, dark: boolean): Promise<number> {
  // Mermaid would draw a notice of its own in place of a text that is too long.
  if (tooLarge(source)) throw new Error("too large");
  // The frame stays see-through only while both sides have the same scheme.
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    // Labels as SVG text. The top setting wins over the older ones per diagram.
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    class: { htmlLabels: false },
    theme: dark ? "dark" : "default",
    maxTextSize: MAX_TEXT,
    maxEdges: MAX_EDGES,
    suppressErrorRendering: true,
    // What a diagram's own directive or front matter may not set, at any depth.
    secure: [
      "secure",
      "securityLevel",
      "startOnLoad",
      "maxTextSize",
      "maxEdges",
      "suppressErrorRendering",
      "htmlLabels",
      "themeCSS",
      "fontFamily",
      "altFontFamily",
      "dompurifyConfig",
    ],
  });
  await measurable();
  const { svg } = await mermaid.render("diagram", source);
  // Parsed apart from the document, so that no link is ever in the page.
  const holder = document.createElement("template");
  holder.innerHTML = svg;
  removeLinks(holder.content);
  const box = document.createElement("div");
  box.id = "drawn";
  box.append(holder.content);
  document.body.replaceChildren(box);
  const drawing = box.querySelector("svg");
  if (drawing) {
    const own = drawing.viewBox.baseVal?.width ?? 0;
    drawing.style.minWidth = `${own * MIN_SCALE}px`;
  }
  // With the box's own scroll bar, if the diagram is wider than the frame.
  return Math.ceil(box.getBoundingClientRect().height);
}

/**
 * Waits until text can be measured. A frame in a process that is running
 * already may load before the page has told it its size, and Mermaid then
 * fails. Not `requestAnimationFrame`: a frame out of view gets none.
 */
async function measurable(): Promise<void> {
  const ns = "http://www.w3.org/2000/svg";
  // The page's time limit ends a wait that does not end.
  for (;;) {
    const svg = document.createElementNS(ns, "svg");
    const text = svg.appendChild(document.createElementNS(ns, "text"));
    text.textContent = "x";
    document.body.append(svg);
    const { width, height } = text.getBBox();
    svg.remove();
    if (width > 0 || height > 0) return;
    await new Promise((done) => setTimeout(done, 20));
  }
}

/** Leaves nothing that a click could follow. */
function removeLinks(root: DocumentFragment): void {
  for (const element of root.querySelectorAll("*")) {
    for (const attribute of [...element.attributes]) {
      // Also `xlink:href`. A reference within the drawing is no link.
      if (
        attribute.localName === "href" &&
        element.localName !== "a" &&
        !/^(#|data:)/.test(attribute.value)
      ) {
        element.removeAttributeNode(attribute);
      }
    }
  }
  // Each is replaced by what it holds, outer ones first: the list is fixed, so
  // a link inside another is still reached after it has moved.
  for (const link of root.querySelectorAll("a")) {
    link.replaceWith(...link.childNodes);
  }
}
