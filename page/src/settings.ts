// What is remembered between visits, and the panel's width rules. Pure.

import { VIEW_CHOICES, type ViewChoice } from "./changes.ts";

export type Settings = {
  /** Null until the person has chosen a width. */
  width: number | null;
  hidden: boolean;
  changesOnly: boolean;
  view: ViewChoice;
  /** Wrap long lines. Null until chosen: then only one column wraps. */
  wrap: boolean | null;
  /** Show a file rendered, where it can be, and not as code. */
  rendered: boolean;
};

export const SETTINGS_KEY = "branchpeek.panel";
export const MIN_WIDTH = 160;
/** Below this window width the panel starts narrower. */
const NARROW = 800;

/** Reads what was stored. Anything missing or unexpected gets its default. */
export function parseSettings(text: string | null): Settings {
  let found: Record<string, unknown> = {};
  try {
    const value: unknown = JSON.parse(text ?? "{}");
    if (typeof value === "object" && value !== null) {
      found = value as Record<string, unknown>;
    }
  } catch {
    // Garbage: the defaults.
  }
  const { width, hidden, changesOnly, view, wrap, rendered } = found;
  return {
    width: typeof width === "number" && Number.isFinite(width) ? width : null,
    hidden: hidden === true,
    changesOnly: changesOnly === true,
    view: VIEW_CHOICES.find((choice) => choice === view) ?? "auto",
    wrap: typeof wrap === "boolean" ? wrap : null,
    rendered: rendered === true,
  };
}

/** The widest the panel may be: the other side keeps room to be read. */
export function maxWidth(windowWidth: number): number {
  return Math.max(MIN_WIDTH, Math.floor(windowWidth * 0.7));
}

export function clampWidth(width: number, windowWidth: number): number {
  return Math.round(
    Math.min(Math.max(width, MIN_WIDTH), maxWidth(windowWidth)),
  );
}

export function startWidth(stored: number | null, windowWidth: number): number {
  const narrow = windowWidth < NARROW;
  let width = stored ?? (narrow ? 230 : 320);
  if (narrow) width = Math.min(width, 260);
  return clampWidth(width, windowWidth);
}
