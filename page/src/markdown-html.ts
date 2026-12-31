// Splits the raw HTML of one Markdown file into pieces the Markdown view can
// draw. The file is hostile input: the scan is linear, comments go, and a tag
// is only looked into when its name is on the list. br, hr, img and source
// hold nothing; `/>` ends them and is ignored on every other element. No DOM
// here.

import { decodeEntities, dropComments } from "./markdown-rules.ts";

export type Piece =
  /** Plain text between tags; its references are not decoded here. */
  | { kind: "text"; value: string }
  /** An allowed opening tag, holding only the attributes it may hold. */
  | { kind: "open"; name: string; attrs: Record<string, string>; raw: string }
  /** A closing tag of an allowed element. */
  | { kind: "close"; name: string; raw: string }
  /** Text that must stay visible exactly as it is written. */
  | { kind: "literal"; value: string };

/** The elements that may be drawn; every other name stays text. */
const ALLOWED = new Set([
  "p",
  "div",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "br",
  "hr",
  "a",
  "img",
  "picture",
  "source",
  "details",
  "summary",
  "sub",
  "sup",
  "kbd",
  "b",
  "strong",
  "i",
  "em",
  "del",
  "s",
  "code",
  "blockquote",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
]);

/**
 * These hold their text exactly as it is written. From an opening tag up to
 * and including its closing tag, one piece of text that is never looked into.
 */
const RAW = new Set([
  "script",
  "style",
  "textarea",
  "title",
  "pre",
  "xmp",
  "noscript",
  "iframe",
  "template",
  "svg",
  "math",
  "form",
  "select",
  "plaintext",
  "object",
]);

const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);

const isSpace = (c: string) =>
  c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";

const isLetter = (c: string | undefined) =>
  c !== undefined && ((c >= "a" && c <= "z") || (c >= "A" && c <= "Z"));

/** A name character: a letter, a digit, or a dash. */
const isNameChar = (c: string) =>
  isLetter(c) || (c >= "0" && c <= "9") || c === "-";

const size = /^\d{1,4}%?$/;
const address = /^[^\s,]+$/;
const schemes = new Set([
  "(prefers-color-scheme: dark)",
  "(prefers-color-scheme: light)",
]);

/** What one attribute must decode to, or `null` when it is dropped. */
type Kept = (value: string) => string | null;

const keep: Kept = (value) => value;
const align: Kept = (value) => {
  const text = value.toLowerCase();
  return text === "left" || text === "center" || text === "right" ? text : null;
};
const sized: Kept = (value) => (size.test(value) ? value : null);
const media: Kept = (value) => (schemes.has(value) ? value : null);
const single: Kept = (value) => (address.test(value) ? value : null);
const opened: Kept = (value) => (value === "" ? "" : null);

/** The attributes each element may hold, by name. Every other goes. */
const ATTRS: Record<string, Record<string, Kept>> = {
  a: { href: keep, title: keep },
  details: { open: opened },
  img: {
    align,
    alt: keep,
    height: sized,
    src: keep,
    title: keep,
    width: sized,
  },
  source: { media, srcset: single },
  table: { align, height: sized, width: sized },
  td: { align, height: sized, width: sized },
  th: { align, height: sized, width: sized },
  tr: { align },
};
for (const name of ["p", "div", ...HEADINGS]) {
  ATTRS[name] = { align };
}

interface Tag {
  /** The index just past what the tag took. */
  end: number;
  /** What it became: a piece, or nothing when the tag is dropped. */
  piece?: Piece;
  /** Set when what was consumed is plain text, a malformed tag. */
  text?: string;
}

/**
 * One closing tag: `</name >`. `at` is at its `<`. A closing tag of a name
 * that is not allowed is a literal; one that is not well formed is text.
 */
function closeTag(src: string, at: number): Tag | null {
  const first: string | undefined = src[at + 2];
  if (!isLetter(first)) return null;
  let end = at + 2;
  const start = end;
  while (end < src.length && isNameChar(src[end])) end++;
  const name = src.slice(start, end).toLowerCase();
  while (end < src.length && isSpace(src[end])) end++;
  if (src[end] !== ">") return { end, text: src.slice(at, end) };
  end++;
  const raw = src.slice(at, end);
  return ALLOWED.has(name)
    ? { end, piece: { kind: "close", name, raw } }
    : { end, piece: { kind: "literal", value: raw } };
}

/**
 * One opening tag: its name, its allowed attributes, and for a raw-content
 * element everything up to its closing tag. `at` is at its `<`.
 */
function openTag(src: string, at: number): Tag {
  let end = at + 1;
  const start = end;
  while (end < src.length && isNameChar(src[end])) end++;
  const name = src.slice(start, end).toLowerCase();
  const attrs: Record<string, string> = {};
  const rules = ATTRS[name] ?? {};
  const seen = new Set<string>();

  for (;;) {
    while (end < src.length && isSpace(src[end])) end++;
    if (end >= src.length) return { end, text: src.slice(at, end) };
    const c = src[end];
    if (c === ">") {
      end++;
      break;
    }
    if (c === "/") {
      // `/>` closes a tag; on any other element it is ignored.
      if (src[end + 1] === ">") {
        end += 2;
        break;
      }
      end++;
      continue;
    }
    if (c === "<") return { end, text: src.slice(at, end) };
    if (c === '"') {
      // A quote where a name should be: malformed, and never a tag.
      return { end: end + 1, text: src.slice(at, end + 1) };
    }
    const attrStart = end;
    while (
      end < src.length &&
      !isSpace(src[end]) &&
      src[end] !== ">" &&
      src[end] !== "/" &&
      src[end] !== "=" &&
      src[end] !== "<" &&
      src[end] !== '"'
    ) {
      end++;
    }
    const attr = src.slice(attrStart, end).toLowerCase();
    while (end < src.length && isSpace(src[end])) end++;
    let value = "";
    if (src[end] === "=") {
      end++;
      while (end < src.length && isSpace(src[end])) end++;
      const quote = src[end];
      if (quote === '"' || quote === "'") {
        end++;
        const valueStart = end;
        while (end < src.length && src[end] !== quote) end++;
        if (end >= src.length) {
          // An unterminated value takes the rest of the file as text.
          return { end: src.length, text: src.slice(at) };
        }
        value = decodeEntities(src.slice(valueStart, end));
        end++;
      } else if (end < src.length && src[end] !== "<") {
        const valueStart = end;
        while (end < src.length && !isSpace(src[end]) && src[end] !== ">")
          end++;
        value = decodeEntities(src.slice(valueStart, end));
      }
    }
    // The first occurrence of a name wins. Only the listed names are ever
    // looked at or set, so one such as `__proto__` finds no rule and goes.
    if (!seen.has(attr)) {
      seen.add(attr);
      const held = Object.hasOwn(rules, attr) ? rules[attr] : undefined;
      if (held !== undefined) {
        const kept = held(value);
        if (kept !== null) attrs[attr] = kept;
      }
    }
    if (end >= src.length) return { end, text: src.slice(at, end) };
  }

  const raw = src.slice(at, end);
  if (RAW.has(name)) {
    // From here to its closing tag the element is one piece of text.
    const close = closeOf(src, name, end);
    if (close < 0) {
      return {
        end: src.length,
        piece: { kind: "literal", value: src.slice(at) },
      };
    }
    return {
      end: close,
      piece: { kind: "literal", value: src.slice(at, close) },
    };
  }
  if (!ALLOWED.has(name))
    return { end, piece: { kind: "literal", value: raw } };
  if (
    name === "source" &&
    (attrs.media === undefined || attrs.srcset === undefined)
  ) {
    // Only the two colour schemes, each with one address, are kept.
    return { end };
  }
  return { end, piece: { kind: "open", name, attrs, raw } };
}

/**
 * The index just past the next `</name >`, whatever its case, or `-1`. The
 * scan only ever steps one character past each `<` it checks, so it is
 * linear on any input.
 */
function closeOf(src: string, name: string, from: number): number {
  let at = from;
  for (;;) {
    const lt = src.indexOf("<", at);
    if (lt < 0) return -1;
    if (src[lt + 1] !== "/") {
      at = lt + 1;
      continue;
    }
    let end = lt + 2;
    let matched = 0;
    while (
      matched < name.length &&
      end < src.length &&
      src[end].toLowerCase() === name[matched]
    ) {
      end++;
      matched++;
    }
    if (matched === name.length) {
      let after = end;
      while (after < src.length && isSpace(src[after])) after++;
      if (src[after] === ">") return after + 1;
    }
    at = lt + 1;
  }
}

/** The tag at `<`, or `null` when what follows is not a tag at all. */
function parseTag(src: string, at: number): Tag | null {
  const c: string | undefined = src[at + 1];
  if (c === "/") return closeTag(src, at);
  if (isLetter(c)) return openTag(src, at);
  return null;
}

/**
 * The raw HTML of one file in pieces: allowed tags, text between them, and
 * everything else as text that stays visible. Adjacent text is merged.
 */
export function htmlTokens(html: string): Piece[] {
  const src = dropComments(html);
  const out: Piece[] = [];
  let text = "";
  const addText = (value: string) => {
    text += value;
  };
  const flush = () => {
    if (text !== "") {
      out.push({ kind: "text", value: text });
      text = "";
    }
  };
  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    if (lt < 0) break;
    addText(src.slice(i, lt));
    const tag = parseTag(src, lt);
    if (tag === null) {
      addText("<");
      i = lt + 1;
      continue;
    }
    if (tag.text !== undefined) addText(tag.text);
    else if (tag.piece !== undefined) {
      flush();
      out.push(tag.piece);
    }
    i = tag.end;
  }
  if (i < src.length) addText(src.slice(i));
  flush();
  return out;
}
