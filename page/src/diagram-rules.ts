// The pure rules of drawing Mermaid: what is small enough to draw, what a
// frame may answer, and what is said instead. Used by the page and the frame.

/** A longer source is not drawn. */
export const MAX_TEXT = 20_000;
export const MAX_EDGES = 300;
/** Statements: lines, and what a `;` or `&` separates. */
const MAX_STATEMENTS = 600;
/** A mind map's layout takes much longer for each. */
const MAX_MINDMAP = 200;
/** Cells that a block diagram's `space:N`, `:N` and `columns N` may add up to. */
const MAX_CELLS = 999;
/** A longer unbroken run of letters is slow to wrap. */
const MAX_WORD = 2000;
/** Diagrams drawn for one side. */
export const MAX_DIAGRAMS = 20;
export const DRAW_TIME = 8000;
const MIN_HEIGHT = 20;
/** Also in the frame's style, in scripts/diagram.ts. */
export const MAX_HEIGHT = 4000;

export const TOO_LARGE = "This diagram is too large to draw.";
export const FAILED = "This diagram could not be drawn.";
export const TOO_SLOW = "Drawing this diagram took too long.";
export const TOO_MANY = `Only the first ${MAX_DIAGRAMS} diagrams of a side are drawn.`;

/**
 * The line that names the diagram's type: the first that is not blank, a `%%`
 * comment or directive, or front matter. Front matter and directives are found
 * as Mermaid finds them.
 */
function header(source: string): string {
  const rest = source
    .replace(/^([^\S\n\r]*[\n\r])+/, "")
    .replace(/^([^\S\n\r]*)-{3}\s*[\n\r](.*?)[\n\r]\1-{3}\s*[\n\r]+/s, "")
    .replace(/%%\{[\s\S]*?\}%%/g, "");
  const lines = rest.split(/[\n\r]/).map((line) => line.trim());
  return lines.find((line) => line && !line.startsWith("%%")) ?? "";
}

/**
 * Keeps the worst drawing to about two seconds, as measured. The frame may run
 * in the page's own process, where no time limit can stop it.
 */
export function tooLarge(source: string): boolean {
  if (source.length > MAX_TEXT) return true;
  const type = header(source);
  if (type.startsWith("block") && tooBig(source)) return true;
  const most = type.startsWith("mindmap") ? MAX_MINDMAP : MAX_STATEMENTS;
  const statements = source.split(/[\n\r;&]+/).length;
  return statements > most || new RegExp(`\\S{${MAX_WORD + 1}}`).test(source);
}

/**
 * A block diagram draws every cell a number asks for, and puts any count of
 * blocks on one line. So its words are counted, labels aside, and its numbers
 * added up.
 */
function tooBig(source: string): boolean {
  const bare = source.replace(/"[^"]*"/g, '""');
  if (bare.split(/[\s\])}]+/).length > MAX_STATEMENTS) return true;
  let cells = 0;
  for (const [, count] of bare.matchAll(/(?::|\bcolumns)\s*(\d+)/g)) {
    cells += Number(count);
  }
  return cells > MAX_CELLS;
}

export type Reply = { height: number } | "failed";

/** What a frame said, or null for anything but the two things it may say. */
export function readReply(data: unknown): Reply | null {
  if (typeof data !== "object" || data === null) return null;
  const { state, height } = data as Record<string, unknown>;
  const keys = Object.keys(data).length;
  if (state === "failed" && keys === 1) return "failed";
  if (state !== "ok" || keys !== 2) return null;
  if (typeof height !== "number" || !Number.isFinite(height)) return null;
  return {
    height: Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, Math.ceil(height))),
  };
}
