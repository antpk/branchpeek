// The pure rules of drawing a notebook: its limits, how large a picture is
// drawn, and how a span of terminal text is coloured. No DOM here.

import type { AnsiSpan } from "./ansi.ts";
import type { PictureType } from "./notebook.ts";

/** HTML outputs of one side that get a frame. */
export const MAX_FRAMES = 20;
/** Pictures of one side that are drawn. */
export const MAX_OUTPUT_PICTURES = 100;
/** Pixels of one picture as it is saved: more is not decoded. */
export const MAX_DECODED = 32_000_000;
/** The longest side of a canvas, and the pixels of all of one side's. */
export const MAX_CANVAS_SIDE = 2048;
export const MAX_CANVAS_PIXELS = 24_000_000;
/** Coloured spans of one side; text past them is plain. */
export const MAX_SIDE_SPANS = 20_000;

export const TOO_MANY_FRAMES = `This output is not shown: one side draws at most ${MAX_FRAMES} outputs made of HTML.`;
export const TOO_MANY_PICTURES =
  "This picture is not shown: there are too many on this side.";
export const HUGE_PICTURE = "This picture is too large to show.";
export const MARKDOWN_AS_TEXT =
  "Some text cells are too long or too complex to show rendered, so they are shown as written.";

export type Size = { width: number; height: number };

/**
 * The pixels a GIF needs: its screen, or more where a frame reaches further.
 * Null if its blocks cannot all be read.
 */
function gifSize(bytes: Uint8Array, view: DataView): Size | null {
  let width = view.getUint16(6, true);
  let height = view.getUint16(8, true);
  /** The bytes of a colour table that these flags announce. */
  const table = (flags: number) => (flags & 0x80 ? 6 << (flags & 7) : 0);
  /** Past the data's sub-blocks, which end with an empty one. */
  const past = (at: number) => {
    let next = at;
    for (let size = view.getUint8(next); size; size = view.getUint8(next)) {
      next += size + 1;
    }
    return next + 1;
  };
  let at = 13 + table(view.getUint8(10));
  while (at < bytes.length) {
    const block = bytes[at];
    if (block === 0x3b) break;
    if (block === 0x21) at = past(at + 2);
    else if (block === 0x2c) {
      const left = view.getUint16(at + 1, true);
      const top = view.getUint16(at + 3, true);
      width = Math.max(width, left + view.getUint16(at + 5, true));
      height = Math.max(height, top + view.getUint16(at + 7, true));
      // Its descriptor, its own table and the code size come first.
      at = past(at + 11 + table(view.getUint8(at + 9)));
    } else return null;
  }
  // A table or a block that the file ends inside.
  if (at > bytes.length) return null;
  return width > 0 && height > 0 ? { width, height } : null;
}

/** The pixels a picture says it has, from its first bytes, or null. */
export function pictureSize(bytes: Uint8Array, type: PictureType): Size | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const made = (width: number, height: number) =>
    width > 0 && height > 0 ? { width, height } : null;
  const mark = (at: number, text: string) =>
    [...text].every((char, i) => bytes[at + i] === char.charCodeAt(0));
  try {
    if (type === "image/png") {
      // The header comes first; an animation's frames lie within its size.
      return mark(1, "PNG") && mark(12, "IHDR")
        ? made(view.getUint32(16), view.getUint32(20))
        : null;
    }
    if (type === "image/gif") {
      return mark(0, "GIF8") ? gifSize(bytes, view) : null;
    }
    if (type === "image/webp") {
      if (!mark(0, "RIFF") || !mark(8, "WEBP")) return null;
      const three = (at: number) =>
        view.getUint16(at, true) + view.getUint8(at + 2) * 65536;
      if (mark(12, "VP8X")) return made(three(24) + 1, three(27) + 1);
      if (mark(12, "VP8L")) {
        const bits = view.getUint32(21, true);
        return made((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
      }
      return mark(12, "VP8 ")
        ? made(
            view.getUint16(26, true) & 0x3fff,
            view.getUint16(28, true) & 0x3fff,
          )
        : null;
    }
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
    // The segments of a JPEG up to its data, with one that starts the frame.
    // Whatever a decoder might read otherwise than here is refused.
    let found: Size | null = null;
    for (let at = 2; at < bytes.length; ) {
      if (bytes[at] !== 0xff) return null;
      const code = view.getUint8(at + 1);
      if (code === 0xff) {
        at++;
      } else if (code === 0x01 || (code >= 0xd0 && code <= 0xd7)) {
        // A marker alone, with no length after it.
        at += 2;
      } else if (code === 0xda) {
        return found;
      } else if (code === 0x00 || code === 0xd8 || code === 0xd9) {
        // No marker, another start, or the end.
        return null;
      } else {
        const length = view.getUint16(at + 2);
        // It counts itself.
        if (length < 2) return null;
        if (
          code >= 0xc0 &&
          code <= 0xcf &&
          code !== 0xc4 &&
          code !== 0xc8 &&
          code !== 0xcc
        ) {
          if (found) return null;
          found = made(view.getUint16(at + 7), view.getUint16(at + 5));
          if (!found) return null;
        }
        at += 2 + length;
      }
    }
    return found;
  } catch {
    // It ends too soon.
    return null;
  }
}

/** The size a picture is drawn at: its own, or made to fit a canvas. */
export function canvasSize({ width, height }: Size): Size {
  const scale = Math.min(1, MAX_CANVAS_SIDE / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export type SpanStyle = {
  classes: string[];
  color: string | null;
  background: string | null;
};

/**
 * How a span is drawn. The 16 named colours are classes, which the style sheet
 * gives a light and a dark value. A colour by numbers is mixed towards the
 * text's colour, so that it can be read on either; on a background of its own
 * it stays as it is.
 */
export function ansiStyle({ fg, bg, bold }: AnsiSpan): SpanStyle {
  const classes = bold ? ["ansi-bold"] : [];
  let color: string | null = null;
  let background: string | null = null;
  if (bg?.startsWith("rgb(")) {
    background = bg;
    if (fg === null) {
      const [r = 0, g = 0, b = 0] = bg.slice(4, -1).split(",").map(Number);
      color = 0.299 * r + 0.587 * g + 0.114 * b > 140 ? "black" : "white";
    }
  } else if (bg) classes.push(bg.replace("ansi-", "ansi-bg-"));
  if (fg?.startsWith("rgb(")) {
    color = bg ? fg : `color-mix(in srgb, ${fg} 70%, CanvasText)`;
  } else if (fg) classes.push(fg);
  return { classes, color, background };
}
