// A note, for this tab, of the file that is being drawn. It outlasts a drawing
// that stops the page from answering, so that the reload after it can show Code.

const key = () => `branchpeek.drawing:${location.pathname}`;

export const drawingKey = (path: string, deleted: boolean) =>
  JSON.stringify([path, deleted]);

/** The file that the next drawing is of. */
let file = "";
let busy = 0;
/** Whether the stored note is this page's own, and so its to remove. */
let mine = false;
/** Counts the drawings begun, so that an older one's end removes nothing. */
let begun = 0;

function remove(): void {
  if (!mine || busy > 0) return;
  mine = false;
  try {
    sessionStorage.removeItem(key());
  } catch {
    // No storage: there is no note.
  }
}

export function drawingFile(path: string, deleted: boolean): void {
  file = drawingKey(path, deleted);
}

/** Notes the file. The function returned says that this drawing is done. */
export function beginDrawing(): () => void {
  busy++;
  begun++;
  mine = true;
  try {
    sessionStorage.setItem(key(), file);
  } catch {
    // No storage, or a full one.
  }
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--busy > 0) return;
    const at = begun;
    const later = () => {
      setTimeout(() => {
        if (at === begun) remove();
      }, 100);
    };
    // Only once a frame is painted. A hidden page paints none.
    if (document.hidden) later();
    else requestAnimationFrame(() => requestAnimationFrame(later));
  };
}

/** The note that an earlier page left, if any. */
export function leftNote(): string | null {
  try {
    return sessionStorage.getItem(key());
  } catch {
    return null;
  }
}

// An ordinary reload, or leaving the page, is no sign of a drawing that stopped.
addEventListener("pagehide", () => {
  busy = 0;
  remove();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) remove();
});
