// The Rendered view: a box for each side, filled by the renderer of the file's
// kind. Nothing is put on the page before every side is ready.

import type { Versions } from "./model.ts";
import type { Chosen } from "./pane.ts";
import {
  type Kind,
  renderKind,
  type Side,
  sameText,
  sidePath,
  sidesOf,
} from "./rendered.ts";
import { drawPicture } from "./renderers/picture.ts";
import { drawTable } from "./renderers/table.ts";

/**
 * Draws one side of a file. `chosen` holds the list's number and its entries,
 * for what a document refers to. It throws the loader's `Failure`.
 */
export type Renderer = (input: {
  side: Side;
  chosen: Chosen;
  versions: Versions;
  signal: AbortSignal;
}) => Promise<Node>;

const RENDERERS: Record<Kind, Renderer> = {
  picture: drawPicture,
  table: drawTable,
};

export type Drawing = {
  boxes: { side: Side; box: HTMLElement }[];
  /** What it was drawn from, to tell whether a new reading changes anything. */
  of: string;
  versions: Versions;
};

/** A part of a side that scrolls by itself. Without one, the area scrolls. */
const sheetOf = (box: HTMLElement) => box.querySelector<HTMLElement>(".sheet");

export type Position = { top: number; left: number };

export function setUpRenderedView(area: HTMLElement) {
  let drawn: Drawing | null = null;
  // Where the drawing before this one was scrolled.
  let kept: { area: number; sides: Map<Side, Position> } | null = null;
  const boxes = () => drawn?.boxes ?? [];
  const position = ({ box }: { box: HTMLElement }) => {
    const sheet = sheetOf(box);
    return sheet && !box.hidden
      ? { top: sheet.scrollTop, left: sheet.scrollLeft }
      : null;
  };
  const move = (box: HTMLElement, to: Position) => {
    const sheet = sheetOf(box);
    if (!sheet) return;
    sheet.scrollTop = to.top;
    sheet.scrollLeft = to.left;
  };
  return {
    /** For a file that has a rendered view. */
    async prepare(
      chosen: Chosen,
      versions: Versions,
      signal: AbortSignal,
    ): Promise<Drawing> {
      const { entry } = chosen;
      const sides = sidesOf(entry);
      const of = JSON.stringify(sides.map((side) => sidePath(entry, side)));
      // The same text: what is drawn stays, and every place in it.
      if (drawn?.of === of && sameText(drawn.versions, versions)) return drawn;
      const render = RENDERERS[renderKind(entry.path) as Kind];
      const made = await Promise.all(
        sides.map(async (side) => {
          const box = document.createElement("div");
          box.className = "rendered-side";
          box.append(await render({ side, chosen, versions, signal }));
          return { side, box };
        }),
      );
      return { boxes: made, of, versions };
    },
    /** Puts a drawing in. `restore` then scrolls it, once it is laid out. */
    show(made: Drawing): void {
      if (made === drawn) {
        kept = null;
        return;
      }
      kept = drawn && {
        area: area.scrollTop,
        sides: new Map(
          boxes().flatMap((one) => {
            const at = position(one);
            return at ? [[one.side, at]] : [];
          }),
        ),
      };
      drawn = made;
      area.replaceChildren(...made.boxes.map(({ box }) => box));
    },
    /**
     * Comes back to where the drawing before was, or with none, `top` pixels
     * down. A drawing that stayed is left alone.
     */
    restore(made: Drawing, fresh: boolean, top: number): void {
      if (!fresh && !kept) return;
      area.scrollTop = kept?.area ?? top;
      for (const { side, box } of made.boxes) {
        move(box, kept?.sides.get(side) ?? { top, left: 0 });
      }
    },
    /** Where the first side shown is, if it scrolls by itself. */
    position: (): Position | null =>
      boxes()
        .map(position)
        .find((at) => at !== null) ?? null,
    scrollTo(to: Position): void {
      for (const { box } of boxes()) move(box, to);
    },
    clear(): void {
      drawn = null;
      kept = null;
      area.replaceChildren();
    },
    /** Every side that is drawn, shown or not. */
    sides: (): Side[] => boxes().map(({ side }) => side),
    /** Two columns, or only the side `one`. Returns the sides shown. */
    layout(split: boolean, one: Side): Side[] {
      const both = boxes().length === 2;
      area.classList.toggle("columns", both && split);
      return boxes().flatMap(({ side, box }) => {
        box.hidden = both && !split && side !== one;
        return box.hidden ? [] : [side];
      });
    },
  };
}
