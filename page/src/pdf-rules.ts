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
/** A place within the pages: an integer page, and a share of that page. */
export type Spot = { page: number; at: number };
export type ToFrame =
  | { type: "open"; bytes: ArrayBuffer; scroll: Place }
  | ({ type: "scroll" } & Place)
  | ({ type: "follow" } & Spot);
export type FromFrame =
  | { type: "ok" }
  | { type: "failed"; locked: boolean }
  | ({ type: "scroll" } & Place & { lead: Spot | null })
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

function spot(data: unknown): Spot | null {
  const { page, at } = fields(data);
  return typeof page === "number" &&
    Number.isInteger(page) &&
    page >= 0 &&
    page < MAX_PAGES &&
    typeof at === "number" &&
    Number.isFinite(at) &&
    at >= 0 &&
    at <= 1
    ? { page, at }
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
  if (type === "follow") {
    const where = spot(data);
    return where ? { type, ...where } : null;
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
  if (!at) return null;
  const { lead } = fields(data);
  if (lead === undefined || lead === null) {
    return { type: "scroll", ...at, lead: null };
  }
  const where = spot(lead);
  return where ? { type: "scroll", ...at, lead: where } : null;
}

/**
 * Where `top` pixels down the pages are: the last page that begins at or
 * before that place, and the share of it. `box` is asked only O(log n) times.
 */
export function spotOf(
  top: number,
  count: number,
  box: (index: number) => { top: number; height: number },
): Spot {
  if (top <= 0 || count <= 0) return { page: 0, at: 0 };
  let low = 0;
  let high = count - 1;
  let found = -1;
  let where: { top: number; height: number } | null = null;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const shape = box(middle);
    if (shape.top <= top) {
      found = middle;
      where = shape;
      low = middle + 1;
    } else {
      high = middle - 1;
    }
  }
  if (where === null) return { page: 0, at: 0 };
  if (where.height <= 0) return { page: found, at: 0 };
  return {
    page: found,
    at: Math.min(1, Math.max(0, (top - where.top) / where.height)),
  };
}

/**
 * Where `spot` is in pixels. A spot past the last page is the far end: the
 * shorter side rests there while the other goes on.
 */
export function topOf(
  spot: Spot,
  count: number,
  box: (index: number) => { top: number; height: number },
): number {
  if (spot.page === 0 && spot.at === 0) return 0;
  if (spot.page >= count) return Number.MAX_SAFE_INTEGER;
  const { top, height } = box(spot.page);
  return top + spot.at * height;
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
