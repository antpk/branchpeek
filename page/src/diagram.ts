// Draws the diagrams of the Rendered view, each in a sandboxed frame of its
// own: one at a time, and only those near what is in view. The source is shown
// until there is a drawing, and stays where there is none.

import {
  DRAW_TIME,
  FAILED,
  readReply,
  TOO_LARGE,
  TOO_SLOW,
  tooLarge,
} from "./diagram-rules.ts";
import { beginDrawing } from "./drawing-note.ts";

type Job = {
  holder: HTMLElement;
  source: string;
  title: string;
  /** Waiting to be drawn, or drawn again. */
  pending: boolean;
  near: boolean;
  /** The frame that is shown. */
  frame: HTMLIFrameElement | null;
};

const jobs = new WeakMap<Element, Job>();
/** How high each source came out, so that it takes its room at once. */
const heights = new Map<string, number>();

const dark = matchMedia("(prefers-color-scheme: dark)");

function sentence(job: Job, text: string): void {
  const said = job.holder.querySelector(".diagram-note");
  if (!text) said?.remove();
  else if (said) said.textContent = text;
  else {
    const made = document.createElement("p");
    made.className = "diagram-note";
    made.textContent = text;
    job.holder.prepend(made);
  }
}

/** A source to be drawn once `watchDiagrams` sees it. */
export function diagramBlock(
  source: string,
  title: string,
  shown: HTMLElement,
): HTMLElement {
  const holder = document.createElement("div");
  holder.className = "diagram";
  shown.classList.add("diagram-source");
  holder.append(shown);
  const job: Job = {
    holder,
    source,
    title,
    pending: true,
    near: false,
    frame: null,
  };
  if (tooLarge(source)) {
    job.pending = false;
    sentence(job, TOO_LARGE);
  } else {
    const height = heights.get(source);
    if (height) holder.style.minHeight = `${height}px`;
  }
  jobs.set(holder, job);
  return holder;
}

/**
 * Draws the diagrams inside `area`, which scrolls them. The function returned
 * stops the drawing and takes every frame away.
 */
export function watchDiagrams(area: HTMLElement): () => void {
  const all = [...area.querySelectorAll(".diagram")].flatMap((holder) => {
    const job = jobs.get(holder);
    return job ? [job] : [];
  });
  if (all.length === 0) return () => {};

  let drawing: {
    job: Job;
    frame: HTMLIFrameElement;
    timer: ReturnType<typeof setTimeout>;
    done: () => void;
  } | null = null;

  const end = () => {
    if (!drawing) return null;
    const ended = drawing;
    drawing = null;
    clearTimeout(ended.timer);
    ended.done();
    return ended;
  };

  const fail = (job: Job, frame: HTMLIFrameElement, why: string) => {
    frame.remove();
    job.frame?.remove();
    job.frame = null;
    job.holder.style.minHeight = "";
    job.holder.querySelector(".diagram-source")?.removeAttribute("hidden");
    sentence(job, why);
  };

  const size = (job: Job, frame: HTMLIFrameElement, height: number) => {
    frame.style.height = `${height}px`;
    if (heights.size > 200) heights.clear();
    heights.set(job.source, height);
  };

  const next = () => {
    // A page that is not shown gives a frame no size to measure in.
    if (drawing || document.hidden) return;
    const job = all.find(
      (one) => one.pending && one.near && one.holder.getClientRects().length,
    );
    if (!job) return;
    job.pending = false;
    const scheme = dark.matches;
    const frame = document.createElement("iframe");
    // Scripts only: never the page's own origin.
    frame.setAttribute("sandbox", "allow-scripts");
    frame.title = job.title;
    // Laid out, so that Mermaid can measure, but not seen until it is drawn.
    frame.className = "drawing";
    frame.tabIndex = -1;
    frame.style.colorScheme = scheme ? "dark" : "light";
    frame.addEventListener(
      "load",
      () => {
        // Its origin is opaque and cannot be named.
        frame.contentWindow?.postMessage(
          { type: "draw", source: job.source, dark: scheme },
          "*",
        );
      },
      { once: true },
    );
    frame.src = "/diagram";
    drawing = {
      job,
      frame,
      done: beginDrawing(),
      timer: setTimeout(() => {
        end();
        if (document.hidden) {
          frame.remove();
          job.pending = true;
        } else fail(job, frame, TOO_SLOW);
        next();
      }, DRAW_TIME),
    };
    job.holder.append(frame);
  };

  const answered = (event: MessageEvent) => {
    const reply = readReply(event.data);
    if (!reply || !event.source) return;
    if (event.source === drawing?.frame.contentWindow) {
      const { job, frame } = end() as NonNullable<typeof drawing>;
      if (job.holder.getClientRects().length === 0) {
        // Hidden meanwhile, so measured wrongly: again when it is shown.
        frame.remove();
        job.pending = true;
        // It may be shown again before the observer looks, which would then
        // report no change. Observed anew, it reports either way.
        observer.unobserve(job.holder);
        observer.observe(job.holder);
      } else if (reply === "failed") fail(job, frame, FAILED);
      else {
        job.frame?.remove();
        job.frame = frame;
        job.holder.style.minHeight = "";
        job.holder.querySelector(".diagram-source")?.setAttribute("hidden", "");
        sentence(job, "");
        frame.className = "";
        frame.removeAttribute("tabindex");
        size(job, frame, reply.height);
      }
      next();
      return;
    }
    // A drawn frame says its new height when its width changes.
    const job = all.find((one) => one.frame?.contentWindow === event.source);
    if (
      job?.frame &&
      reply !== "failed" &&
      job.holder.getClientRects().length
    ) {
      size(job, job.frame, reply.height);
    }
  };

  const redraw = () => {
    end()?.frame.remove();
    for (const job of all) {
      if (tooLarge(job.source)) continue;
      job.pending = true;
    }
    next();
  };

  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        const job = jobs.get(target);
        if (job) job.near = isIntersecting;
      }
      next();
    },
    // Also what is one screen above and below.
    { root: area, rootMargin: "100% 0px" },
  );
  for (const { holder } of all) observer.observe(holder);
  addEventListener("message", answered);
  dark.addEventListener("change", redraw);
  document.addEventListener("visibilitychange", next);

  return () => {
    observer.disconnect();
    removeEventListener("message", answered);
    dark.removeEventListener("change", redraw);
    document.removeEventListener("visibilitychange", next);
    end()?.frame.remove();
    for (const job of all) {
      if (!job.frame) continue;
      job.frame.remove();
      job.frame = null;
      job.pending = true;
      job.holder.querySelector(".diagram-source")?.removeAttribute("hidden");
    }
  };
}
