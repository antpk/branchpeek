// The pure rules of the Markdown view: what may be linked or drawn, where a
// relative reference leads, and how much of a document is drawn. The file is
// hostile input. No DOM here.

import type { Entry } from "./model.ts";

/** A longer document is only shown as code: it bounds what is drawn. */
export const MAX_CHARS = 512 * 1024;
/** A table's rows are padded to the header's width, so cells multiply. */
export const MAX_CELLS = 200_000;
/** The deepest quotes and lists that are lexed, and that are drawn. */
export const MAX_MARKERS = 64;
export const MAX_DEPTH = 32;
/** Elements drawn for one side. */
export const MAX_ELEMENTS = 50_000;
/** Pictures of one side. */
export const MAX_PICTURES = 200;

export const TOO_MUCH =
  "Too long or too complex to show rendered. Code shows all of it.";

/**
 * Whether this is too much to lex and draw. What it lets through and is still
 * slow to lex, `lex.ts` stops.
 * The cells of its tables are taken from `room`, which texts that are drawn
 * together share.
 */
export function tooMuch(text: string, room = { cells: MAX_CELLS }): boolean {
  if (text.length > MAX_CHARS) return true;
  const lines = text.split(/\r\n?|\n/);
  // Stops at the first thing that is not a quote or list marker.
  const marker = /[ \t]*(?:>|(?:[-+*]|\d{1,9}[.)])(?=[ \t]))/y;
  let columns = 0;
  for (const line of lines) {
    marker.lastIndex = 0;
    let depth = 0;
    let end = 0;
    while (depth <= MAX_MARKERS && marker.test(line)) {
      depth++;
      end = marker.lastIndex;
    }
    if (depth > MAX_MARKERS) return true;
    // A list item indented very far is a very deep list.
    if (depth > 0 && line.search(/[^ \t]/) > 2 * MAX_MARKERS) return true;
    const rest = line.slice(end).replace(/^[\s>]+/, "");
    // A table's delimiter row says how wide every row of it is.
    if (rest.includes("-") && rest.includes("|") && /^[|:\s-]+$/.test(rest)) {
      const cells = rest.trim().replace(/^\||\|$/g, "");
      columns = Math.max(columns, cells.split("|").length);
    }
  }
  const cells = columns * lines.length;
  if (cells > room.cells) return true;
  room.cells -= cells;
  return false;
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
  ensp: "\u2002",
  emsp: "\u2003",
  thinsp: "\u2009",
  shy: "\u00ad",
  copy: "©",
  reg: "®",
  trade: "™",
  deg: "°",
  plusmn: "±",
  times: "×",
  divide: "÷",
  micro: "µ",
  middot: "·",
  bull: "•",
  hellip: "…",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  sbquo: "‚",
  ldquo: "“",
  rdquo: "”",
  bdquo: "„",
  laquo: "«",
  raquo: "»",
  larr: "←",
  uarr: "↑",
  rarr: "→",
  darr: "↓",
  harr: "↔",
  rArr: "⇒",
  le: "≤",
  ge: "≥",
  ne: "≠",
  asymp: "≈",
  infin: "∞",
  sect: "§",
  para: "¶",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  frac12: "½",
  frac14: "¼",
  frac34: "¾",
  check: "✓",
  cross: "✗",
  star: "☆",
  hearts: "♥",
};

/** The character references of Markdown's text; an unknown one stays. */
export function decodeEntities(text: string): string {
  return text.replace(
    /&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/g,
    (whole, name: string) => {
      if (name[0] !== "#") {
        return Object.hasOwn(NAMED, name) ? (NAMED[name] as string) : whole;
      }
      const code =
        name[1] === "x" || name[1] === "X"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      const valid =
        code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
      return valid ? String.fromCodePoint(code) : "\ufffd";
    },
  );
}

/** Raw HTML without its comments. An unclosed one is left as it is. */
export function dropComments(html: string): string {
  let kept = "";
  let at = 0;
  for (;;) {
    const open = html.indexOf("<!--", at);
    const close = open < 0 ? -1 : html.indexOf("-->", open + 2);
    if (close < 0) return kept + html.slice(at);
    kept += html.slice(at, open);
    at = close + 3;
  }
}

/**
 * Without its first line break and those at its end. A loop: the pattern `\n+$`
 * takes quadratic time on many line breaks that are not at the end.
 */
export function trimBreaks(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === "\n") end--;
  return text.slice(text.startsWith("\n") ? 1 : 0, end);
}

/** Raw HTML as it is shown: its text in pieces, with a line break between. */
export function htmlPieces(html: string): string[] {
  return dropComments(html).split(/<br[ \t\r\n]*\/?>/i);
}

/** A heading's anchor, as GitHub makes it, not yet told apart from others. */
export function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, "")
    .replace(/ /g, "-");
}

/** Gives the headings of one document different anchors. */
export function createSlugger(): (text: string) => string {
  const used = new Map<string, number>();
  return (text) => {
    const base = slug(text);
    let made = base;
    let n = used.get(base) ?? 0;
    while (used.has(made)) made = `${base}-${++n}`;
    used.set(base, n);
    used.set(made, used.get(made) ?? 0);
    return made;
  };
}

export type Target =
  /** Opens outside Branchpeek, on a click. */
  | { kind: "external"; url: string; web: boolean }
  /** A heading of the same document. */
  | { kind: "anchor"; name: string }
  /** A path from the repository's root. */
  | { kind: "path"; path: string }
  /** Another scheme, another host, or out of the repository. */
  | { kind: "none" };

const NONE: Target = { kind: "none" };

const unescaped = (part: string): string => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

/**
 * What a reference of the document at `from` points to. `href` has its
 * character references decoded already.
 */
export function classify(href: string, from: string): Target {
  // A browser drops some of these, and would then read another address.
  if (/\p{Cc}/u.test(href)) return NONE;
  const text = href.trim();
  if (text === "") return NONE;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(text)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (!["http", "https", "mailto"].includes(scheme)) return NONE;
    try {
      const url = new URL(text).href;
      return { kind: "external", url, web: scheme !== "mailto" };
    } catch {
      return NONE;
    }
  }
  // To a browser a backslash is a slash, and two of them name a host.
  if (/^[/\\]{2}/.test(text)) return NONE;
  if (text.startsWith("#")) {
    return { kind: "anchor", name: unescaped(text.slice(1)).toLowerCase() };
  }
  const bare = text.split(/[?#]/, 1)[0] as string;
  if (bare === "") return NONE;
  const made = bare.startsWith("/") ? [] : from.split("/").slice(0, -1);
  let file = false;
  for (const raw of bare.split("/")) {
    const part = unescaped(raw);
    file = false;
    if (part === "" || part === ".") continue;
    if (part.includes("/")) return NONE;
    if (part === "..") {
      if (made.pop() === undefined) return NONE;
      continue;
    }
    made.push(part);
    file = true;
  }
  // One that ends in a folder names no file.
  return file ? { kind: "path", path: made.join("/") } : NONE;
}

/** The number of each file that one side of the comparison has, by its path. */
export function sideFiles(
  files: readonly Entry[],
  side: "old" | "new",
): Map<string, number> {
  const made = new Map<string, number>();
  files.forEach((entry, number) => {
    if (side === "old") {
      if (entry.state !== "new") {
        made.set(entry.oldPath ?? entry.path, number);
      }
    } else if (entry.state !== "deleted") made.set(entry.path, number);
  });
  return made;
}

/**
 * The listed file a link leads to: of the document's own side, or one deleted
 * since.
 */
export function linkedFile(
  files: readonly Entry[],
  listed: ReadonlyMap<string, number>,
  path: string,
): number | null {
  const found = listed.get(path);
  if (found !== undefined) return found;
  const other = files.findIndex((entry) => entry.path === path);
  return other < 0 ? null : other;
}

/** The names of the pictures the server sends the bytes of. */
export const PICTURE_NAME = /\.(png|jpe?g|gif|webp|avif|ico|svg)$/i;

const short = (text: string) =>
  text.length > 200 ? `${text.slice(0, 200)}…` : text;

/**
 * The listed file to draw for a picture's reference, or what to say in its
 * place. `listed` is `sideFiles` of the document's own side.
 */
export function pictureTarget(
  href: string,
  from: string,
  files: readonly Entry[],
  listed: ReadonlyMap<string, number>,
): { number: number } | { instead: string } {
  const target = classify(href, from);
  if (target.kind !== "path") {
    return { instead: `Picture not loaded: ${short(href)}` };
  }
  const number = listed.get(target.path);
  const entry = number === undefined ? undefined : files[number];
  const shown = short(target.path);
  if (number === undefined || !entry) {
    return { instead: `Picture not in the list: ${shown}` };
  }
  if (entry.symlink || entry.submodule || !PICTURE_NAME.test(target.path)) {
    return { instead: `Not a picture: ${shown}` };
  }
  return { number };
}
