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
import { htmlTokens } from "../markdown-html.ts";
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
  /** A drawn `<img>` may name its size; a Markdown image never does. */
  width?: string;
  height?: string;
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

/** The elements that hold nothing and are never put on the stack. */
const VOID = new Set(["br", "hr", "img", "source"]);

/** The headings that get an anchor when one is drawn from HTML. */
const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

/**
 * The state one open `picture` keeps for the sources inside it. The colour
 * scheme pick is CSS: the first source of each scheme gets the holder its
 * scheme shows, a later one of the same scheme is ignored.
 */
type Pick = {
  dark: boolean;
  light: boolean;
  /** Source records still waiting for the `img`'s alt and size. */
  pending: Picture[];
};

/**
 * One token list being walked, with its own stack of open elements. An element
 * one token opened stays the parent of the tokens that follow, Markdown or
 * HTML, until its closing tag or the end of the list.
 */
type Scope = {
  /** `made: null` marks an `a` that draws no element: its close is absorbed. */
  stack: { name: string; made: HTMLElement | null; pick?: Pick }[];
};

/** A scope of its own: nothing is open yet. */
const scope = (): Scope => ({ stack: [] });

/** The node a piece is drawn into: the deepest open element, or `parent`. */
function into(scope: Scope, parent: Node): Node {
  return scope.stack.findLast((one) => one.made)?.made ?? parent;
}

/** A heading drawn from HTML gets its anchor once closed, or the list ends. */
function anchorHeading(page: Page, made: HTMLElement): void {
  made.tabIndex = -1;
  made.id = `md-${page.side}-${page.slugger(made.textContent ?? "")}`;
}

/**
 * The one element a tag names, with only the attributes this project allows:
 * `align` as a class, `width`/`height` on a table cell, `open` on details,
 * `title` anywhere listed. Nothing else is ever set: no style, no id, no class
 * from the file. It is made, not parsed, and `make` still throws `FULL`.
 */
function element(
  page: Page,
  scope: Scope,
  parent: Node,
  name: string,
  attrs: Record<string, string>,
): HTMLElement {
  const made = make(
    page,
    name as keyof HTMLElementTagNameMap,
    into(scope, parent),
  );
  const align = attrs.align;
  if (align !== undefined) made.classList.add(`md-${align}`);
  const sized = name === "table" || name === "td" || name === "th";
  if (sized && attrs.width !== undefined)
    made.setAttribute("width", attrs.width);
  if (sized && attrs.height !== undefined)
    made.setAttribute("height", attrs.height);
  if (name === "details" && attrs.open !== undefined) {
    made.setAttribute("open", "");
  }
  if (attrs.title !== undefined) made.title = attrs.title;
  return made;
}

/** The innermost open `picture` of this scope, if any. */
function openPicture(scope: Scope): Scope["stack"][number] | undefined {
  return scope.stack.findLast((one) => one.pick !== undefined);
}

/**
 * A drawn `<source>` inside an open `<picture>`: its own picture record, so
 * that `loadPictures` and `standIns` apply the same rules as an `img` does.
 * The holder's class is what the scheme shows; the alt and the size wait for
 * the `img` that follows. A source outside a picture, or one after the first
 * of its scheme, is ignored.
 */
function sourceElement(
  page: Page,
  scope: Scope,
  attrs: Record<string, string>,
): void {
  const picture = openPicture(scope);
  if (!picture?.made || !picture.pick) return;
  const dark = attrs.media === "(prefers-color-scheme: dark)";
  const scheme = dark ? "dark" : "light";
  if (picture.pick[scheme]) return;
  picture.pick[scheme] = true;
  const holder = make(
    page,
    "span",
    picture.made,
    `md-picture md-src${dark ? " md-src-dark" : " md-src-light"}`,
  );
  const record: Picture = {
    holder,
    href: attrs.srcset ?? "",
    alt: "",
    title: "",
  };
  page.pictures.push(record);
  picture.pick.pending.push(record);
  picture.made.classList.add(dark ? "md-has-dark" : "md-has-light");
}

/**
 * A drawn `<img>`: the same picture record a Markdown image makes, so that
 * `loadPictures` and `standIns` apply the same rules. Inside an open
 * `picture` it is the fallback its sources stand in for, and its alt and size
 * are what the picture's sources take. One with no `src` shows its alt text
 * only, and never asks for anything.
 */
function pictureElement(
  page: Page,
  scope: Scope,
  parent: Node,
  attrs: Record<string, string>,
): void {
  const picture = openPicture(scope);
  const holder = make(
    page,
    "span",
    into(scope, parent),
    picture ? "md-picture md-fallback" : "md-picture",
  );
  const align = attrs.align;
  if (align !== undefined) holder.classList.add(`md-${align}`);
  if (picture?.pick) {
    for (const one of picture.pick.pending) {
      one.alt = attrs.alt ?? "";
      one.title = attrs.title ?? "";
      if (align !== undefined) one.holder.classList.add(`md-${align}`);
      one.width = attrs.width;
      one.height = attrs.height;
    }
  }
  const src = attrs.src;
  if (src === undefined) {
    // An `img` with no address shows its alt text only, and asks for nothing.
    holder.textContent = attrs.alt ?? "";
    return;
  }
  page.pictures.push({
    holder,
    href: src,
    alt: attrs.alt ?? "",
    title: attrs.title ?? "",
    width: attrs.width,
    height: attrs.height,
  });
}

/**
 * The pieces of one HTML token, drawn into `parent` with the scope's stack.
 * The file is hostile: nothing here lets the browser parse it. Elements are
 * made one by one with only the attributes `element` names, and a tag that
 * would nest deeper than `MAX_DEPTH`, counting the Markdown depth and the
 * stack, is shown as literal text instead.
 */
function drawHtml(
  page: Page,
  scope: Scope,
  parent: Node,
  html: string,
  block: boolean,
  depth: number,
): void {
  const pieces = htmlTokens(html);
  // No open or close piece: keep today's behaviour exactly.
  if (
    !pieces.some((piece) => piece.kind === "open" || piece.kind === "close")
  ) {
    // Inside an element that is still open, it stays inside it.
    rawHtml(page, into(scope, parent), html, block);
    return;
  }
  // Literal pieces that follow each other share one holder; one that comes
  // after an element gets its own, so that the order stays that of the file.
  let holder: HTMLElement | null = null;
  const literal = (value: string): void => {
    if (!value) return;
    const target = into(scope, parent);
    if (holder === null || target.lastChild !== holder) {
      const tag = block && scope.stack.length === 0 ? "div" : "span";
      holder = make(page, tag, target, "md-html");
    }
    text(holder, value);
  };
  for (const piece of pieces) {
    switch (piece.kind) {
      case "text":
        // Normal text: its references are decoded, its whitespace stays.
        text(into(scope, parent), decodeEntities(piece.value));
        break;
      case "literal":
        literal(piece.value);
        break;
      case "close": {
        // The nearest open element of that name closes, with those inside.
        const at = scope.stack.findLastIndex((one) => one.name === piece.name);
        if (at < 0) {
          // Nothing open of that name: shown as literal text.
          literal(piece.raw);
          break;
        }
        for (const one of scope.stack.splice(at)) {
          if (one.made && HEADINGS.has(one.name)) anchorHeading(page, one.made);
        }
        break;
      }
      case "open": {
        const { name, attrs } = piece;
        if (VOID.has(name)) {
          if (name === "img") {
            pictureElement(page, scope, parent, attrs);
          } else if (name === "source") {
            sourceElement(page, scope, attrs);
          } else {
            make(
              page,
              name as keyof HTMLElementTagNameMap,
              into(scope, parent),
            );
          }
          break;
        }
        if (depth + scope.stack.length + 1 > MAX_DEPTH) {
          // It would make the nesting deeper than MAX_DEPTH, counting the
          // Markdown depth and the stack: shown as text.
          literal(piece.raw);
          break;
        }
        if (name === "a") {
          if (scope.stack.some((one) => one.name === "a")) {
            // An `a` inside an open `a` is text; its close is absorbed.
            literal(piece.raw);
            scope.stack.push({ name, made: null });
            break;
          }
          const href = attrs.href;
          const made =
            href === undefined
              ? null
              : anchor(
                  page,
                  into(scope, parent),
                  href,
                  attrs.title ?? "",
                  [],
                  depth,
                );
          if (made === null) {
            // No address, or one that leads nowhere: no element, but its
            // closing tag is still absorbed.
            scope.stack.push({ name, made: null });
            break;
          }
          scope.stack.push({ name, made });
          break;
        }
        if (name === "picture") {
          scope.stack.push({
            name,
            made: element(page, scope, parent, name, attrs),
            pick: { dark: false, light: false, pending: [] },
          });
          break;
        }
        scope.stack.push({
          name,
          made: element(page, scope, parent, name, attrs),
        });
        break;
      }
    }
  }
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

/**
 * Draws one `<a>` from what its reference says; Markdown and drawn HTML links
 * go through the same code. `kind: "none"`, or no address at all, makes no
 * element: its text stands where it stands, and a drawn close is absorbed.
 */
function anchor(
  page: Page,
  parent: Node,
  href: string,
  title: string,
  tokens: readonly Token[],
  depth: number,
): HTMLElement | null {
  const target = classify(href, page.from);
  if (target.kind === "none") {
    inline(page, parent, tokens, depth);
    return null;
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
  inline(page, made, tokens, depth);
  return made;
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
  anchor(page, parent, href, title, token.tokens, depth);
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
  // One token list, one stack: an HTML token's element stays the parent of
  // the Markdown tokens that follow, until it closes or this list ends.
  const own = scope();
  for (const token of tokens) draw(page, parent, token, depth + 1, own);
  closeScope(page, own);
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

function draw(
  page: Page,
  parent: Node,
  token: Token,
  depth: number,
  own: Scope,
): void {
  const it = token as Tokens.Generic;
  const children = it.tokens ?? [];
  // The token stands in the deepest open element of this token list, so that
  // an element an HTML token opened stays the parent of what follows.
  const where = into(own, parent);
  // What HTML tags hold open around this token counts too.
  const deep = depth + own.stack.filter((one) => one.made).length;
  if (deep > MAX_DEPTH) {
    text(where, token.raw);
    return;
  }
  const wrap = (tag: keyof HTMLElementTagNameMap) =>
    inline(page, make(page, tag, where), children, deep);
  switch (token.type) {
    case "space":
    case "def":
      return;
    case "heading": {
      const made = make(
        page,
        `h${(token as Tokens.Heading).depth}` as "h1",
        where,
      );
      made.tabIndex = -1;
      inline(page, made, children, deep);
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
      make(page, "br", where);
      return;
    case "hr":
      make(page, "hr", where);
      return;
    case "list":
      list(page, where, token as Tokens.List, deep);
      return;
    case "table":
      table(page, where, token as Tokens.Table, deep);
      return;
    case "code":
      codeBlock(page, where, token as Tokens.Code);
      return;
    case "codespan":
      make(page, "code", where).textContent = it.text as string;
      return;
    case "checkbox": {
      const box = make(page, "input", where);
      box.type = "checkbox";
      box.disabled = true;
      box.checked = it.checked === true;
      return;
    }
    case "html":
      // Not `where`: a piece may close that element and draw what follows.
      drawHtml(page, own, parent, it.text as string, it.block === true, depth);
      return;
    case "link":
      link(page, where, token as Tokens.Link, deep);
      return;
    case "image": {
      const holder = make(page, "span", where, "md-picture");
      page.pictures.push({
        holder,
        href: decodeEntities(it.href as string),
        alt: plain(children),
        title: it.title ? decodeEntities(it.title as string) : "",
      });
      return;
    }
    case "escape":
      text(where, it.text as string);
      return;
    default:
      // Text, which may hold more tokens, and anything unknown: as text.
      if (it.tokens) inline(page, where, children, deep);
      else {
        const value = (it.text as string | undefined) ?? token.raw;
        text(where, it.escaped === true ? value : decodeEntities(value));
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
      if (picture.width !== undefined) {
        copy.setAttribute("width", picture.width);
      }
      if (picture.height !== undefined) {
        copy.setAttribute("height", picture.height);
      }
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

/** The token list ended: what is open keeps its place; headings get anchors. */
function closeScope(page: Page, own: Scope): void {
  for (const one of own.stack.splice(0)) {
    if (one.made && HEADINGS.has(one.name)) anchorHeading(page, one.made);
  }
}

/** Draws lexed tokens into `parent`. It throws `FULL`. */
export function writeTokens(
  page: Page,
  parent: Node,
  tokens: readonly Token[],
): void {
  // One token list, one stack: an element an HTML token opened stays the
  // parent of the tokens that follow, until it closes or this list ends.
  const own = scope();
  for (const token of tokens) draw(page, parent, token, 0, own);
  closeScope(page, own);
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
