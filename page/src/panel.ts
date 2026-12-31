// The left panel's size: hidden or shown, and its width by drag or keys.

import { type Place, parsePlace } from "./rendered.ts";
import {
  clampWidth,
  MIN_WIDTH,
  maxWidth,
  parseSettings,
  SETTINGS_KEY,
  type Settings,
  startWidth,
} from "./settings.ts";

export function loadSettings(): Settings {
  let text: string | null = null;
  try {
    text = localStorage.getItem(SETTINGS_KEY);
  } catch {
    // No storage: nothing is remembered.
  }
  return parseSettings(text);
}

export function saveSettings(settings: Settings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // No storage, or a full one.
  }
}

/** Where a full reload of this page comes back to; kept for this tab only. */
const placeKey = () => `branchpeek.place:${location.pathname}`;

export function loadPlace(): Place | null {
  try {
    return parsePlace(sessionStorage.getItem(placeKey()));
  } catch {
    return null;
  }
}

export function savePlace(place: Place): void {
  try {
    sessionStorage.setItem(placeKey(), JSON.stringify(place));
  } catch {
    // No storage, or a full one.
  }
}

export function setUpPanel(
  main: HTMLElement,
  splitter: HTMLElement,
  toggle: HTMLButtonElement,
  settings: Settings,
): { toggle(): void; show(): void } {
  let width = startWidth(settings.width, window.innerWidth);

  const draw = () => {
    main.style.setProperty("--panel-width", `${width}px`);
    main.classList.toggle("panel-hidden", settings.hidden);
    toggle.setAttribute("aria-expanded", String(!settings.hidden));
    splitter.setAttribute("aria-valuemin", String(MIN_WIDTH));
    splitter.setAttribute("aria-valuemax", String(maxWidth(window.innerWidth)));
    splitter.setAttribute("aria-valuenow", String(width));
  };
  const resize = (next: number) => {
    width = clampWidth(next, window.innerWidth);
    settings.width = width;
    draw();
  };
  const setHidden = (hidden: boolean) => {
    settings.hidden = hidden;
    draw();
    saveSettings(settings);
  };

  toggle.addEventListener("click", () => setHidden(!settings.hidden));
  splitter.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    splitter.focus();
    splitter.setPointerCapture(event.pointerId);
  });
  splitter.addEventListener("pointermove", (event) => {
    if (!splitter.hasPointerCapture(event.pointerId)) return;
    resize(event.clientX - main.getBoundingClientRect().left);
  });
  splitter.addEventListener("lostpointercapture", () => saveSettings(settings));
  splitter.addEventListener("keydown", (event) => {
    const to = {
      ArrowLeft: width - 16,
      ArrowRight: width + 16,
      Home: MIN_WIDTH,
      End: maxWidth(window.innerWidth),
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    resize(to);
    saveSettings(settings);
  });
  window.addEventListener("resize", () => {
    width = startWidth(settings.width, window.innerWidth);
    draw();
  });
  draw();
  return {
    toggle: () => setHidden(!settings.hidden),
    show: () => setHidden(false),
  };
}
