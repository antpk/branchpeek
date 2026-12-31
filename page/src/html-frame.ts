// Draws HTML from a file in a sandboxed frame of its own, and hears what the
// frame says. See page/html/main.ts for the other side of the messages.

import { DRAW_TIME } from "./diagram-rules.ts";
import { beginDrawing } from "./drawing-note.ts";
import {
  type FromFrame,
  type Have,
  type Mode,
  type Place,
  readFromFrame,
  type Want,
} from "./html-rules.ts";
import { createQueue } from "./queue.ts";

/** A frame's scroll report: where it is, and the share it leads with. */
type Scrolled = Place & { lead: number | null };

export const PAGE_TOO_SLOW =
  "Drawing this took too long and was stopped. Code shows it.";
export const PAGE_FAILED = "This could not be drawn. Code shows it.";

export type Framing = {
  html: string;
  /** "page" fills its room and scrolls itself; "fit" is as high as it is. */
  mode: Mode;
  title: string;
  /** Where to start, in "page" mode. */
  scroll: Place;
  /** What the file names. It may throw the loader's `Failure`. */
  resources(want: Want): Promise<{ have: Have; leftOut: boolean }>;
  link(href: string): void;
  key(key: string): void;
  scrolled(to: Scrolled): void;
};

/** A drawn frame, what it asked for, and the answer it was given. */
export type Framed = {
  frame: HTMLIFrameElement;
  want: Want;
  sent: string;
  leftOut: boolean;
};

const dark = matchMedia("(prefers-color-scheme: dark)");

/** Each frame's window, and who hears it. A frame that is gone is forgotten. */
const heard = new WeakMap<object, (message: FromFrame) => void>();
addEventListener("message", (event) => {
  const hear = event.source && heard.get(event.source);
  const message = hear ? readFromFrame(event.data) : null;
  if (message) hear?.(message);
});

/** The "fit" frames that are up: they are told of a new colour scheme. */
const fitted = new Set<HTMLIFrameElement>();
dark.addEventListener("change", () => {
  for (const frame of fitted) {
    if (!frame.isConnected) fitted.delete(frame);
    else {
      frame.contentWindow?.postMessage(
        { type: "theme", dark: dark.matches },
        "*",
      );
    }
  }
});

/** One "fit" frame is drawn at a time. */
const fitting = createQueue(1);

/** Resolves once `holder` is within a screen of what is in view. */
function near(holder: Element, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      observer.disconnect();
      reject(signal.reason);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        signal.removeEventListener("abort", stop);
        resolve();
      },
      { root: holder.closest("#rendered"), rootMargin: "100% 0px" },
    );
    signal.throwIfAborted();
    signal.addEventListener("abort", stop, { once: true });
    observer.observe(holder);
  });
}

/**
 * Puts a frame into `holder`, which is on the page, and draws in it. Returns
 * the frame, or the sentence to show where it did not draw. A "fit" frame is
 * only made once it is near what is in view.
 */
export async function drawFrame(
  holder: HTMLElement,
  framing: Framing,
  signal: AbortSignal,
): Promise<Framed | string> {
  if (framing.mode === "page") return draw(holder, framing, signal);
  await near(holder, signal);
  return fitting(() => draw(holder, framing, signal), signal);
}

function draw(
  holder: HTMLElement,
  framing: Framing,
  signal: AbortSignal,
): Promise<Framed | string> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const frame = document.createElement("iframe");
    // Scripts only: never the page's own origin.
    frame.setAttribute("sandbox", "allow-scripts");
    frame.title = framing.title;
    // A reload after a file that froze the tab shows Code.
    const done = beginDrawing();
    let state: "asking" | "answering" | "answered" | "drawn" = "asking";
    let answer: Omit<Framed, "frame"> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      done();
    };
    const fail = (why: string) => {
      settle();
      frame.remove();
      resolve(why);
    };
    const giveUp = (reason: unknown) => {
      settle();
      frame.remove();
      reject(reason);
    };
    const stop = () => giveUp(signal.reason);
    // For the frame's own work, not for reading the files it names.
    const arm = () => {
      timer = setTimeout(() => fail(PAGE_TOO_SLOW), DRAW_TIME);
    };
    // The frame's origin is opaque and cannot be named.
    const post = (message: unknown) =>
      frame.contentWindow?.postMessage(message, "*");

    const hear = async (message: FromFrame) => {
      if (message.type === "want" && state === "asking") {
        state = "answering";
        clearTimeout(timer);
        try {
          const { have, leftOut } = await framing.resources(message);
          // `stop` has settled an aborted draw.
          if (signal.aborted) return;
          if (!frame.isConnected) return fail(PAGE_FAILED);
          answer = { want: message, sent: JSON.stringify(have), leftOut };
          state = "answered";
          arm();
          post(have);
        } catch (error) {
          giveUp(error);
        }
      } else if (message.type === "failed" && state !== "drawn") {
        fail(PAGE_FAILED);
      } else if (message.type === "ok") {
        if (framing.mode === "fit") frame.style.height = `${message.height}px`;
        if (state === "answered" && answer) {
          state = "drawn";
          settle();
          resolve({ frame, ...answer });
        }
      } else if (state !== "drawn") return;
      else if (message.type === "link") framing.link(message.href);
      else if (message.type === "key") framing.key(message.key);
      else if (message.type === "scroll") framing.scrolled(message);
    };

    signal.addEventListener("abort", stop, { once: true });
    frame.addEventListener(
      "load",
      () => {
        post({
          type: "draw",
          html: framing.html,
          mode: framing.mode,
          dark: dark.matches,
          scroll: framing.scroll,
        });
      },
      { once: true },
    );
    frame.src = "/html";
    arm();
    holder.append(frame);
    if (framing.mode === "fit") {
      for (const old of fitted) if (!old.isConnected) fitted.delete(old);
      fitted.add(frame);
    }
    if (frame.contentWindow) heard.set(frame.contentWindow, hear);
    else fail(PAGE_FAILED);
  });
}
