// One side of a Markdown file. Only the lexer of `marked` is used, in a worker
// (`lex-worker.ts`): the page's elements are made here, and everything from the file reaches them as text.
// The one address that becomes an `href` is an http, https or mailto one.

import { getSharedHighlighter } from "@pierre/diffs";
import type { Token, Tokens } from "marked";
import { failureOf } from "../api.ts";
import { diagramBlock } from "../diagram.ts";
import { MAX_DIAGRAMS, TOO_MANY } from "../diagram-rules.ts";
import { LANGUAGES, type Language, languageFor } from "../highlight.ts";
import { createLexer, LEX_TIME } from "../lex.ts";
import { loadPicture } from "../loader.ts";
import {
  classify,
  createSlugger,
  decodeEntities,
  htmlPieces,
  linkedFile,
  MAX_DEPTH,
  MAX_ELEMENTS,
  MAX_PICTURES,
  pictureTarget,
  sideFiles,
  TOO_MUCH,
  tooMuch,
  trimBreaks,
} from "../markdown-rules.ts";
import type { Chosen } from "../pane.ts";
import {
  bytesRoute,
  PICTURE_REFUSED,
  type Side,
  sidePath,
  textSide,
} from "../rendered.ts";
import type { Renderer } from "../rendered-view.ts";
import { THEMES } from "../setup.ts";

export const lex = createLexer(
  () => new Worker("/lex-worker.js", { type: "module" }),
  LEX_TIME,
);

/** Colouring runs on the page's thread: these are for one whole side. */
const COLOUR_LINES = 10_000;
const COLOUR_CHARS = 200_000;
const COLOUR_TIME = 1500;

type Picture = {
  holder: HTMLElement;
  href: string;
  alt: string;
  title: string;
};
type Code = { code: HTMLElement; language: Language; text: string };

export type Page = {
  side: Side;
  /** The document's own path on this side. */
  from: string;
  /** The newest list: a kept drawing is told of a newer one. */
  chosen: Chosen;
  open(number: number): void;
  slugger: (text: string) => string;
  /** Elements that may still be made. */
  left: number;
  /** Links to files of the repository, and where each leads. */
  links: { link: HTMLAnchorElement; path: string; title: string }[];
  pictures: Picture[];
  codes: Code[];
  diagrams: number;
};

/** Thrown when a document has drawn all it may. */
export const FULL = new Error("full");

function make<K extends keyof HTMLElementTagNameMap>(
  page: Page,
  tag: K,
  parent: Node,
  className = "",
): HTMLElementTagNameMap[K] {
  if (page.left-- <= 0) throw FULL;
  const made = document.createElement(tag);
  if (className) made.className = className;
  parent.appendChild(made);
  return made;
}

const text = (parent: Node, value: string) =>
  parent.appendChild(document.createTextNode(value));

function paragraph(className: string, value: string): HTMLParagraphElement {
  const made = document.createElement("p");
  made.className = className;
  made.textContent = value;
  return made;
}

/** Text of tokens as a reader sees it, for a picture's `alt`. */
function plain(tokens: readonly Token[], depth = 0): string {
  return tokens
    .map((token) => {
      const { tokens: inner, text: own } = token as Tokens.Generic;
      if (inner && depth < MAX_DEPTH) return plain(inner, depth + 1);
      return token.type === "text" ? decodeEntities(own ?? "") : (own ?? "");
    })
    .join("");
}

function rawHtml(page: Page, parent: Node, html: string, block: boolean): void {
  const pieces = htmlPieces(html);
  // Only comments: nothing at all.
  if (pieces.length === 1 && (pieces[0] as string).trim() === "") return;
  const into = block ? make(page, "div", parent, "md-html") : parent;
  pieces.forEach((piece, i) => {
    if (i > 0) make(page, "br", into);
    const shown = block ? trimBreaks(piece) : piece;
    if (shown) text(into, shown);
  });
}

/** A link with no `href`: the page's address never changes. */
function control(
  link: HTMLAnchorElement,
  className: string,
  act: () => void,
): void {
  link.className = className;
  link.tabIndex = 0;
  link.setAttribute("role", "link");
  link.addEventListener("click", act);
  link.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.repeat) return;
    event.preventDefault();
    act();
  });
}

function goToHeading(page: Page, from: HTMLElement, name: string): void {
  const area = from.closest<HTMLElement>("#rendered");
  // A notebook's text cells are one document.
  const whole = from.closest(".notebook") ?? from.closest(".markdown");
  const found = whole?.querySelector<HTMLElement>(
    `#${CSS.escape(`md-${page.side}-${name}`)}`,
  );
  if (!area || !found) return;
  area.scrollTop +=
    found.getBoundingClientRect().top - area.getBoundingClientRect().top;
  found.focus({ preventScroll: true });
}

function link(
  page: Page,
  parent: Node,
  token: Tokens.Link & { autolink?: boolean },
  depth: number,
): void {
  // An address written bare has no character references in it.
  const href = token.autolink ? token.href : decodeEntities(token.href);
  const title = token.title ? decodeEntities(token.title) : "";
  const target = classify(href, page.from);
  if (target.kind === "none") {
    inline(page, parent, token.tokens, depth);
    return;
  }
  const made = make(page, "a", parent);
  if (title) made.title = title;
  if (target.kind === "external") {
    made.target = "_blank";
    made.rel = "noopener noreferrer";
    made.referrerPolicy = "no-referrer";
    made.href = target.url;
  } else if (target.kind === "anchor") {
    control(made, "md-anchor", () => goToHeading(page, made, target.name));
  } else {
    const { path } = target;
    control(made, "md-file", () => {
      const { files } = page.chosen;
      const listed = sideFiles(files, page.side);
      const number = linkedFile(files, listed, path);
      if (number !== null) page.open(number);
    });
    page.links.push({ link: made, path, title });
  }
  inline(page, made, token.tokens, depth);
}

/** Says which links lead to a listed file, as the list is now. */
export function markLinks(page: Page): void {
  const listed = sideFiles(page.chosen.files, page.side);
  const every = new Set(page.chosen.files.map((entry) => entry.path));
  for (const { link, path, title } of page.links) {
    if (listed.has(path) || every.has(path)) {
      link.className = "md-file";
      link.tabIndex = 0;
      link.setAttribute("role", "link");
      if (title) link.title = title;
      else link.removeAttribute("title");
    } else {
      link.className = "md-unlisted";
      link.removeAttribute("tabindex");
      link.removeAttribute("role");
      link.title = `${path} is not in the list`;
    }
  }
}

function inline(
  page: Page,
  parent: Node,
  tokens: readonly Token[],
  depth: number,
): void {
  for (const token of tokens) draw(page, parent, token, depth + 1);
}

function list(
  page: Page,
  parent: Node,
  token: Tokens.List,
  depth: number,
): void {
  const made = make(page, token.ordered ? "ol" : "ul", parent);
  if (token.ordered && Number.isSafeInteger(token.start)) {
    (made as HTMLOListElement).start = token.start as number;
  }
  for (const item of token.items) {
    const row = make(page, "li", made, item.task ? "md-task" : "");
    inline(page, row, item.tokens, depth);
  }
}

function table(
  page: Page,
  parent: Node,
  token: Tokens.Table,
  depth: number,
): void {
  const scroller = make(page, "div", parent, "md-table");
  const made = make(page, "table", scroller);
  const row = (into: Node, tag: "th" | "td", cells: Tokens.TableCell[]) => {
    const line = make(page, "tr", into);
    cells.forEach((cell, column) => {
      const align = token.align[column];
      const box = make(page, tag, line, align ? `md-${align}` : "");
      inline(page, box, cell.tokens, depth);
    });
  };
  row(make(page, "thead", made), "th", token.header);
  const body = make(page, "tbody", made);
  for (const cells of token.rows) row(body, "td", cells);
}

/** The bundled language a fence names, or plain text. */
function fenceLanguage(name: string): Language {
  if ((LANGUAGES as readonly string[]).includes(name)) return name as Language;
  if (name === "shell" || name === "console") return "shellscript";
  return languageFor(`x.${name}`);
}

export function codeBlock(page: Page, parent: Node, token: Tokens.Code): void {
  const name = (token.lang ?? "").trim().split(/\s/, 1)[0]?.toLowerCase() ?? "";
  const pre = make(page, "pre", parent);
  pre.tabIndex = 0;
  if (name) pre.dataset.lang = name;
  const code = make(page, "code", pre);
  code.textContent = token.text;
  if (name === "mermaid") {
    drawable(page, parent, pre, token.text);
    return;
  }
  const language = fenceLanguage(name);
  if (language !== "text") {
    page.codes.push({ code, language, text: token.text });
  }
}

/** A fenced Mermaid block: its source, with a drawing in its place. */
function drawable(page: Page, parent: Node, pre: Node, source: string): void {
  if (++page.diagrams > MAX_DIAGRAMS) {
    const note = make(page, "p", parent, "diagram-note");
    note.textContent = TOO_MANY;
    parent.appendChild(pre);
    return;
  }
  const title = `Diagram ${page.diagrams} of the ${page.side} version of ${page.from}`;
  parent.appendChild(diagramBlock(source, title, pre as HTMLElement));
}

function draw(page: Page, parent: Node, token: Token, depth: number): void {
  if (depth > MAX_DEPTH) {
    text(parent, token.raw);
    return;
  }
  const it = token as Tokens.Generic;
  const children = it.tokens ?? [];
  const wrap = (tag: keyof HTMLElementTagNameMap) =>
    inline(page, make(page, tag, parent), children, depth);
  switch (token.type) {
    case "space":
    case "def":
      return;
    case "heading": {
      const made = make(
        page,
        `h${(token as Tokens.Heading).depth}` as "h1",
        parent,
      );
      made.tabIndex = -1;
      inline(page, made, children, depth);
      made.id = `md-${page.side}-${page.slugger(made.textContent ?? "")}`;
      return;
    }
    case "paragraph":
      wrap("p");
      return;
    case "blockquote":
      wrap("blockquote");
      return;
    case "strong":
      wrap("strong");
      return;
    case "em":
      wrap("em");
      return;
    case "del":
      wrap("del");
      return;
    case "br":
      make(page, "br", parent);
      return;
    case "hr":
      make(page, "hr", parent);
      return;
    case "list":
      list(page, parent, token as Tokens.List, depth);
      return;
    case "table":
      table(page, parent, token as Tokens.Table, depth);
      return;
    case "code":
      codeBlock(page, parent, token as Tokens.Code);
      return;
    case "codespan":
      make(page, "code", parent).textContent = it.text as string;
      return;
    case "checkbox": {
      const box = make(page, "input", parent);
      box.type = "checkbox";
      box.disabled = true;
      box.checked = it.checked === true;
      return;
    }
    case "html":
      rawHtml(page, parent, it.text as string, it.block === true);
      return;
    case "link":
      link(page, parent, token as Tokens.Link, depth);
      return;
    case "image": {
      const holder = make(page, "span", parent, "md-picture");
      page.pictures.push({
        holder,
        href: decodeEntities(it.href as string),
        alt: plain(children),
        title: it.title ? decodeEntities(it.title as string) : "",
      });
      return;
    }
    case "escape":
      text(parent, it.text as string);
      return;
    default:
      // Text, which may hold more tokens, and anything unknown: as text.
      if (it.tokens) inline(page, parent, children, depth);
      else {
        const value = (it.text as string | undefined) ?? token.raw;
        text(parent, it.escaped === true ? value : decodeEntities(value));
      }
  }
}

export async function colour(codes: readonly Code[]): Promise<void> {
  let lines = COLOUR_LINES;
  let chars = COLOUR_CHARS;
  const started = performance.now();
  for (const { code, language, text: source } of codes) {
    const count = source.split("\n").length;
    if (count > lines || source.length > chars) continue;
    if (performance.now() - started > COLOUR_TIME) return;
    lines -= count;
    chars -= source.length;
    try {
      const highlighter = await getSharedHighlighter({
        themes: [THEMES.light, THEMES.dark],
        langs: [language],
      });
      const { tokens } = highlighter.codeToTokens(source, {
        lang: language,
        themes: THEMES,
        defaultColor: false,
        tokenizeMaxLineLength: 1000,
        tokenizeTimeLimit: 50,
      });
      const made = document.createDocumentFragment();
      tokens.forEach((line, i) => {
        if (i > 0) text(made, "\n");
        for (const token of line) {
          const span = document.createElement("span");
          span.textContent = token.content;
          for (const name of ["--shiki-light", "--shiki-dark"]) {
            const value = token.htmlStyle?.[name];
            if (value) span.style.setProperty(name, value);
          }
          made.append(span);
        }
      });
      code.replaceChildren(made);
    } catch {
      // It stays plain.
    }
  }
}

function instead(picture: Picture, sentence: string): void {
  const made = document.createElement("span");
  made.className = "md-instead";
  made.textContent = picture.alt ? `${picture.alt} — ${sentence}` : sentence;
  picture.holder.replaceChildren(made);
}

/** Failures that say nothing about one picture but about the whole view. */
const WHOLE = ["aborted", "stale", "unreachable", "gone", "repository", "busy"];

export async function loadPictures(
  page: Page,
  signal: AbortSignal,
): Promise<void> {
  const { snapshot, files } = page.chosen;
  const listed = sideFiles(files, page.side);
  // One request for each file, however often the document shows it.
  const asked = new Map<number, ReturnType<typeof loadPicture>>();
  const all = page.pictures.map(async (picture) => {
    const found = pictureTarget(picture.href, page.from, files, listed);
    if ("instead" in found) {
      instead(picture, found.instead);
      return;
    }
    let load = asked.get(found.number);
    if (!load) {
      if (asked.size >= MAX_PICTURES) {
        instead(picture, "Too many pictures to load this one.");
        return;
      }
      load = loadPicture(bytesRoute(snapshot, found.number, page.side), signal);
      asked.set(found.number, load);
    }
    try {
      const image = await load;
      if (signal.aborted) return;
      if (typeof image === "string") {
        instead(picture, PICTURE_REFUSED[image]);
        return;
      }
      const copy = image.cloneNode() as HTMLImageElement;
      // Decoded before it is put in, so that a swap does not flicker.
      await copy.decode().catch(() => {});
      if (signal.aborted) return;
      copy.alt = picture.alt;
      if (picture.title) copy.title = picture.title;
      picture.holder.replaceChildren(copy);
    } catch (error) {
      if (WHOLE.includes(failureOf(error).kind)) throw error;
      instead(picture, "This picture could not be read.");
    }
  });
  await Promise.all(all);
}

/** The state of one side's document, before anything is drawn. */
export function createPage(
  side: Side,
  chosen: Chosen,
  open: (number: number) => void,
): Page {
  return {
    side,
    from: sidePath(chosen.entry, side),
    chosen,
    open,
    slugger: createSlugger(),
    left: MAX_ELEMENTS,
    links: [],
    pictures: [],
    codes: [],
    diagrams: 0,
  };
}

/** Draws lexed tokens into `parent`. It throws `FULL`. */
export function writeTokens(
  page: Page,
  parent: Node,
  tokens: readonly Token[],
): void {
  for (const token of tokens) draw(page, parent, token, 0);
}

/** Says which links lead somewhere, and what stands where a picture will be. */
export function standIns(page: Page): void {
  markLinks(page);
  const { files } = page.chosen;
  const listed = sideFiles(files, page.side);
  for (const picture of page.pictures) {
    const target = pictureTarget(picture.href, page.from, files, listed);
    instead(
      picture,
      "instead" in target ? target.instead : "Loading the picture…",
    );
  }
}

export const drawMarkdown: Renderer = async ({
  side,
  chosen,
  versions,
  signal,
  open,
}) => {
  const found = textSide(versions[side], "a document");
  if ("sentence" in found) {
    return paragraph("rendered-note", found.sentence);
  }
  const source = found.text.replace(/^\uFEFF/, "");
  if (tooMuch(source)) return paragraph("rendered-note", TOO_MUCH);
  const tokens = await lex(source, signal);
  if (!tokens) return paragraph("rendered-note", TOO_MUCH);
  const page = createPage(side, chosen, open);
  const made = document.createElement("article");
  made.className = "markdown";
  made.setAttribute("aria-label", `The ${side} version of ${page.from}`);
  try {
    writeTokens(page, made, tokens);
  } catch (error) {
    if (error !== FULL) {
      return paragraph("rendered-note", TOO_MUCH);
    }
    made.append(
      paragraph(
        "md-cut",
        "The rest is too long to show. Code shows all of it.",
      ),
    );
  }
  standIns(page);
  await colour(page.codes);
  return {
    node: made,
    load(newer, signal) {
      page.chosen = newer;
      markLinks(page);
      return loadPictures(page, signal);
    },
  };
};
