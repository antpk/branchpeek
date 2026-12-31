// The rules of the Rendered view: which files have one, which sides it shows,
// what it says, and where a reload comes back to. Pure.

import { PICTURE_NAME } from "./markdown-rules.ts";
import type { Entry, Version, Versions } from "./model.ts";
import { byteSize, shortCommit } from "./view.ts";

export type Side = "old" | "new";
/** Each kind has one renderer module in renderers/. */
export type Kind =
  "picture" | "table" | "markdown" | "diagram" | "html" | "pdf" | "notebook";

const KINDS: [Kind, RegExp][] = [
  ["picture", PICTURE_NAME],
  ["table", /\.[ct]sv$/i],
  ["markdown", /\.(md|markdown)$/i],
  ["diagram", /\.(mmd|mermaid)$/i],
  ["html", /\.html?$/i],
  ["pdf", /\.pdf$/i],
  ["notebook", /\.ipynb$/i],
];

/** How a file of this name is rendered, or null: then it is only code. */
export function renderKind(path: string): Kind | null {
  return KINDS.find(([, name]) => name.test(path))?.[0] ?? null;
}

export function sidesOf(entry: Entry): Side[] {
  if (entry.state === "new") return ["new"];
  if (entry.state === "deleted") return ["old"];
  if (entry.state === "unchanged" && !entry.conflicted) return ["new"];
  return ["old", "new"];
}

export function sidePath(entry: Entry, side: Side): string {
  return side === "old" ? (entry.oldPath ?? entry.path) : entry.path;
}

export function bytesRoute(
  snapshot: number,
  number: number,
  side: Side,
): string {
  return `bytes/${snapshot}/${number}/${side}`;
}

/**
 * Whether two readings of a file are sure to draw the same. Only its text says
 * so: of bytes there is no more than a size.
 */
export function sameText(a: Versions, b: Versions): boolean {
  const same = (one: Version, other: Version) =>
    one.type !== "binary" &&
    one.type !== "not_utf8" &&
    Object.entries(one).join("\0") === Object.entries(other).join("\0");
  return same(a.old, b.old) && same(a.new, b.new);
}

export const SCRIPTS_OFF =
  "Scripts are off and nothing is loaded from the internet, so a page that is built by scripts can look empty.";

export const BROKEN_PICTURE =
  "This cannot be shown as a picture: the file does not hold one, or it is broken.";
export const LARGE_PICTURE = "Too large to show.";
export const PICTURE_REFUSED = {
  broken: BROKEN_PICTURE,
  too_large: LARGE_PICTURE,
};

/**
 * What to do with one side of a picture: say a sentence, or ask for its bytes.
 * `svg` is the text of an SVG, where there is one.
 */
export function pictureSide(
  path: string,
  version: Version,
): { sentence: string } | { size: number; svg: string | null } {
  const say = (sentence: string) => ({ sentence });
  switch (version.type) {
    case "missing":
      return say("Not there on this side.");
    case "symlink":
      return say(`A symbolic link to ${version.target}, not a picture.`);
    case "submodule":
      return say(
        version.commit === null
          ? "A submodule, not a picture."
          : `A submodule at commit ${shortCommit(version.commit)}, not a picture.`,
      );
    case "too_large":
      return say(
        `Too large to show: ${byteSize(version.size)}, and the limit is ${byteSize(version.limit)}.`,
      );
  }
  if (version.type === "text" && version.text === "") return say("Empty file.");
  if (renderKind(path) !== "picture") return say("Not a picture by its name.");
  if (version.type === "text") {
    return {
      size: new TextEncoder().encode(version.text).length,
      svg: /\.svg$/i.test(path) ? version.text : null,
    };
  }
  return { size: version.size, svg: null };
}

/** The text of one side of a file that is rendered from its text, or why not. */
export function textSide(
  version: Version,
  noun: string,
): { sentence: string } | { text: string } {
  const say = (sentence: string) => ({ sentence });
  switch (version.type) {
    case "missing":
      return say("Not there on this side.");
    case "symlink":
      return say(`A symbolic link to ${version.target}, not ${noun}.`);
    case "submodule":
      return say(
        version.commit === null
          ? `A submodule, not ${noun}.`
          : `A submodule at commit ${shortCommit(version.commit)}, not ${noun}.`,
      );
    case "too_large":
      return say(
        `Too large to show: ${byteSize(version.size)}, and the limit is ${byteSize(version.limit)}.`,
      );
    case "binary":
      return say(`Binary file of ${byteSize(version.size)}: not ${noun}.`);
    case "not_utf8":
      return say("Not UTF-8 text: not shown.");
    default:
      return version.text === "" || version.text === "\uFEFF"
        ? say("Empty file.")
        : { text: version.text };
  }
}

/** A width or height that does not depend on where the picture is put. */
const LENGTH =
  /^\s*\+?(\d*\.)?\d+(e[+-]?\d+)?(px|pt|pc|cm|mm|q|in|em|ex)?\s*$/i;

/**
 * Where the markup from `at` to the next first element ends: a comment, CDATA,
 * a processing instruction or a DOCTYPE. -1 when it has no end.
 */
function skip(text: string, at: number): number {
  for (const [open, close] of [
    ["<!--", "-->"],
    ["<![CDATA[", "]]>"],
    ["<?", "?>"],
  ] as const) {
    if (!text.startsWith(open, at)) continue;
    const end = text.indexOf(close, at + open.length);
    return end < 0 ? -1 : end + close.length;
  }
  // A DOCTYPE, whose own `>` is outside quotes, comments and its `[…]`.
  const part = /<!--[\s\S]*?(?:-->|$)|"[^"]*"|'[^']*'|[[\]>]/g;
  part.lastIndex = at + 2;
  let depth = 0;
  for (let found = part.exec(text); found; found = part.exec(text)) {
    if (found[0] === "[") depth++;
    else if (found[0] === "]") depth--;
    else if (found[0] === ">" && depth <= 0) return part.lastIndex;
  }
  return -1;
}

/**
 * The attributes of the first element, if that is an `svg`. One pass over the
 * text: a regular expression that searches for the tag is quadratic.
 */
function rootAttributes(text: string): Map<string, string> {
  const attributes = new Map<string, string>();
  let at = text.indexOf("<");
  while (at >= 0 && (text[at + 1] === "!" || text[at + 1] === "?")) {
    const end = skip(text, at);
    at = end < 0 ? -1 : text.indexOf("<", end);
  }
  const root = /<(?:[\w-]+:)?svg(?=[\s/>])/y;
  root.lastIndex = at;
  if (at < 0 || !root.test(text)) return attributes;
  const token = /"[^"]*"|'[^']*'|[^\s=/>"']+|\s+|./gy;
  token.lastIndex = root.lastIndex;
  let name = "";
  let equals = false;
  for (let found = token.exec(text); found; found = token.exec(text)) {
    const [word] = found;
    if (word === ">") return attributes;
    if (/^\s/.test(word)) continue;
    if (word === "=") equals = true;
    else {
      if (equals && /^["']/.test(word)) {
        attributes.set(name, word.slice(1, -1));
      }
      name = word;
      equals = false;
    }
  }
  // The tag never ends.
  return new Map();
}

/** Whether the outermost element of an SVG gives it a size of its own. */
export function svgHasSize(text: string): boolean {
  const attributes = rootAttributes(text);
  const fixed = (name: string) => {
    const found = attributes.get(name);
    return (
      found !== undefined && LENGTH.test(found) && Number.parseFloat(found) > 0
    );
  };
  return fixed("width") && fixed("height");
}

/** The words under a picture. Null dimensions: it has no size of its own. */
export function pictureFacts(
  pixels: { width: number; height: number } | null,
  size: number,
): string {
  const first = pixels
    ? `${pixels.width} × ${pixels.height} pixels`
    : "No fixed size";
  return `${first} · ${byteSize(size)}`;
}

/** What a full reload of the page comes back to. Never a file's contents. */
export type Place = {
  path: string;
  deleted: boolean;
  /** How far the Rendered view is scrolled, in pixels. */
  scroll: number;
  /** The side shown where there is room for one. */
  side: Side;
};

export function parsePlace(text: string | null): Place | null {
  try {
    const value = JSON.parse(text ?? "null") as Record<string, unknown> | null;
    if (typeof value?.path !== "string") return null;
    const { path, deleted, scroll, side } = value;
    return {
      path,
      deleted: deleted === true,
      scroll:
        typeof scroll === "number" && Number.isFinite(scroll) && scroll > 0
          ? scroll
          : 0,
      side: side === "old" ? "old" : "new",
    };
  } catch {
    return null;
  }
}
