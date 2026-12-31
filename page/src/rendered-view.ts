// The Rendered view: a box for each side, filled by the renderer of the file's
// kind. Nothing is put on the page before every side is ready.

import { watchDiagrams } from "./diagram.ts";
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
import { drawDiagram } from "./renderers/diagram.ts";
import { drawHtml } from "./renderers/html.ts";
import { drawMarkdown } from "./renderers/markdown.ts";
import { drawNotebook } from "./renderers/notebook.ts";
import { drawPdf } from "./renderers/pdf.ts";
import { drawPicture } from "./renderers/picture.ts";
import { drawTable } from "./renderers/table.ts";

/** What is drawn first, and what is filled in once it is on the page. */
export type Drawn =
  | Node
  | {
      node: Node;
      /**
       * Run after the node is shown, and again with the newer list when the
       * drawing is kept. It throws the loader's `Failure`.
       */
      load(chosen: Chosen, signal: AbortSignal): Promise<void>;
    };

/**
 * Draws one side of a file. `chosen` holds the list's number and its entries,
 * for what a document refers to. It throws the loader's `Failure`.
 */
export type Renderer = (input: {
  side: Side;
  chosen: Chosen;
  versions: Versions;
  signal: AbortSignal;
  /** Chooses another file of the list, by its number. */
  open(number: number): void;
}) => Promise<Drawn>;

const RENDERERS: Record<Kind, Renderer> = {
  picture: drawPicture,
  table: drawTable,
  markdown: drawMarkdown,
  diagram: drawDiagram,
  html: drawHtml,
  pdf: drawPdf,
  notebook: drawNotebook,
};

export type Drawing = {
  boxes: {
    side: Side;
    box: HTMLElement;
    load?: Extract<Drawn, { load: unknown }>["load"];
  }[];
  /** What it was drawn from, to tell whether a new reading changes anything. */
  of: string;
  versions: Versions;
};

/** A part of a side that scrolls by itself. Without one, the area scrolls. */
const sheetOf = (box: HTMLElement) => box.querySelector<HTMLElement>(".sheet");

export type Position = { top: number; left: number };

export function setUpRenderedView(
  area: HTMLElement,
  open: (number: number) => void,
) {
  let drawn: Drawing | null = null;
  // Ends the drawing of the diagrams that are on the page.
  let unwatch = () => {};
  // Where `restore` put the view, until the person moves it.
  let restored: (() => void) | null = null;
  for (const type of ["wheel", "pointerdown", "keydown", "touchstart"]) {
    area.addEventListener(
      type,
      () => {
        restored = null;
      },
      { passive: true },
    );
  }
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
  // A side that follows by itself leads when its frame moves: the other
  // sides are told to follow, and the one that led is left alone. A side that
  // is not shown leads nothing: its frame's place was dropped while it was
  // hidden, and that landing is not the reader.
  area.addEventListener(
    "lead",
    (event) => {
      const { detail } = event as CustomEvent;
      const from = event.target;
      const led = boxes().find(({ box }) => sheetOf(box) === from);
      if (led?.box.hidden) return;
      for (const { box } of boxes()) {
        const sheet = sheetOf(box);
        if (sheet && sheet !== from) {
          sheet.dispatchEvent(new CustomEvent("follow", { detail }));
        }
      }
    },
    true,
  );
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
          const drew = await render({ side, chosen, versions, signal, open });
          if (drew instanceof Node) {
            box.append(drew);
            return { side, box };
          }
          box.append(drew.node);
          return { side, box, load: drew.load };
        }),
      );
      return { boxes: made, of, versions };
    },
    /**
     * Fills in what a shown drawing leaves for later, and then puts the view
     * back where `restore` had it, unless the person has moved it.
     */
    async load(
      made: Drawing,
      chosen: Chosen,
      signal: AbortSignal,
    ): Promise<void> {
      await Promise.all(made.boxes.map(({ load }) => load?.(chosen, signal)));
      if (!signal.aborted && made === drawn) restored?.();
      restored = null;
    },
    /** Puts a drawing in. `restore` then scrolls it, once it is laid out. */
    show(made: Drawing): void {
      restored = null;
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
      unwatch();
      area.replaceChildren(...made.boxes.map(({ box }) => box));
      unwatch = watchDiagrams(area);
    },
    /**
     * Comes back to where the drawing before was, or with none, `top` pixels
     * down. A drawing that stayed is left alone.
     */
    restore(made: Drawing, fresh: boolean, top: number): void {
      if (!fresh && !kept) return;
      const before = kept;
      restored = () => {
        area.scrollTop = before?.area ?? top;
        for (const { side, box } of made.boxes) {
          move(box, before?.sides.get(side) ?? { top, left: 0 });
        }
      };
      restored();
    },
    /** Where the first side shown is, if it scrolls by itself. */
    position: (): Position | null =>
      boxes()
        .map(position)
        .find((at) => at !== null) ?? null,
    scrollTo(to: Position): void {
      for (const { box } of boxes()) {
        const sheet = sheetOf(box);
        // A linked side follows the other by itself, and holds its own place.
        if (sheet?.hasAttribute("data-linked")) continue;
        move(box, to);
      }
    },
    clear(): void {
      drawn = null;
      kept = null;
      unwatch();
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
