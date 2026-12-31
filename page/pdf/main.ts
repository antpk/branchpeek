// Shows one PDF inside `iframe sandbox="allow-scripts"`. The frame has an opaque
// origin and a policy that allows this script, its WebAssembly decoders and
// nothing else. pdf.js runs on this thread and draws pages on canvases only:
// there is no annotation layer, so a PDF's links, forms, scripts and
// attachments do nothing. See page/src/pdf-rules.ts for the messages.

import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import { WorkerMessageHandler } from "pdfjs-dist/legacy/build/pdf.worker.mjs";
import jbig2 from "pdfjs-dist/wasm/jbig2.wasm";
import openjpeg from "pdfjs-dist/wasm/openjpeg.wasm";
import { createHold, isPageKey } from "../src/html-rules.ts";
import {
  canvasScale,
  type FromFrame,
  losesText,
  MAX_PAGES,
  MISSING_FONTS,
  PAGE_FAILED,
  type Place,
  pageCount,
  readToFrame,
  type Spot,
  spotOf,
  toDraw,
  topOf,
  toRelease,
} from "../src/pdf-rules.ts";

const host = window.parent;
// Pages change shape as they are drawn: the browser's own anchoring would
// move the view under the reader.
document.documentElement.style.overflowAnchor = "none";
// With this set, pdf.js starts no worker and loads no script.
Object.assign(globalThis, { pdfjsWorker: { WorkerMessageHandler } });

// The parent's origin cannot be named from an opaque one.
const reply = (message: FromFrame) => host.postMessage(message, "*");

function paragraph(text: string): HTMLParagraphElement {
  const made = document.createElement("p");
  made.textContent = text;
  return made;
}

const count = paragraph("");
const note = paragraph(MISSING_FONTS);
note.hidden = true;
const list = document.createElement("div");

const DECODERS: Record<string, Uint8Array> = {
  "jbig2.wasm": jbig2,
  "openjpeg.wasm": openjpeg,
};

/** Gives pdf.js what is embedded here, and nothing else. */
class Embedded {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    const found = kind === "wasmUrl" ? DECODERS[filename] : undefined;
    // A copy: pdf.js may keep or transfer what it is given.
    if (found) return found.slice();
    if (losesText(kind)) note.hidden = false;
    throw new Error(`not included: ${filename}`);
  }
}

type Page = {
  box: HTMLElement;
  /** The width it was last drawn for, or 0 with no canvas. */
  width: number;
};

let pdf: pdfjs.PDFDocumentProxy | null = null;
const pages: Page[] = [];
const near = new Set<number>();
const drawn = new Set<number>();
let drawing = false;
/** Where to scroll to, once the frame has a size. */
let pending: Place | null = null;
/** The other side's place, until the reader moves. */
let target: Spot | null = null;
/** The place the page last set, so that its echo does not lead. */
const hold = createHold();
/** The sizes a place belongs to: a move across a change of them is no lead. */
const layout = () =>
  `${document.documentElement.scrollHeight} ${innerWidth} ${innerHeight}`;

/** A page box's place in the document: its top and its height. */
function box(index: number): { top: number; height: number } {
  const rect = (pages[index] as Page).box.getBoundingClientRect();
  return { top: rect.top + scrollY, height: rect.height };
}

/** Scrolls to the target, once the document is open and the frame has a size. */
function apply(): void {
  if (!target || !pdf || document.documentElement.clientWidth === 0) return;
  // The reader moved the view away from the place the page last put it: the
  // target is done, and putting the view back would hide that move.
  if (hold.leads(scrollY, layout())) {
    target = null;
    return;
  }
  const to = topOf(target, pages.length, box);
  scrollTo({ top: to, left: scrollX, behavior: "instant" });
  hold.hold(scrollY, layout());
}

/** The page in the middle of the view, among those near it. */
function middle(): number {
  const at = innerHeight / 2;
  let found = 0;
  let distance = Number.POSITIVE_INFINITY;
  for (const index of near) {
    const box = (pages[index] as Page).box.getBoundingClientRect();
    const away = Math.abs((box.top + box.bottom) / 2 - at);
    if (away < distance) [found, distance] = [index, away];
  }
  return found;
}

const shape = (box: HTMLElement, width: number, height: number) => {
  // An extreme page is letterboxed, so that the list stays of a sane height.
  const ratio = Math.min(20, Math.max(0.05, height / width));
  box.style.aspectRatio = `1 / ${ratio}`;
};

function release(index: number): void {
  const page = pages[index] as Page;
  const canvas = page.box.querySelector("canvas");
  // Without a size, its memory is given back at once.
  if (canvas) canvas.width = canvas.height = 0;
  page.box.replaceChildren();
  page.width = 0;
  drawn.delete(index);
}

async function drawPage(index: number, width: number): Promise<void> {
  const page = pages[index] as Page;
  try {
    const proxy = await (pdf as pdfjs.PDFDocumentProxy).getPage(index + 1);
    const size = proxy.getViewport({ scale: 1 });
    shape(page.box, size.width, size.height);
    const viewport = proxy.getViewport({
      scale: canvasScale(size, width * devicePixelRatio),
    });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `Page ${index + 1}`);
    await proxy.render({ canvas, viewport }).promise;
    release(index);
    page.box.append(canvas);
    proxy.cleanup();
  } catch {
    release(index);
    page.box.append(paragraph(PAGE_FAILED));
  }
  page.width = width;
  drawn.add(index);
}

/** Draws what is near the view, one page at a time. */
async function draw(): Promise<void> {
  if (drawing || !pdf) return;
  drawing = true;
  for (;;) {
    // A frame that is not shown has no width, and paints nothing.
    const width = (pages[0] as Page).box.clientWidth;
    if (width === 0) break;
    const at = middle();
    const wanted = toDraw(near, at);
    for (const index of toRelease(drawn, wanted, at)) release(index);
    const next = wanted.find((index) => (pages[index] as Page).width !== width);
    if (next === undefined) break;
    await drawPage(next, width);
    // A drawn page can change the shape of the document: keep the target.
    apply();
  }
  drawing = false;
}

function settle(): void {
  if (!pending || !pdf || document.documentElement.clientWidth === 0) return;
  scrollTo(pending.left, pending.top);
  hold.hold(scrollY, layout());
  pending = null;
}

async function open(bytes: ArrayBuffer): Promise<void> {
  pdf = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    BinaryDataFactory: Embedded,
    useWorkerFetch: false,
    useSystemFonts: false,
    enableXfa: false,
    // Names only: `Embedded` answers, and nothing is fetched by them.
    cMapUrl: "none:/",
    cMapPacked: true,
    standardFontDataUrl: "none:/",
    wasmUrl: "none:/",
    maxImageSize: 64_000_000,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  }).promise;
  const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const index = Number((target as HTMLElement).dataset.index);
        if (isIntersecting) near.add(index);
        else near.delete(index);
      }
      void draw();
    },
    // The document: with the implicit root, a frame's margin is ignored.
    { root: document, rootMargin: "50% 0px" },
  );
  count.textContent = pageCount(pdf.numPages);
  for (let index = 0; index < Math.min(pdf.numPages, MAX_PAGES); index++) {
    // Until it is drawn, a page is taken to be shaped as the first one.
    const box = document.createElement("div");
    box.className = "page";
    box.dataset.index = String(index);
    shape(box, first.width, first.height);
    pages.push({ box, width: 0 });
  }
  list.append(...pages.map(({ box }) => box));
  document.body.append(count, note, list);
  for (const { box } of pages) observer.observe(box);
  settle();
  apply();
}

let opened = false;
addEventListener("message", (event) => {
  if (event.source !== host) return;
  const message = readToFrame(event.data);
  if (!message) return;
  if (message.type === "scroll") {
    // The page set an absolute place: the target is no longer wanted.
    target = null;
    pending = { top: message.top, left: message.left };
    settle();
    return;
  }
  if (message.type === "follow") {
    // The other side's place, until the reader moves. With no size yet, it
    // waits for the resize that shows the frame.
    pending = null;
    target = { page: message.page, at: message.at };
    // A new follow overrides what this side has not reported yet. Without a
    // held place, `apply` would take where the view is for the reader's move.
    hold.hold(scrollY, layout());
    apply();
    return;
  }
  if (opened) return;
  opened = true;
  pending = message.scroll;
  open(message.bytes).then(
    () => reply({ type: "ok" }),
    (error: unknown) =>
      reply({
        type: "failed",
        locked: (error as Error | null)?.name === "PasswordException",
      }),
  );
});

let resizing: ReturnType<typeof setTimeout>;
// A move that comes with a resize is the layout's doing, and coming back from
// no size lands where the reader did not choose. Both are taken as held at
// once, or put where the page wants them, so that neither leads the other side.
function rest(): void {
  if (document.documentElement.clientWidth === 0) return;
  settle();
  if (target) apply();
  else hold.hold(scrollY, layout());
}
addEventListener("resize", () => {
  rest();
  clearTimeout(resizing);
  resizing = setTimeout(() => {
    settle();
    apply();
    void draw();
  }, 100);
});

addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (isPageKey(event.key)) reply({ type: "key", key: event.key });
});

let waiting = false;
addEventListener("scroll", () => {
  // The reader moved: the target is done. Seen here and now, so a page that
  // is still being drawn cannot put the view back at the target and keep it
  // alive past the move that ended it.
  if (target !== null && hold.leads(scrollY, layout())) target = null;
  if (waiting) return;
  waiting = true;
  // One report per frame, from the place at the end of it, so the last one
  // is never lost.
  requestAnimationFrame(() => {
    waiting = false;
    // A frame with no size has no view of its own: its place is the one the
    // page gives it, and its scroll event is the landing, not the reader.
    const sized = document.documentElement.clientWidth > 0;
    const isLead = sized && pages.length > 0 && hold.leads(scrollY, layout());
    const lead = isLead ? spotOf(scrollY, pages.length, box) : null;
    // The reader moved: the target is done, and the place they moved to is
    // now the place at rest, so the next report from it is an echo.
    if (lead !== null) {
      target = null;
      hold.hold(scrollY, layout());
    }
    reply({ type: "scroll", top: scrollY, left: scrollX, lead });
  });
});
