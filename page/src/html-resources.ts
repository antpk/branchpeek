// What a drawn HTML file names: its references are resolved against the file
// list of its own side, and CSS is rewritten so that it names nothing else.
// Both are hostile input. Pure: the files are read by whoever calls.

import type { Have, Want } from "./html-rules.ts";
import { isData } from "./html-rules.ts";
import { classify, PICTURE_NAME } from "./markdown-rules.ts";

/** Files of one side, and their bytes or characters in all. */
export const MAX_FILES = 200;
export const MAX_BYTES = 8 * 1024 * 1024;
/**
 * Characters put into the file in all. One file can be named many times, and
 * a stylesheet that imports itself twice doubles at every level.
 */
export const MAX_INSERTED = 32 * 1024 * 1024;
export const MAX_IMPORT_DEPTH = 3;
/**
 * References of CSS followed, and characters of it searched for them, in all:
 * a sheet imported many times is searched each time.
 */
export const MAX_REFERENCES = 20_000;
export const MAX_SCANNED = 8 * 1024 * 1024;

const FONT_NAME = /\.(woff2?|ttf|otf)$/i;
/** In place of a reference that is not followed: it loads nothing. */
const NOTHING = 'url("data:,")';

/** A `url()` of CSS, or an `@import` statement, which has a `condition`. */
export type Reference = {
  start: number;
  end: number;
  href: string;
  condition?: string;
};

// Comments and strings are matched so that nothing is found inside them.
const TOKEN =
  /\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"?|'(?:\\[\s\S]|[^'\\\n])*'?|\\[\s\S]|@import(?![-\w])|(?<![-\w])url\(|[;{}]/gi;
// What follows `url(`. Nothing in it can match the same text in two ways.
const ARGUMENT =
  /\s*(?:(?:"((?:\\[\s\S]|[^"\\\n])*)"|'((?:\\[\s\S]|[^'\\\n])*)'|((?:\\[\s\S]|[^"'()\\\s])+))\s*)?\)/y;
// Its comment cannot run past its own end, or many would take for ever.
const IMPORTED =
  /(?:\s|\/\*[^*]*\*+(?:[^/*][^*]*\*+)*\/)*(?:"((?:\\[\s\S]|[^"\\\n])*)"|'((?:\\[\s\S]|[^'\\\n])*)'|(url\())/iy;

function unescapeCss(text: string): string {
  return text.replace(
    /\\(?:([0-9a-f]{1,6})\s?|(\r\n|[\n\f\r])|([\s\S]))/gi,
    (_, hex: string | undefined, _break, other: string | undefined) => {
      if (hex === undefined) return other ?? "";
      const code = Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "\ufffd";
    },
  );
}

/** The references of CSS text, in order. */
export function cssReferences(css: string): Reference[] {
  const found: Reference[] = [];
  const at = (pattern: RegExp, index: number) => {
    pattern.lastIndex = index;
    return pattern.exec(css);
  };
  const token = new RegExp(TOKEN);
  /** An `@import` whose end is still to come. */
  let open: { start: number; href: string; from: number } | null = null;
  const finish = (end: number, to: number) => {
    if (!open) return;
    const { start, href, from } = open;
    const condition = css
      .slice(from, to)
      // To the end, or each that never closes is searched to the end.
      .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ");
    found.push({ start, end, href, condition: condition.trim() });
    open = null;
  };
  for (let match = token.exec(css); match; match = token.exec(css)) {
    const [word] = match;
    const lower = word.toLowerCase();
    if (lower === ";") finish(token.lastIndex, match.index);
    // Not a statement after all.
    else if (lower === "{" || lower === "}") open = null;
    else if (lower === "@import" && !open) {
      const imported = at(IMPORTED, token.lastIndex);
      if (!imported) continue;
      let href = imported[1] ?? imported[2];
      let end = IMPORTED.lastIndex;
      if (imported[3]) {
        const argument = at(ARGUMENT, end);
        if (!argument) continue;
        href = argument[1] ?? argument[2] ?? argument[3] ?? "";
        end = ARGUMENT.lastIndex;
      }
      open = { start: match.index, href: unescapeCss(href ?? ""), from: end };
      token.lastIndex = end;
    } else if (lower === "url(" && !open) {
      const argument = at(ARGUMENT, token.lastIndex);
      if (!argument) continue;
      const href = argument[1] ?? argument[2] ?? argument[3] ?? "";
      token.lastIndex = ARGUMENT.lastIndex;
      found.push({
        start: match.index,
        end: token.lastIndex,
        href: unescapeCss(href),
      });
    }
  }
  finish(css.length, css.length);
  return found;
}

/** Reads the listed files of one side. */
export type Source = {
  /** A file's text, or null where this side has none to read. */
  text(number: number): Promise<string | null>;
  /** A picture or a font as a `data:` URL, or null where none is served. */
  bytes(number: number): Promise<{ url: string; size: number } | null>;
};

/**
 * The answer to what a frame asks of the file at `from`. `listed` is
 * `sideFiles` of the file's own side. `leftOut` says that a limit was reached.
 */
export async function resolveResources(
  want: Want,
  from: string,
  listed: ReadonlyMap<string, number>,
  source: Source,
): Promise<{ have: Have; leftOut: boolean }> {
  let leftOut = false;
  let used = 0;
  let inserted = 0;
  let references = 0;
  let scanned = 0;
  const texts = new Map<number, string | null>();
  const urls = new Map<number, string | null>();

  /** Reads a listed file once, within the limits. */
  const load = async <T>(
    kept: Map<number, T | null>,
    number: number,
    read: () => Promise<T | null>,
    size: (value: T) => number,
  ): Promise<T | null> => {
    const known = kept.get(number);
    if (known !== undefined) return known;
    if (texts.size + urls.size >= MAX_FILES) {
      leftOut = true;
      return null;
    }
    let value = await read();
    if (value !== null) {
      if (used + size(value) > MAX_BYTES) {
        leftOut = true;
        value = null;
      } else used += size(value);
    }
    kept.set(number, value);
    return value;
  };

  const fits = (text: string) => {
    if (inserted + text.length > MAX_INSERTED) {
      leftOut = true;
      return false;
    }
    inserted += text.length;
    return true;
  };

  const target = (href: string, base: string) => {
    const found = classify(href, base);
    if (found.kind !== "path") return null;
    const number = listed.get(found.path);
    return number === undefined ? null : { path: found.path, number };
  };

  /** The `data:` URL of a picture or a font that `base` names. */
  const asset = async (href: string, base: string) => {
    const found = target(href, base);
    if (!found) return null;
    const { path, number } = found;
    if (!PICTURE_NAME.test(path) && !FONT_NAME.test(path)) return null;
    let size = 0;
    const url = await load(
      urls,
      number,
      async () => {
        const read = await source.bytes(number);
        size = read?.size ?? 0;
        return read?.url ?? null;
      },
      () => size,
    );
    return url !== null && fits(url) ? url : null;
  };

  /** The text of a stylesheet that `base` names, rewritten. */
  const sheet = async (
    href: string,
    base: string,
    depth: number,
  ): Promise<string | null> => {
    const found = target(href, base);
    if (!found) return null;
    const { path, number } = found;
    const text = await load(
      texts,
      number,
      () => source.text(number),
      (value) => value.length,
    );
    if (text === null || !fits(text)) return null;
    return rewrite(text.replace(/^\uFEFF/, ""), path, depth);
  };

  const rewrite = async (
    css: string,
    base: string,
    depth: number,
  ): Promise<string> => {
    // Not searched, so not kept either: it could name anything.
    if (scanned + css.length > MAX_SCANNED) {
      leftOut = true;
      return "";
    }
    scanned += css.length;
    const pieces: string[] = [];
    let at = 0;
    for (const { start, end, href, condition } of cssReferences(css)) {
      pieces.push(css.slice(at, start));
      at = end;
      if (++references > MAX_REFERENCES) {
        leftOut = true;
        if (condition === undefined) pieces.push(NOTHING);
      } else if (condition === undefined) {
        // A browser reads an address without the spaces around it.
        const address = href.trim();
        if (isData(address) || address.startsWith("#")) {
          pieces.push(css.slice(start, end));
          continue;
        }
        const url = await asset(address, base);
        const hash = address.indexOf("#");
        // A part of an SVG; the characters that could end the string go.
        const part =
          hash < 0 ? "" : address.slice(hash).replace(/["\\\n\r]/g, "");
        pieces.push(url === null ? NOTHING : `url("${url}${part}")`);
      } else if (!/supports\(/i.test(condition)) {
        if (depth >= MAX_IMPORT_DEPTH) {
          if (target(href, base)) leftOut = true;
          continue;
        }
        const inner = await sheet(href, base, depth + 1);
        if (inner === null) continue;
        const layer = /^layer(?![-\w])(?:\(([^()]*)\))?/i.exec(condition);
        const media = condition.slice(layer?.[0].length ?? 0).trim();
        let made = media ? `@media ${media}{\n${inner}\n}` : inner;
        if (layer) made = `@layer ${layer[1] ?? ""}{\n${made}\n}`;
        pieces.push(made);
      }
    }
    pieces.push(css.slice(at));
    return pieces.join("");
  };

  // One at a time, so that what a limit leaves out is always the same.
  const have: Have = { type: "have", sheets: [], pictures: [], styles: [] };
  for (const { id, href } of want.sheets) {
    have.sheets.push({ id, css: await sheet(href, from, 0) });
  }
  for (const { id, text } of want.styles) {
    have.styles.push({ id, text: await rewrite(text, from, 0) });
  }
  for (const { id, href } of want.pictures) {
    have.pictures.push({ id, url: await asset(href, from) });
  }
  return { have, leftOut };
}
