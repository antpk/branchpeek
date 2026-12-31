// The Rendered view: a box for each side, filled by the renderer of the file's
// kind. Nothing is put on the page before every side is ready.

import type { Versions } from "./model.ts";
import type { Chosen } from "./pane.ts";
import { type Kind, renderKind, type Side, sidesOf } from "./rendered.ts";
import { drawPicture } from "./renderers/picture.ts";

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

const RENDERERS: Record<Kind, Renderer> = { picture: drawPicture };

export type Drawing = { side: Side; box: HTMLElement }[];

export function setUpRenderedView(area: HTMLElement) {
  let drawn: Drawing = [];
  return {
    /** For a file that has a rendered view. */
    prepare(
      chosen: Chosen,
      versions: Versions,
      signal: AbortSignal,
    ): Promise<Drawing> {
      const render = RENDERERS[renderKind(chosen.entry.path) as Kind];
      return Promise.all(
        sidesOf(chosen.entry).map(async (side) => {
          const box = document.createElement("div");
          box.className = "rendered-side";
          box.append(await render({ side, chosen, versions, signal }));
          return { side, box };
        }),
      );
    },
    show(made: Drawing): void {
      drawn = made;
      area.replaceChildren(...made.map(({ box }) => box));
    },
    clear(): void {
      drawn = [];
      area.replaceChildren();
    },
    /** Every side that is drawn, shown or not. */
    sides: (): Side[] => drawn.map(({ side }) => side),
    /** Two columns, or only the side `one`. Returns the sides shown. */
    layout(split: boolean, one: Side): Side[] {
      const both = drawn.length === 2;
      area.classList.toggle("columns", both && split);
      return drawn.flatMap(({ side, box }) => {
        box.hidden = both && !split && side !== one;
        return box.hidden ? [] : [side];
      });
    },
  };
}
