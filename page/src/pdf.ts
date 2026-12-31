// One side of a PDF, in a sandboxed frame of its own that fills the side. The
// frame draws and scrolls it; the page fetches its bytes and hands them over.

import { ANSWER_TIME, BUSY_WAIT, Failure } from "./api.ts";
import { beginDrawing } from "./drawing-note.ts";
import { parseError } from "./model.ts";
import {
  BROKEN_PDF,
  FIRST_REPLY,
  type FromFrame,
  LOADING,
  LOCKED,
  type Place,
  readFromPdf,
  SLOW_PDF,
  type Spot,
  TOO_LARGE_PDF,
  type ToFrame,
} from "./pdf-rules.ts";
import { press } from "./renderers/html.ts";

/** What hears each frame. A frame that is gone takes its entry with it. */
const frames = new WeakMap<object, (message: FromFrame) => void>();
addEventListener("message", (event) => {
  const hear = event.source && frames.get(event.source);
  const message = hear ? readFromPdf(event.data) : null;
  if (message) hear?.(message);
});

/** The bytes at `route`, or the sentence that says why there are none. */
async function getBytes(
  route: string,
  signal: AbortSignal,
): Promise<ArrayBuffer | string> {
  for (let busy = false; ; busy = true) {
    const limit = AbortSignal.timeout(ANSWER_TIME);
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(route, {
        signal: AbortSignal.any([signal, limit]),
      });
      if (response.ok) return await response.arrayBuffer();
      // Not a PDF by its bytes.
      if (response.status === 404) return BROKEN_PDF;
      body = await response.json();
    } catch {
      if (signal.aborted) throw signal.reason;
      throw new Failure(
        "unreachable",
        "The PDF did not arrive. Reload to try again.",
      );
    }
    if ((body as { error?: unknown } | null)?.error === "too_large") {
      return TOO_LARGE_PDF;
    }
    const error = parseError(body);
    if (error.error !== "busy" || busy) {
      throw new Failure(error.error, error.message);
    }
    await new Promise((resolve) => setTimeout(resolve, BUSY_WAIT));
    if (signal.aborted) throw signal.reason;
  }
}

async function digest(bytes: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return new Uint8Array(hash).join(",");
}

/**
 * A node to show, and what fills it once it is on the page. To the Rendered
 * view it is a sheet: its `scrollTop` and `scrollLeft` are those of the frame,
 * and it says `scroll` when the frame has scrolled.
 */
export function pdfView(title: string): {
  node: HTMLElement;
  load(route: string, signal: AbortSignal): Promise<void>;
} {
  const sheet = document.createElement("div");
  sheet.className = "sheet pdf";
  // It follows the other side by itself: see `rendered-view.ts`.
  sheet.dataset.linked = "";
  let at: Place = { top: 0, left: 0 };
  let frame: HTMLIFrameElement | null = null;
  /** The bytes that the frame shows. */
  let shown = "";

  const send = (message: ToFrame, transfer: Transferable[] = []) =>
    frame?.contentWindow?.postMessage(message, "*", transfer);
  // The other side's place, from its lead. Sent on as it came.
  // Kept until this side leads, for a frame that is still loading.
  let followed: Spot | null = null;
  const pass = () => {
    if (followed) send({ type: "follow", ...followed });
  };
  sheet.addEventListener("follow", (event) => {
    const { detail } = event as CustomEvent<Spot>;
    followed = { page: detail.page, at: detail.at };
    pass();
  });
  for (const side of ["top", "left"] as const) {
    Object.defineProperty(sheet, side === "top" ? "scrollTop" : "scrollLeft", {
      get: () => at[side],
      set: (value: number) => {
        at = { ...at, [side]: value };
        send({ type: "scroll", ...at });
      },
    });
  }

  const say = (text: string) => {
    const made = document.createElement("p");
    made.textContent = text;
    frame?.remove();
    frame = null;
    shown = "";
    sheet.replaceChildren(made);
  };

  /** Resolves with the frame's first reply, or null after the time limit. */
  const open = (bytes: ArrayBuffer, signal: AbortSignal) => {
    const made = document.createElement("iframe");
    // Scripts only: never the page's own origin.
    made.setAttribute("sandbox", "allow-scripts");
    made.title = title;
    frame?.remove();
    frame = made;
    const first = new Promise<FromFrame | null>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
      };
      const stop = () => {
        done();
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        done();
        resolve(null);
      }, FIRST_REPLY);
      signal.addEventListener("abort", stop, { once: true });
      made.addEventListener(
        "load",
        () => {
          const from = made.contentWindow as Window;
          frames.set(from, (message) => {
            if (message.type === "scroll") {
              at = { top: message.top, left: message.left };
              sheet.dispatchEvent(new Event("scroll"));
              if (message.lead !== null) {
                followed = null;
                sheet.dispatchEvent(
                  new CustomEvent("lead", { detail: message.lead }),
                );
              }
            } else if (message.type === "key") {
              press(sheet, message.key);
            } else {
              done();
              resolve(message);
            }
          });
          send({ type: "open", bytes, scroll: at }, [bytes]);
          pass();
        },
        { once: true },
      );
    });
    made.src = "/pdf";
    sheet.replaceChildren(made);
    return first;
  };

  return {
    node: sheet,
    async load(route, signal) {
      if (!frame) {
        const waiting = document.createElement("p");
        waiting.textContent = LOADING;
        sheet.replaceChildren(waiting);
      }
      const bytes = await getBytes(route, signal);
      if (typeof bytes === "string") return say(bytes);
      const hash = await digest(bytes);
      if (signal.aborted) throw signal.reason;
      // A drawing that was kept, of the same file: it stays as it is.
      if (hash === shown) return;
      shown = "";
      const done = beginDrawing();
      try {
        const reply = await open(bytes, signal);
        if (reply?.type === "ok") shown = hash;
        else if (reply?.type === "failed") {
          say(reply.locked ? LOCKED : BROKEN_PDF);
        } else say(SLOW_PDF);
      } finally {
        done();
      }
    },
  };
}
