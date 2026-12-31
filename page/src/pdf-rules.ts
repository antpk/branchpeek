// The pure rules of showing a PDF: what a side and the Code view say, the
// messages between the page and the frame, and which pages are drawn. Used by
// the page and the frame.

import { isPageKey } from "./html-rules.ts";
import type { Version, Versions } from "./model.ts";
import { shortCommit } from "./view.ts";

/** Pages listed; the rest of a longer file are left out. */
export const MAX_PAGES = 2000;
/** Pixels of one page's canvas, however large the page says it is. */
export const MAX_PIXELS = 4_000_000;
const MAX_EDGE = 8192;
/** Canvases kept when out of view, and drawn at once at the most. */
const KEEP = 8;
const MOST = 24;
/** How long the frame has to say what it was given, in milliseconds. */
export const FIRST_REPLY = 20_000;

export const LOADING = "Loading the PDF…";
export const TOO_LARGE_PDF =
  "Too large to show: the limit for a PDF is 20 MiB.";
export const LOCKED = "This PDF needs a password, so it is not shown.";
export const BROKEN_PDF =
  "This cannot be shown as a PDF: the file is broken or cannot be read.";
export const SLOW_PDF = "This PDF took too long to open, so it is not shown.";
export const MISSING_FONTS =
  "Some text in this PDF needs font files that Branchpeek does not include, so it may be missing or wrong.";
export const PAGE_FAILED = "This page could not be drawn.";
export const WHY_RENDERED =
  "A PDF has no code to read, so it opens as Rendered.";

export const pageCount = (pages: number) =>
  `${pages} ${pages === 1 ? "page" : "pages"}` +
  (pages > MAX_PAGES ? `. Only the first ${MAX_PAGES} are shown.` : "");

/** Why a side has no PDF to fetch, or null: then its bytes are asked for. */
export function pdfSentence(version: Version): string | null {
  switch (version.type) {
    case "missing":
      return "Not there on this side.";
    case "symlink":
      return `A symbolic link to ${version.target}, not a PDF.`;
    case "submodule":
      return version.commit === null
        ? "A submodule, not a PDF."
        : `A submodule at commit ${shortCommit(version.commit)}, not a PDF.`;
    case "text":
      return version.text === "" ? "Empty file." : null;
    default:
      return null;
  }
}

/** The versions as the Code view takes them: a PDF is a binary file there. */
export function codeVersions({ old, new: after }: Versions): Versions {
  const binary = (version: Version): Version => {
    if (version.type === "text") {
      const size = new TextEncoder().encode(version.text).length;
      return { type: "binary", size };
    }
    return version.type === "not_utf8" || version.type === "too_large"
      ? { type: "binary", size: version.size }
      : version;
  };
  return { old: binary(old), new: binary(after) };
}

/**
 * Whether a file that pdf.js asked for means that text cannot be drawn: a
 * character map. Without a standard font, the browser's own stands in.
 */
export const losesText = (kind: string) => kind === "cMapUrl";

export type Place = { top: number; left: number };
export type ToFrame =
  | { type: "open"; bytes: ArrayBuffer; scroll: Place }
  | ({ type: "scroll" } & Place);
export type FromFrame =
  | { type: "ok" }
  | { type: "failed"; locked: boolean }
  | ({ type: "scroll" } & Place)
  | { type: "key"; key: string };

type Fields = Record<string, unknown>;
const fields = (data: unknown): Fields =>
  typeof data === "object" && data !== null ? (data as Fields) : {};

function place(data: unknown): Place | null {
  const { top, left } = fields(data);
  return Number.isFinite(top) && Number.isFinite(left)
    ? { top: top as number, left: left as number }
    : null;
}

export function readToFrame(data: unknown): ToFrame | null {
  const { type, bytes, scroll } = fields(data);
  if (type === "open") {
    const at = place(scroll);
    return bytes instanceof ArrayBuffer && at
      ? { type, bytes, scroll: at }
      : null;
  }
  const at = type === "scroll" ? place(data) : null;
  return at ? { type: "scroll", ...at } : null;
}

/** What a frame said, or null for anything it may not say. */
export function readFromPdf(data: unknown): FromFrame | null {
  const { type, locked, key } = fields(data);
  if (type === "ok") return { type };
  if (type === "failed") return { type, locked: locked === true };
  if (type === "key") {
    return typeof key === "string" && isPageKey(key) ? { type, key } : null;
  }
  const at = type === "scroll" ? place(data) : null;
  return at ? { type: "scroll", ...at } : null;
}

/** The scale to draw a page at, to fill `width` pixels of the screen. */
export function canvasScale(
  page: { width: number; height: number },
  width: number,
): number {
  return Math.min(
    width / page.width,
    Math.sqrt(MAX_PIXELS / (page.width * page.height)),
    MAX_EDGE / Math.max(page.width, page.height),
  );
}

/** The pages to have drawn: those near the view, the nearest to `at` first. */
export function toDraw(near: Iterable<number>, at: number): number[] {
  return [...near]
    .sort((a, b) => Math.abs(a - at) - Math.abs(b - at) || a - b)
    .slice(0, MOST);
}

/** The drawn pages to let go: those farthest from `at` that are not wanted. */
export function toRelease(
  drawn: Iterable<number>,
  wanted: readonly number[],
  at: number,
): number[] {
  const all = [...drawn];
  return all
    .filter((page) => !wanted.includes(page))
    .sort((a, b) => Math.abs(b - at) - Math.abs(a - at))
    .slice(0, Math.max(0, all.length - KEEP));
}
