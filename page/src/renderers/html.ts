// One side of an HTML file, drawn with its scripts off in a frame that fills
// the side. Its styles, pictures and fonts are those of the same side.

import { failureOf, getVersions } from "../api.ts";
import { drawFrame, type Framed } from "../html-frame.ts";
import { resolveResources, type Source } from "../html-resources.ts";
import type { Want } from "../html-rules.ts";
import { loadBytes } from "../loader.ts";
import { classify, linkedFile, sideFiles } from "../markdown-rules.ts";
import type { Chosen } from "../pane.ts";
import { bytesRoute, type Side, sidePath, textSide } from "../rendered.ts";
import type { Renderer } from "../rendered-view.ts";

const LEFT_OUT =
  "Some of the files this page names were left out: together they are too many or too large.";
/** Failures that say nothing about one file but about the whole view. */
const WHOLE = ["aborted", "stale", "unreachable", "gone", "repository", "busy"];

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag);
  if (className) made.className = className;
  if (text) made.textContent = text;
  return made;
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function sourceOf(chosen: Chosen, side: Side, signal: AbortSignal): Source {
  /** A file that cannot be read is left out; a failure of all is thrown. */
  const or = async <T>(read: () => Promise<T>): Promise<T | null> => {
    try {
      return await read();
    } catch (error) {
      if (signal.aborted || WHOLE.includes(failureOf(error).kind)) throw error;
      return null;
    }
  };
  return {
    text: (number) =>
      or(async () => {
        const versions = await getVersions(chosen.snapshot, number, signal);
        const version = versions[side];
        return version.type === "text" ? version.text : null;
      }),
    bytes: (number) =>
      or(async () => {
        const route = bytesRoute(chosen.snapshot, number, side);
        const blob = await loadBytes(route, signal);
        return blob && { url: await dataUrl(blob), size: blob.size };
      }),
  };
}

/** Does in the page what the key does there. */
export function press(from: HTMLElement, key: string): void {
  // The list of keys closes by Escape, which the frame would otherwise get.
  if (key === "?") from.closest<HTMLElement>("#rendered")?.focus();
  from.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

export const drawHtml: Renderer = async ({ side, chosen, versions, open }) => {
  const found = textSide(versions[side], "a page");
  if ("sentence" in found) return make("p", "rendered-note", found.sentence);
  const from = sidePath(chosen.entry, side);
  let current = chosen;

  const node = document.createDocumentFragment();
  const bar = make("div", "html-bar");
  bar.setAttribute("role", "status");
  const left = make("p", "html-left", LEFT_OUT);
  left.hidden = true;
  const sheet = make("div", "sheet html-sheet");
  // It follows the other side by itself: see `rendered-view.ts`.
  sheet.dataset.linked = "";
  node.append(bar, left, sheet);

  // The view keeps a drawing's place by its sheet's scroll position. Here it
  // is the frame that scrolls, and says where it is.
  const at = { top: 0, left: 0 };
  Object.defineProperties(sheet, {
    scrollTop: {
      get: () => at.top,
      set: (top: number) => {
        at.top = top;
      },
    },
    scrollLeft: {
      get: () => at.left,
      set: (left: number) => {
        at.left = left;
      },
    },
  });

  const tell = (...parts: Node[]) => {
    const dismiss = make("button", "", "Dismiss");
    dismiss.type = "button";
    dismiss.addEventListener("click", () => {
      bar.closest<HTMLElement>("#rendered")?.focus();
      bar.replaceChildren();
    });
    bar.replaceChildren(...parts, dismiss);
  };
  const follow = (href: string) => {
    const target = classify(href, from);
    if (target.kind === "external") {
      // Shown in full, and opened only by the person's own click.
      const link = make("a", "", target.url);
      link.href = target.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.referrerPolicy = "no-referrer";
      tell(link);
      return;
    }
    if (target.kind === "path") {
      const listed = sideFiles(current.files, side);
      const number = linkedFile(current.files, listed, target.path);
      if (number !== null) {
        open(number);
        return;
      }
    }
    const shown = href.length > 200 ? `${href.slice(0, 200)}…` : href;
    tell(make("span", "", `This link leads to no listed file: ${shown}`));
  };

  let drawn: Framed | null = null;
  let failed = false;

  // The other side's share, from its lead. Sent on as it came; a PDF lead is
  // a page and a place, and this file's is a number: the wrong kind is ignored.
  // Kept until this side leads, for a frame that is still being drawn.
  let followed: number | null = null;
  const pass = () => {
    if (followed === null) return;
    drawn?.frame.contentWindow?.postMessage(
      { type: "follow", share: followed },
      "*",
    );
  };
  sheet.addEventListener("follow", (event) => {
    const { detail } = event as CustomEvent;
    if (typeof detail !== "number") return;
    followed = detail;
    pass();
  });

  return {
    node,
    async load(newer, signal) {
      current = newer;
      if (failed) return;
      const resources = (want: Want) =>
        resolveResources(
          want,
          from,
          sideFiles(newer.files, side),
          sourceOf(newer, side, signal),
        );
      // A kept drawing: its own text is the same, but not what it names may be.
      if (drawn) {
        const { have } = await resources(drawn.want);
        if (signal.aborted || JSON.stringify(have) === drawn.sent) return;
        drawn.frame.remove();
        drawn = null;
      }
      const made = await drawFrame(
        sheet,
        {
          html: found.text.replace(/^\uFEFF/, ""),
          mode: "page",
          title: `The ${side} version of ${from}`,
          scroll: { ...at },
          resources,
          link: follow,
          key: (key) => press(sheet, key),
          scrolled: ({ top, left, lead }) => {
            Object.assign(at, { top, left });
            sheet.dispatchEvent(new Event("scroll"));
            if (lead !== null) {
              followed = null;
              sheet.dispatchEvent(new CustomEvent("lead", { detail: lead }));
            }
          },
        },
        signal,
      );
      if (typeof made === "string") {
        failed = true;
        left.hidden = true;
        sheet.replaceChildren(make("p", "rendered-note", made));
      } else {
        drawn = made;
        left.hidden = !made.leftOut;
        pass();
      }
    },
  };
};
