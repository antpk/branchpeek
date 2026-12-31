// One side of a Jupyter notebook: its cells and the results saved in them.
// Nothing is run. Everything from the file reaches the page as text; the HTML
// of an output is only ever given to the sandboxed frame.

import type { Token } from "marked";
import { ansiSpans } from "../ansi.ts";
import { drawFrame } from "../html-frame.ts";
import { resolveResources } from "../html-resources.ts";
import type { Want } from "../html-rules.ts";
import {
  classify,
  MAX_CELLS,
  MAX_CHARS,
  TOO_MUCH,
  tooMuch,
} from "../markdown-rules.ts";
import {
  BAD_PICTURE,
  type Cell,
  type Output,
  parseNotebook,
} from "../notebook.ts";
import {
  ansiStyle,
  canvasSize,
  HUGE_PICTURE,
  MARKDOWN_AS_TEXT,
  MAX_CANVAS_PIXELS,
  MAX_DECODED,
  MAX_FRAMES,
  MAX_OUTPUT_PICTURES,
  MAX_SIDE_SPANS,
  pictureSize,
  TOO_MANY_FRAMES,
  TOO_MANY_PICTURES,
} from "../notebook-rules.ts";
import { type Side, textSide } from "../rendered.ts";
import type { Renderer } from "../rendered-view.ts";
import { press } from "./html.ts";
import {
  codeBlock,
  colour,
  createPage,
  FULL,
  lex,
  loadPictures,
  markLinks,
  type Page,
  standIns,
  writeTokens,
} from "./markdown.ts";

type Picture = Extract<Output, { kind: "picture" }>;
type Html = Extract<Output, { kind: "html" }>;

/** What one side still has to fill in, and what it may still draw. */
type Sheet = {
  side: Side;
  page: Page;
  spans: number;
  pictures: { holder: HTMLElement; output: Picture; done: boolean }[];
  frames: { holder: HTMLElement; output: Html; done: boolean }[];
};

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  parent: Node,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text) made.textContent = text;
  parent.appendChild(made);
  return made;
}

const note = (parent: Node, text: string) => make("p", parent, "nb-note", text);

/** Text that scrolls when it is long, and so can be reached by keys. */
function block(parent: Node, text: string): HTMLPreElement {
  const pre = make("pre", parent, "nb-text", text);
  pre.tabIndex = 0;
  return pre;
}

/** Text of an output, with a terminal's colours. */
function terminal(sheet: Sheet, parent: Node, text: string): void {
  const spans = ansiSpans(text);
  if (spans.length > sheet.spans) {
    block(parent, spans.map((span) => span.text).join(""));
    return;
  }
  sheet.spans -= spans.length;
  const pre = block(parent, "");
  for (const span of spans) {
    const { classes, color, background } = ansiStyle(span);
    if (!classes.length && color === null && background === null) {
      pre.append(span.text);
      continue;
    }
    const made = make("span", pre, classes.join(" "), span.text);
    if (color !== null) made.style.color = color;
    if (background !== null) made.style.backgroundColor = background;
  }
}

/** In place of an HTML output that no frame draws. */
function plainly(holder: HTMLElement, plain: string | null, why: string): void {
  holder.classList.remove("nb-frame");
  holder.replaceChildren();
  note(holder, why);
  if (plain) block(holder, plain);
}

function output(sheet: Sheet, parent: HTMLElement, made: Output): void {
  const box = make("div", parent, "nb-output");
  if (made.count !== undefined) {
    make("p", box, "nb-prompt", `Out [${made.count}]:`);
  }
  switch (made.kind) {
    case "text":
      if (made.stream === "stderr") {
        box.classList.add("nb-bad");
        make("p", box, "nb-mark", "stderr");
      }
      terminal(sheet, box, made.text);
      return;
    case "error":
      box.classList.add("nb-bad");
      make("p", box, "nb-mark", "Error");
      terminal(sheet, box, made.text);
      return;
    case "note":
      note(box, made.text);
      return;
    case "picture": {
      const holder = make("div", box, "nb-picture");
      if (sheet.pictures.length >= MAX_OUTPUT_PICTURES) {
        note(holder, TOO_MANY_PICTURES);
        return;
      }
      note(holder, "Loading the picture…");
      sheet.pictures.push({ holder, output: made, done: false });
      return;
    }
    case "html": {
      const holder = make("div", box, "nb-frame");
      if (sheet.frames.length >= MAX_FRAMES) {
        plainly(holder, made.plain, TOO_MANY_FRAMES);
      } else sheet.frames.push({ holder, output: made, done: false });
    }
  }
}

function codeCell(
  sheet: Sheet,
  parent: HTMLElement,
  cell: Extract<Cell, { kind: "code" }>,
  language: string,
): void {
  make("p", parent, "nb-prompt", `In [${cell.count ?? " "}]:`);
  const source = make("div", parent, "nb-source");
  // A diagram is for text cells: a code cell is always shown as code.
  const lang = language.toLowerCase();
  codeBlock(sheet.page, source, {
    type: "code",
    raw: cell.source,
    lang: lang === "mermaid" ? "text" : lang,
    text: cell.source,
  });
  for (const made of cell.outputs) output(sheet, parent, made);
}

/**
 * The tokens of every text cell, lexed together, so that a notebook has one
 * time limit however many cells it has. Null where a cell is shown as written.
 */
async function lexCells(
  cells: readonly Cell[],
  signal: AbortSignal,
): Promise<(Token[] | null)[]> {
  let left = MAX_CHARS;
  const room = { cells: MAX_CELLS };
  const sources: string[] = [];
  const places = cells.map((cell) => {
    if (cell.kind !== "markdown") return -1;
    if (cell.source.length > left || tooMuch(cell.source, room)) return -1;
    left -= cell.source.length;
    return sources.push(cell.source) - 1;
  });
  const lexed = sources.length ? await lex(sources, signal) : [];
  return places.map((at) => (at < 0 ? null : (lexed?.[at] ?? null)));
}

/** Draws a picture's bytes onto a canvas: no address is made for them. */
async function paint(
  picture: Sheet["pictures"][number],
  room: { pixels: number },
  signal: AbortSignal,
): Promise<void> {
  const { holder, output: made } = picture;
  const say = (sentence: string) => {
    picture.done = true;
    holder.replaceChildren();
    note(holder, sentence);
  };
  try {
    const bytes = Uint8Array.from(atob(made.base64), (c) => c.charCodeAt(0));
    const saved = pictureSize(bytes, made.type);
    if (!saved) return say(BAD_PICTURE);
    if (saved.width * saved.height > MAX_DECODED) return say(HUGE_PICTURE);
    const size = canvasSize(saved);
    if (size.width * size.height > room.pixels) return say(TOO_MANY_PICTURES);
    const bitmap = await createImageBitmap(
      new Blob([bytes], { type: made.type }),
    );
    if (signal.aborted) return bitmap.close();
    room.pixels -= size.width * size.height;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", "A picture that the notebook saved");
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, size.width, size.height);
    bitmap.close();
    holder.replaceChildren(canvas);
    picture.done = true;
  } catch {
    say(BAD_PICTURE);
  }
}

/** An output's HTML may name nothing: no file of the project is given to it. */
const nothing = (want: Want) =>
  resolveResources(want, "output", new Map(), {
    text: async () => null,
    bytes: async () => null,
  });

/** Draws one HTML output, once it comes near what is in view. */
async function frame(
  sheet: Sheet,
  entry: Sheet["frames"][number],
  signal: AbortSignal,
): Promise<void> {
  const { holder, output: made } = entry;
  holder.replaceChildren();
  const link = document.createElement("p");
  link.className = "nb-link";
  const drew = await drawFrame(
    holder,
    {
      html: made.html,
      mode: "fit",
      title: `An output of the ${sheet.side} version of ${sheet.page.from}`,
      scroll: { top: 0, left: 0 },
      resources: nothing,
      // Only an address outside is offered, in full, for the person's click.
      link: (href) => {
        const target = classify(href, sheet.page.from);
        if (target.kind !== "external") return;
        const a = document.createElement("a");
        a.textContent = target.url;
        a.href = target.url;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.referrerPolicy = "no-referrer";
        link.replaceChildren(a);
        holder.append(link);
      },
      key: (key) => press(holder, key),
      scrolled: () => {},
    },
    signal,
  );
  entry.done = true;
  if (typeof drew === "string") plainly(holder, made.plain, drew);
}

export const drawNotebook: Renderer = async ({
  side,
  chosen,
  versions,
  signal,
  open,
}) => {
  const say = (sentence: string) => {
    const made = document.createElement("p");
    made.className = "rendered-note";
    made.textContent = sentence;
    return made;
  };
  const found = textSide(versions[side], "a notebook");
  if ("sentence" in found) return say(found.sentence);
  const book = parseNotebook(found.text);
  if ("sentence" in book) return say(book.sentence);

  const page = createPage(side, chosen, open);
  const sheet: Sheet = {
    side,
    page,
    spans: MAX_SIDE_SPANS,
    pictures: [],
    frames: [],
  };
  const tokens = await lexCells(book.cells, signal);
  const article = document.createElement("article");
  article.className = "notebook";
  article.setAttribute("aria-label", `The ${side} version of ${page.from}`);
  if (book.cut) note(article, book.cut);
  if (book.cells.some((c, i) => c.kind === "markdown" && !tokens[i])) {
    note(article, MARKDOWN_AS_TEXT);
  }
  if (!book.cells.length) note(article, "This notebook has no cells.");
  try {
    book.cells.forEach((cell, i) => {
      const box = make("section", article, "nb-cell");
      const lexed = tokens[i];
      if (cell.kind === "code") codeCell(sheet, box, cell, book.language);
      else if (cell.kind === "markdown" && lexed) {
        writeTokens(page, make("div", box, "markdown"), lexed);
      } else block(box, cell.source);
    });
  } catch (error) {
    note(
      article,
      error === FULL
        ? "The rest is too long to show. Code shows all of it."
        : TOO_MUCH,
    );
  }
  standIns(page);
  await colour(page.codes);

  const room = { pixels: MAX_CANVAS_PIXELS };
  return {
    node: article,
    async load(newer, signal) {
      page.chosen = newer;
      markLinks(page);
      // Not waited for: a frame far below is only drawn when it is reached.
      for (const entry of sheet.frames) {
        if (!entry.done) frame(sheet, entry, signal).catch(() => {});
      }
      const text = loadPictures(page, signal);
      const painted = (async () => {
        // One at a time: decoding takes memory.
        for (const picture of sheet.pictures) {
          if (signal.aborted) break;
          if (!picture.done) await paint(picture, room, signal);
        }
      })();
      await Promise.all([text, painted]);
    },
  };
};
