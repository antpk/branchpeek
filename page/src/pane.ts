// The right pane: the chosen file's header and its contents, drawn by the diff
// component. Names and contents reach the page as text only.

import {
  CodeView,
  type CodeViewItem,
  type CodeViewOptions,
  parseDiffFromFile,
} from "@pierre/diffs";
import { getVersions, sentenceFor } from "./api.ts";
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

export type Pane = {
  /** Shows a file. May be called again for the same file with a newer list. */
  showChosen(chosen: Chosen | null): Promise<void>;
  /** Goes to the next or previous change, going on to other files. */
  change(direction: Direction): void;
  cycleView(): void;
  toggleWhole(): void;
};

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`no element ${id}`);
  return found as T;
}

const CONFLICT =
  "Conflicted: this merge is not resolved. The new side is the working file as it is now.";

const TOO_DIFFERENT =
  "The two versions differ too much to be compared line by line. This is the new one, as it is.";

function sameView(a: FileView, b: FileView): boolean {
  const one = a as Record<string, unknown>;
  const other = b as Record<string, unknown>;
  return Object.keys({ ...one, ...other }).every((k) => one[k] === other[k]);
}

export function setUpPane(
  settings: { view: ViewChoice },
  actions: { stepFile(direction: Direction): boolean; save(): void },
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
  const whole = byId<HTMLButtonElement>("whole");
  const choice = byId<HTMLSelectElement>("view");
  const buttons = {
    previousFile: byId("previous-file"),
    nextFile: byId("next-file"),
    previousChange: byId("previous-change"),
    nextChange: byId("next-change"),
  };

  let style = diffStyle(settings.view, pane.clientWidth);
  let expanded = false;
  const options = (): CodeViewOptions<undefined, undefined> => ({
    theme: THEMES,
    disableFileHeader: true,
    diffStyle: style,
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
  let loading = false;
  let shownPath: string | null = null;
  let shown: { view: FileView; conflicted: boolean } | null = null;
  let changes: Change[] = [];
  let id = "";
  let drawn = 0;
  let last: Last | null = null;
  // Where a newly opened file starts, and where the next one will.
  let landing: "first" | "last" = "first";
  let nextLanding: "first" | "last" = "first";

  const redraw = () => {
    viewer.setOptions(options());
    viewer.render(true);
    last = null;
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

  const header = (chosen: Chosen | null) => {
    head.hidden = chosen === null;
    if (!chosen) return;
    const { entry } = chosen;
    path.textContent = entry.path;
    state.textContent = stateWord(entry);
    state.dataset.state = entry.conflicted
      ? "conflicted"
      : entry.untracked
        ? "untracked"
        : entry.state;
    from.textContent =
      entry.oldPath === null ? "" : `moved from ${entry.oldPath}`;
    position.textContent =
      chosen.at < 0
        ? `${chosen.changed} changed`
        : `${chosen.at + 1} of ${chosen.changed} changed`;
    // Not `disabled`: a button that has the focus would lose it.
    buttons.previousFile.setAttribute(
      "aria-disabled",
      String(!chosen.previous),
    );
    buttons.nextFile.setAttribute("aria-disabled", String(!chosen.next));
  };

  const clear = () => {
    viewer.setItems([]);
    viewer.render(true);
    changes = [];
    last = null;
    shown = null;
    code.hidden = true;
    note.textContent = "";
    showWholeButton(false);
  };

  const say = (text: string) => {
    message.textContent = text;
    message.hidden = text === "";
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
        // Handed on to the differ, which gives up after this long.
        { timeout: COMPARE_TIME } as object,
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
    if (view.kind !== "diff" && view.message) notes.push(view.message);
    let made: CodeViewItem<undefined>;
    try {
      made = item(view);
    } catch {
      if (view.kind !== "diff") {
        say("This file could not be drawn.");
        return;
      }
      notes.push(TOO_DIFFERENT);
      made = item({
        kind: "full",
        name: view.newName,
        text: view.newText,
        message: null,
      });
    }
    say("");
    note.textContent = notes.join(" ");
    code.hidden = false;
    showWholeButton(made.type === "diff");
    viewer.setOptions(options());
    viewer.setItems([made]);
    viewer.render(true);
    if (again) {
      code.scrollTop = scroll;
    } else if (changes.length > 0) {
      goTo(landing === "last" ? changes.length - 1 : 0);
    } else {
      code.scrollTop = 0;
    }
  };

  const showChosen = async (chosen: Chosen | null) => {
    const asked = ++latest;
    header(chosen);
    if (!chosen) {
      shownPath = null;
      loading = false;
      clear();
      say("No file chosen.");
      return;
    }
    const { entry } = chosen;
    if (entry.path !== shownPath) {
      shownPath = entry.path;
      landing = nextLanding;
      expanded = false;
      clear();
      say("Loading…");
    }
    nextLanding = "first";
    loading = true;
    try {
      const versions = await getVersions(chosen.snapshot, chosen.number);
      if (asked !== latest) return;
      loading = false;
      const view = describeFile(entry, versions);
      // The same contents: leave the view, and its place, as they are.
      if (
        shown &&
        shown.conflicted === entry.conflicted &&
        sameView(shown.view, view)
      ) {
        return;
      }
      draw(view, entry.conflicted, shown !== null);
    } catch (error) {
      if (asked !== latest) return;
      loading = false;
      clear();
      say(sentenceFor(error));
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

  buttons.previousFile.addEventListener("click", () => toFile(-1, "first"));
  buttons.nextFile.addEventListener("click", () => toFile(1, "first"));
  buttons.previousChange.addEventListener("click", () => change(-1));
  buttons.nextChange.addEventListener("click", () => change(1));
  whole.addEventListener("click", toggleWhole);

  return {
    showChosen,
    change,
    cycleView: () => setView(nextView(settings.view)),
    toggleWhole,
  };
}
