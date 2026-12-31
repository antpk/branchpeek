// One side of a picture: an image element, and its size. An SVG is only ever
// an image here, which runs nothing and loads nothing.

import { loadPicture } from "../loader.ts";
import {
  BROKEN_PICTURE,
  bytesRoute,
  LARGE_PICTURE,
  pictureFacts,
  pictureSide,
  sidePath,
  svgHasSize,
} from "../rendered.ts";
import type { Renderer } from "../rendered-view.ts";

function paragraph(className: string, text: string): HTMLParagraphElement {
  const made = document.createElement("p");
  made.className = className;
  made.textContent = text;
  return made;
}

export const drawPicture: Renderer = async ({
  side,
  chosen,
  versions,
  signal,
}) => {
  const path = sidePath(chosen.entry, side);
  const found = pictureSide(path, versions[side]);
  if ("sentence" in found) return paragraph("rendered-note", found.sentence);
  const image = await loadPicture(
    bytesRoute(chosen.snapshot, chosen.number, side),
    signal,
  );
  if (typeof image === "string") {
    return paragraph(
      "rendered-note",
      image === "too_large" ? LARGE_PICTURE : BROKEN_PICTURE,
    );
  }
  // Decoded before it is put in, so that a swap does not flicker.
  await image.decode().catch(() => {});
  const { naturalWidth: width, naturalHeight: height } = image;
  // A browser may make up a size for an SVG that has none.
  const sized =
    width > 0 && height > 0 && (found.svg === null || svgHasSize(found.svg));
  image.alt = `The ${side} version of ${path}`;
  if (!sized) image.className = "unsized";
  const figure = document.createElement("div");
  figure.className = "picture";
  figure.append(
    image,
    paragraph(
      "picture-facts",
      pictureFacts(sized ? { width, height } : null, found.size),
    ),
  );
  return figure;
};
