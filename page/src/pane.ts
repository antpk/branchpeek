// The right pane: the chosen file's header and its contents, drawn by the diff
// component. Names and contents reach the page as text only.

import {
  CodeView,
  type CodeViewItem,
  type CodeViewOptions,
  parseDiffFromFile,
} from "@pierre/diffs";
import { failureOf, getVersions } from "./api.ts";
import {
  type Change,
  changeBlocks,
  type Direction,
  diffStyle,
  type Last,
  LEAD,
  nextView,
  pickChange,
  type ViewChoice,
} from "./changes.ts";
import { languageFor } from "./highlight.ts";
import type { Entry } from "./model.ts";
import { THEMES } from "./setup.ts";
import { headings, type Labels } from "./sides.ts";
import { setText } from "./text.ts";
import { describeFile, type FileView, stateWord } from "./view.ts";

/** The file of `file/<snapshot>/<number>`, and its place among the changes. */
export type Chosen = {
  snapshot: number;
  number: number;
  entry: Entry;
  /** Its position among the changed files, or -1. */
  at: number;
  changed: number;
  previous: boolean;
  next: boolean;
};

/** A longer file gets no colours: colouring runs on the page's own thread. */
const COLOUR_LINES = 10_000;
/** The longest a comparison may take, in milliseconds. */
const COMPARE_TIME = 2000;
/** How far an arrow key scrolls long lines, in pixels. */
const SIDEWAYS = 60;

export type Pane = {
  /**
   * Shows a file, or with none the sentence `empty`. May be called again for
   * the same file with a newer list.
   */
  showChosen(chosen: Chosen | null, empty: string): Promise<void>;
  /**
   * The list could not be read again: what is shown may no longer be so, and an
   * error shown in place of a file gives way to the newer one.
   */
  outdated(why: string): void;
  /** Goes to the next or previous change, going on to other files. */
  change(direction: Direction): void;
  /** Whether there is a changed file before and after the chosen one. */
  steps(previous: boolean, next: boolean): void;
  cycleView(): void;
  toggleWhole(): void;
  toggleWrap(): void;
  /** What the two sides of the files shown from now on are. */
  compare(labels: Labels): void;
};

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`no element ${id}`);
  return found as T;
}

const CONFLICT =
  "Conflicted: this merge is not resolved. The new side is the working file as it is now.";

const OUTDATED = "This may be out of date.";
const READING_AGAIN =
  "The files changed since the list was read; reading again…";
const KEEPS_CHANGING =
  "The files keep changing, so this file cannot be shown as the list has it. Reload to try again.";
/** An answer this fast shows no sign of loading, in milliseconds. */
const QUIET = 300;

const TOO_DIFFERENT =
  "The two versions differ too much to be compared line by line. This is the new one, as it is.";

function sameView(a: FileView, b: FileView): boolean {
  const one = a as Record<string, unknown>;
  const other = b as Record<string, unknown>;
  return Object.keys({ ...one, ...other }).every((k) => one[k] === other[k]);
}

export function setUpPane(
  settings: { view: ViewChoice; wrap: boolean | null },
  actions: {
    stepFile(direction: Direction): boolean;
    save(): void;
    /** A file is of an older list. False when it was read again enough. */
    stale(): boolean;
    /** A file was read. */
    read(): void;
    /** A file shown before could not be read again. */
    failed(message: string): void;
    reload(): void;
  },
): Pane {
  const pane = byId("pane");
  const head = byId("file-head");
  const path = byId("file-path");
  const state = byId("file-state");
  const from = byId("file-from");
  const position = byId("file-position");
  const note = byId("file-note");
  const message = byId("file-message");
  const code = byId("code");
  const again = byId("file-again");
  const whole = byId<HTMLButtonElement>("whole");
  const choice = byId<HTMLSelectElement>("view");
  const wrap = byId<HTMLButtonElement>("wrap");
  const sides = byId("sides");
  const buttons = {
    previousFile: byId("previous-file"),
    nextFile: byId("next-file"),
    previousChange: byId("previous-change"),
    nextChange: byId("next-change"),
  };

  // The view as drawn, which is not the file's own when comparing gave up.
  let drawnView: FileView | null = null;
  let style = diffStyle(settings.view, pane.clientWidth);
  let expanded = false;
  /** A new, deleted or emptied file: only one side has lines. */
  const oneSided = (view: FileView) =>
    view.kind === "diff" && (view.oldText === "" || view.newText === "");
  // One column means little room: there lines wrap unless told not to.
  const wrapping = () => settings.wrap ?? style === "unified";
  const options = (): CodeViewOptions<undefined, undefined> => ({
    theme: THEMES,
    disableFileHeader: true,
    // With one side only there is one column, not an empty one beside it.
    diffStyle: drawnView && oneSided(drawnView) ? "unified" : style,
    overflow: wrapping() ? "wrap" : "scroll",
    // Changed lines carry + and -, not only a colour.
    diffIndicators: "classic",
    expandUnchanged: expanded,
    tokenizeMaxLength: COLOUR_LINES,
    stickyHeaders: false,
    layout: { paddingTop: 0, paddingBottom: 24, gap: 0 },
  });
  const viewer = new CodeView(options());
  viewer.setup(code);

  let latest = 0;
  let asking: AbortController | null = null;
  // The notes of what is drawn, without what is said about its age.
  let drawnNote = "";
  // True while the message says why a file could not be read.
  let errored = false;
  let loading = false;
  // The chosen file: a deleted one and a new one can share a path.
  let shownFile: string | null = null;
  let shown: { view: FileView; conflicted: boolean } | null = null;
  let changes: Change[] = [];
  let id = "";
  let drawn = 0;
  let last: Last | null = null;
  // Where a newly opened file starts, and where the next one will.
  let landing: "first" | "last" = "first";
  let nextLanding: "first" | "last" = "first";

  // What is compared now, and for the file that is drawn.
  let labels: Labels | null = null;
  let drawnLabels: Labels | null = null;

  /** The headings over the code, and whether Wrap is on. */
  const drawSides = () => {
    wrap.setAttribute("aria-pressed", String(wrapping()));
    wrap.hidden = drawnView === null;
    const made =
      drawnView && drawnLabels
        ? headings(drawnLabels, drawnView, style === "split")
        : null;
    sides.hidden = !made || made.items.length === 0;
    sides.classList.toggle("columns", made?.columns === true);
    sides.replaceChildren(
      ...(made?.items ?? []).map(({ sign, name, rest }) => {
        const side = document.createElement("span");
        side.className = "side";
        side.title = name + rest;
        for (const [part, text] of [
          ["sign", sign === "" ? "" : `${sign} `],
          ["name", name],
          ["rest", rest],
        ]) {
          if (!text) continue;
          const span = document.createElement("span");
          span.className = `side-${part}`;
          span.textContent = text;
          side.append(span);
        }
        return side;
      }),
    );
  };

  const redraw = () => {
    // Lines move and change height: stay at the same line, not the same pixel.
    const anchor = viewer.captureScrollAnchor();
    viewer.setOptions(options());
    viewer.render(true);
    viewer.scrollToAnchor(anchor, "instant");
    viewer.render(true);
    last = null;
    drawSides();
  };

  const restyle = () => {
    const next = diffStyle(settings.view, pane.clientWidth);
    if (next === style) return;
    style = next;
    redraw();
  };
  new ResizeObserver(restyle).observe(pane);

  const setView = (view: ViewChoice) => {
    settings.view = view;
    choice.value = view;
    actions.save();
    restyle();
  };
  choice.value = settings.view;
  choice.addEventListener("change", () => setView(choice.value as ViewChoice));

  const showWholeButton = (on: boolean) => {
    whole.hidden = !on;
    whole.setAttribute("aria-pressed", String(expanded));
  };

  const steps = (previous: boolean, next: boolean) => {
    // Not `disabled`: a button that has the focus would lose it.
    buttons.previousFile.setAttribute("aria-disabled", String(!previous));
    buttons.nextFile.setAttribute("aria-disabled", String(!next));
  };

  const header = (chosen: Chosen | null) => {
    head.hidden = chosen === null;
    if (!chosen) return;
    const { entry } = chosen;
    setText(path, entry.path);
    setText(state, stateWord(entry));
    state.dataset.state = entry.conflicted
      ? "conflicted"
      : entry.untracked
        ? "untracked"
        : entry.state;
    setText(from, entry.oldPath === null ? "" : `moved from ${entry.oldPath}`);
    const count = `${chosen.changed} changed`;
    const place = chosen.at < 0 ? count : `${chosen.at + 1}/${chosen.changed}`;
    setText(position, place);
    position.title =
      chosen.at < 0 ? count : `${chosen.at + 1} of ${count} files`;
    steps(chosen.previous, chosen.next);
  };

  const clear = () => {
    // Hiding the code would drop the focus it has, or has inside it.
    const focused = code.contains(document.activeElement);
    if (focused) code.focus({ preventScroll: true });
    viewer.setItems([]);
    viewer.render(true);
    changes = [];
    last = null;
    shown = null;
    drawnView = null;
    drawSides();
    code.hidden = !focused;
    note.textContent = "";
    drawnNote = "";
    showWholeButton(false);
  };

  /** `retry` offers to read again, next to the sentence. */
  const say = (text: string, retry = false) => {
    errored = retry;
    setText(message, text);
    message.hidden = text === "";
    again.hidden = !retry;
  };

  const instance = () => viewer.getRenderedItems()[0]?.instance;

  const tops = (): number[] => {
    const item = instance();
    const itemTop = viewer.getTopForItem(id);
    if (!item || itemTop === undefined) return [];
    return changes.flatMap(({ line, side }) => {
      const at =
        "getLinePosition" in item
          ? (
              item.getLinePosition as (
                l: number,
                s: string,
              ) => { top: number } | undefined
            ).call(item, line, side)
          : undefined;
      return at ? [itemTop + at.top] : [];
    });
  };

  const goTo = (index: number) => {
    const change = changes[index] as Change;
    viewer.scrollTo({
      type: "line",
      id,
      lineNumber: change.line,
      side: change.side,
      align: "start",
      offset: LEAD,
      behavior: "instant",
    });
    viewer.render(true);
    const gone: Last = { index, scroll: null };
    last = gone;
    // The component may still be loading what it draws with.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        gone.scroll = code.scrollTop;
      }),
    );
  };

  const item = (
    view: Exclude<FileView, { kind: "message" }>,
  ): CodeViewItem<undefined> => {
    id = `file-${++drawn}`;
    if (view.kind === "diff") {
      const lang = languageFor(view.newName);
      // Fixed names: a file's own name has no place in a patch's header.
      const fileDiff = parseDiffFromFile(
        { name: "old", contents: view.oldText, lang },
        { name: "new", contents: view.newText, lang },
        // Handed on to the differ, which gives up after this long. With one
        // side empty there is nothing to search, so it need not.
        (oneSided(view) ? {} : { timeout: COMPARE_TIME }) as object,
        true,
      );
      changes = changeBlocks(fileDiff.hunks);
      return { id, type: "diff", fileDiff };
    }
    changes = [];
    return {
      id,
      type: "file",
      file: {
        name: "file",
        // Its last newline ends the last line; it does not start another.
        contents: view.text.replace(/(?<=[^\n])\n$/, ""),
        lang: languageFor(view.name),
      },
    };
  };

  const draw = (view: FileView, conflicted: boolean, again: boolean) => {
    const scroll = again ? code.scrollTop : 0;
    clear();
    shown = { view, conflicted };
    const notes = conflicted && view.kind !== "message" ? [CONFLICT] : [];
    if (view.kind === "message") {
      say(view.message);
      return;
    }
    if (view.kind === "full" && view.message) notes.push(view.message);
    let made: CodeViewItem<undefined>;
    let as: Exclude<FileView, { kind: "message" }> = view;
    try {
      made = item(view);
    } catch {
      if (view.kind !== "diff") {
        say("This file could not be drawn.");
        return;
      }
      notes.push(TOO_DIFFERENT);
      as = {
        kind: "full",
        name: view.newName,
        text: view.newText,
        message: null,
      };
      made = item(as);
    }
    drawnView = as;
    drawnLabels = labels;
    say("");
    drawnNote = notes.join(" ");
    note.textContent = drawnNote;
    code.hidden = false;
    // With one side only, every line is shown already.
    showWholeButton(as.kind === "diff" && !oneSided(as));
    viewer.setOptions(options());
    viewer.setItems([made]);
    viewer.render(true);
    drawSides();
    if (again) {
      // Through the component: setting `scrollTop` leaves it drawing the top.
      viewer.scrollTo({
        type: "position",
        position: scroll,
        behavior: "instant",
      });
      viewer.render(true);
      last = null;
    } else if (changes.length > 0) {
      goTo(landing === "last" ? changes.length - 1 : 0);
    } else {
      code.scrollTop = 0;
    }
  };

  const mark = (text: string) => {
    note.textContent = [text, drawnNote].filter((t) => t !== "").join(" ");
  };

  const showChosen = async (chosen: Chosen | null, empty: string) => {
    const asked = ++latest;
    asking?.abort();
    header(chosen);
    if (!chosen) {
      shownFile = null;
      loading = false;
      clear();
      say(empty);
      return;
    }
    const { entry } = chosen;
    const file = `${entry.state === "deleted"} ${entry.path}`;
    if (file !== shownFile) {
      shownFile = file;
      landing = nextLanding;
      expanded = false;
      clear();
      say("");
    }
    nextLanding = "first";
    loading = true;
    // The comparison this question is about.
    const named = labels;
    asking = new AbortController();
    const slow = setTimeout(() => {
      if (shown) mark("Reading the newest version…");
      else say("Loading…");
    }, QUIET);
    try {
      const versions = await getVersions(
        chosen.snapshot,
        chosen.number,
        asking.signal,
      );
      if (asked !== latest) return;
      loading = false;
      actions.read();
      const view = describeFile(entry, versions);
      // The same contents: leave the view, and its place, as they are.
      if (
        shown &&
        shown.conflicted === entry.conflicted &&
        sameView(shown.view, view)
      ) {
        mark("");
        if (view.kind !== "message") say("");
        drawnLabels = named;
        drawSides();
        return;
      }
      draw(view, entry.conflicted, shown !== null);
      drawnLabels = named;
      drawSides();
    } catch (error) {
      if (asked !== latest) return;
      loading = false;
      const failure = failureOf(error);
      if (failure.kind === "stale") {
        if (actions.stale()) {
          if (shown) mark(READING_AGAIN);
          else say(READING_AGAIN);
          return;
        }
        clear();
        say(KEEPS_CHANGING, true);
      } else if (
        shown &&
        failure.kind !== "repository" &&
        // Not another comparison's lines under this one's list.
        JSON.stringify(drawnLabels) === JSON.stringify(named)
      ) {
        mark(OUTDATED);
        actions.failed(failure.message);
      } else {
        clear();
        say(failure.message, true);
      }
    } finally {
      clearTimeout(slow);
    }
  };

  const toFile = (direction: Direction, to: "first" | "last") => {
    nextLanding = to;
    if (!actions.stepFile(direction)) nextLanding = "first";
  };

  const change = (direction: Direction) => {
    if (loading) return;
    const index = pickChange(
      changes.length,
      tops(),
      code.scrollTop,
      last,
      direction,
    );
    if (index === null) toFile(direction, direction > 0 ? "first" : "last");
    else goTo(index);
  };

  const toggleWhole = () => {
    if (whole.hidden) return;
    expanded = !expanded;
    showWholeButton(true);
    redraw();
  };

  const toggleWrap = () => {
    if (wrap.hidden) return;
    settings.wrap = !wrapping();
    actions.save();
    redraw();
  };

  // The arrows, for the lines' columns: the component keeps two in step when
  // one is scrolled, so only the one with the longest lines is.
  code.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -SIDEWAYS, ArrowRight: SIDEWAYS }[event.key];
    if (step === undefined || event.target !== code) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const columns = [
      ...(code
        .querySelector("diffs-container")
        ?.shadowRoot?.querySelectorAll<HTMLElement>("[data-code]") ?? []),
    ];
    const range = (e: HTMLElement) => e.scrollWidth - e.clientWidth;
    const [widest] = columns.sort((a, b) => range(b) - range(a));
    if (!widest || range(widest) <= 0) return;
    event.preventDefault();
    widest.scrollBy({ left: step, behavior: "instant" });
  });

  again
    .querySelector("button")
    ?.addEventListener("click", () => actions.reload());
  buttons.previousFile.addEventListener("click", () => toFile(-1, "first"));
  buttons.nextFile.addEventListener("click", () => toFile(1, "first"));
  buttons.previousChange.addEventListener("click", () => change(-1));
  buttons.nextChange.addEventListener("click", () => change(1));
  whole.addEventListener("click", toggleWhole);
  wrap.addEventListener("click", toggleWrap);

  return {
    showChosen,
    outdated: (why) => {
      if (shown) mark(OUTDATED);
      else if (errored || message.textContent === READING_AGAIN) {
        say(why, true);
      }
    },
    change,
    steps,
    cycleView: () => setView(nextView(settings.view)),
    toggleWhole,
    toggleWrap,
    compare: (next) => {
      labels = next;
    },
  };
}
