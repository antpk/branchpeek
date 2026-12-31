// Loads pictures and fonts from the server, few at a time: it answers only so
// many requests at once, and one view may ask for many.

import { ANSWER_TIME, BUSY_WAIT, Failure, whyNoPicture } from "./api.ts";
import { createQueue } from "./queue.ts";

const AT_ONCE = 2;
/** How often a busy server is asked again. */
const BUSY_TRIES = 3;

const queue = createQueue(AT_ONCE);

/** Null when the browser could not show what came, or nothing came. */
function attempt(
  url: string,
  signal: AbortSignal,
): Promise<HTMLImageElement | null> {
  const stopped = AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIME)]);
  return new Promise((resolve, reject) => {
    const image = new Image();
    const done = (finish: () => void) => {
      image.onload = image.onerror = null;
      stopped.removeEventListener("abort", stop);
      finish();
    };
    const stop = () =>
      done(() => {
        image.removeAttribute("src");
        reject(
          signal.aborted
            ? signal.reason
            : new Failure(
                "slow",
                "The server did not answer in time. Reload to try again.",
              ),
        );
      });
    image.onload = () => done(() => resolve(image));
    image.onerror = () => done(() => resolve(null));
    stopped.addEventListener("abort", stop);
    image.src = url;
  });
}

function pause(time: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, time);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * The picture at `url`, loaded, or why there is none to show. A `stale` answer
 * and a server that cannot be reached are thrown as a `Failure`.
 */
export function loadPicture(
  url: string,
  signal: AbortSignal,
): Promise<HTMLImageElement | "broken" | "too_large"> {
  return queue(async () => {
    for (let tries = 0; ; tries++) {
      const image = await attempt(url, signal);
      if (image) return image;
      // An image says nothing about why it failed: ask once.
      const why = await whyNoPicture(url, signal);
      if (why !== "busy") return why;
      if (tries === BUSY_TRIES) {
        throw new Failure(
          "busy",
          "The server is busy with other requests. Try again shortly.",
        );
      }
      await pause(BUSY_WAIT, signal);
    }
  }, signal);
}

/**
 * The bytes at `url`, or null where the server sends none. Throws as
 * `loadPicture` does.
 */
export function loadBytes(
  url: string,
  signal: AbortSignal,
): Promise<Blob | null> {
  return queue(async () => {
    for (let tries = 0; ; tries++) {
      try {
        const response = await fetch(url, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_TIME)]),
        });
        if (response.ok) return await response.blob();
        await response.body?.cancel();
      } catch {
        // Why is asked next.
      }
      if ((await whyNoPicture(url, signal)) !== "busy") return null;
      if (tries === BUSY_TRIES) {
        throw new Failure(
          "busy",
          "The server is busy with other requests. Try again shortly.",
        );
      }
      await pause(BUSY_WAIT, signal);
    }
  }, signal);
}
