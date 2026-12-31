// The file tree of one list: marks, "changes only", the name filter and the
// chosen file.

import { FileTree } from "@pierre/trees";
import { type Direction, stepPath } from "./changes.ts";
import { emptySentence, findFile, openFolders, sameFiles } from "./fresh.ts";
import type { Entry, List } from "./model.ts";
import type { Chosen } from "./pane.ts";
import { setText } from "./text.ts";
import { addMarks } from "./tree-style.ts";
import {
  buildTree,
  compareTreePaths,
  rowDecoration,
  type Tree,
} from "./view.ts";

export type Shown = {
  /**
   * Shows a list. `again` says that it answers the same question as the one
   * shown: then nothing moves, and a chosen file that is gone stays chosen.
   */
  load(list: List, again: boolean): void;
  clear(): void;
  setChangesOnly(on: boolean): void;
  setFilter(text: string): void;
  /** Chooses the first file the filter leaves. */
  chooseMatch(): void;
  focus(): void;
  /** Chooses the next or previous changed file; false when there is none. */
  step(direction: Direction): boolean;
  /** Chooses the file with this number in the shown list. */
  open(number: number): void;
};

export function setUpTree(
  container: HTMLElement,
  count: HTMLElement,
  note: HTMLElement,
  changesOnly: boolean,
  chose: (chosen: Chosen | null, empty: string) => void,
  stepsChanged: (previous: boolean, next: boolean) => void,
  /** The file to choose in the first list, from before a reload. */
  first: { path: string; deleted: boolean } | null,
): Shown {
  let tree: FileTree | null = null;
  let built: Tree | null = null;
  let list: List | null = null;
  let chosenPath: string | null = null;
  // The chosen file by its repository path, which outlasts a list.
  let wanted = first;
  let filter = "";
  // True while the page itself moves the selection about.
  let redrawing = false;

  const entryAt = (path: string): Entry | undefined => {
    const number = built?.indexOf.get(path);
    return number === undefined ? undefined : list?.files[number];
  };

  /** The next or previous changed file that the filter leaves. */
  const beside = (path: string | null, direction: Direction) =>
    stepPath(
      built?.changedPaths ?? [],
      path,
      direction,
      filter === "" || !tree ? null : new Set(tree.getSearchMatchingPaths()),
    );

  const choose = (path: string | null, gone: string | null = null) => {
    chosenPath = path;
    const number = path === null ? undefined : built?.indexOf.get(path);
    const entry = number === undefined ? undefined : list?.files[number];
    if (number === undefined || !entry) {
      chose(
        null,
        list && built
          ? emptySentence(gone, list.files.length, built.changed.length)
          : "",
      );
      return;
    }
    wanted = { path: entry.path, deleted: entry.state === "deleted" };
    const { changed } = built as Tree;
    chose(
      {
        snapshot: (list as List).snapshot,
        number,
        entry,
        files: (list as List).files,
        at: changed.indexOf(number),
        changed: changed.length,
        previous: beside(path, -1) !== null,
        next: beside(path, 1) !== null,
      },
      "",
    );
  };

  const paths = () =>
    (changesOnly ? built?.changedPaths : built?.paths) as string[];

  const summary = () => {
    if (!tree || !built || !list) return;
    const all = paths();
    const changed = built.changed.length;
    let text = changesOnly
      ? `${changed} changed`
      : `${list.files.length} ${list.files.length === 1 ? "file" : "files"}, ${changed} changed`;
    let shown = all.length;
    if (filter !== "") {
      const matches = new Set(tree.getSearchMatchingPaths());
      shown = all.filter((path) => matches.has(path)).length;
      text = `${shown} of ${all.length} match`;
    }
    setText(count, text);
    setText(
      note,
      shown > 0
        ? ""
        : filter !== ""
          ? "No file name matches."
          : changesOnly
            ? "Nothing changed."
            : "There are no files.",
    );
    // The component shows every row when nothing matches.
    container.hidden = shown === 0;
  };

  /** Selects the chosen row, and only that one. `reveal` brings it in view. */
  const select = (reveal = true) => {
    if (!tree || chosenPath === null) return;
    for (const path of tree.getSelectedPaths()) {
      if (path !== chosenPath) tree.getItem(path)?.deselect();
    }
    // Open the folders above it, so that the row is there to be seen.
    const names = chosenPath.split("/");
    for (let i = 1; reveal && i < names.length; i++) {
      const folder = tree.getItem(`${names.slice(0, i).join("/")}/`);
      if (folder && "expand" in folder) folder.expand();
    }
    tree.getItem(chosenPath)?.select();
    if (reveal) tree.scrollToPath(chosenPath, { offset: "center" });
  };

  // The old name's tooltip, on the whole row: a narrow tree has no old name to
  // point at. A row cannot be given a title when it is drawn, only here.
  const titleRow = (event: Event) => {
    const row = (event.target as Element).closest<HTMLElement>(
      '[data-type="item"]',
    );
    if (!row) return;
    const { movedFrom } = row.dataset;
    if (movedFrom !== undefined) row.title = `Moved from ${movedFrom}`;
    else row.removeAttribute("title");
  };

  const create = () => {
    const made = new FileTree({
      paths: paths(),
      initialExpandedPaths: built?.expanded ?? [],
      initialExpansion: "closed",
      flattenEmptyDirectories: true,
      stickyFolders: true,
      density: "compact",
      fileTreeSearchMode: "hide-non-matches",
      gitStatus: built?.gitStatus ?? [],
      renderRowDecoration: ({ item }) => {
        const entry = item.kind === "file" ? entryAt(item.path) : undefined;
        return entry ? rowDecoration(entry) : null;
      },
      getRowAttributes: (row) => {
        const entry = row.kind === "file" ? entryAt(row.path) : undefined;
        if (!entry) return null;
        return {
          "data-conflicted": entry.conflicted ? "true" : undefined,
          "data-moved-from": entry.oldPath ?? undefined,
        };
      },
      onSelectionChange: (selected) => {
        // A folder is not a file, so the chosen file stays.
        const path = selected.findLast((p) => built?.indexOf.has(p));
        if (!redrawing && path !== undefined && path !== chosenPath) {
          choose(path);
        }
      },
    });
    made.render({ containerWrapper: container });
    const shadow = made.getFileTreeContainer()?.shadowRoot;
    if (shadow) {
      addMarks(shadow);
      shadow.addEventListener("mouseover", titleRow);
    }
    return made;
  };

  const scroller = () =>
    tree
      ?.getFileTreeContainer()
      ?.shadowRoot?.querySelector<HTMLElement>(
        "[data-file-tree-virtualized-scroll]",
      );

  const redraw = (expanded: readonly string[], reveal = true) => {
    if (!tree) return;
    redrawing = true;
    tree.setSearch(null);
    tree.resetPaths(paths(), { initialExpandedPaths: expanded });
    tree.setSearch(filter || null);
    select(reveal);
    redrawing = false;
    summary();
  };

  return {
    load(next, again) {
      // Only the list's number is new: the tree is left alone.
      const same = list !== null && sameFiles(list.files, next.files);
      const previous = built?.expanded ?? [];
      list = next;
      if (!same) built = buildTree(next.files);
      const made = built as Tree;
      const found = wanted === null ? null : findFile(next.files, wanted);
      // Another comparison without the file: it was not removed from it.
      if (!again && found === null) wanted = null;
      const gone =
        again && wanted !== null && found === null ? wanted.path : null;
      const path =
        found !== null
          ? (made.paths[found] as string)
          : gone !== null
            ? chosenPath
            : (made.changedPaths[0] ?? null);
      if (!tree) {
        chosenPath = path;
        tree = create();
        tree.setSearch(filter || null);
        select();
      } else if (!same) {
        const top = scroller()?.scrollTop ?? 0;
        // A search opens folders of its own.
        tree.setSearch(null);
        const open = tree.getExpandedPaths();
        tree.setGitStatus(made.gitStatus);
        chosenPath = path;
        redraw(
          again
            ? openFolders(open, previous, made.expanded)
            : [...new Set([...open, ...made.expanded])],
          !again,
        );
        const view = scroller();
        if (again && view) view.scrollTop = top;
      }
      const moved = path !== chosenPath;
      choose(path, gone);
      if (moved) select();
      summary();
    },
    clear() {
      tree?.cleanUp();
      container.replaceChildren();
      tree = null;
      built = null;
      list = null;
      chosenPath = null;
      count.textContent = "";
      note.textContent = "";
    },
    setChangesOnly(on) {
      changesOnly = on;
      redraw(tree?.getExpandedPaths() ?? []);
    },
    setFilter(text) {
      filter = text.trim();
      tree?.setSearch(filter || null);
      summary();
      if (chosenPath !== null) {
        stepsChanged(
          beside(chosenPath, -1) !== null,
          beside(chosenPath, 1) !== null,
        );
      }
    },
    chooseMatch() {
      if (!tree || filter === "") return;
      const matches = new Set(tree.getSearchMatchingPaths());
      const [path] = paths()
        .filter((p) => matches.has(p))
        .sort(compareTreePaths);
      if (path !== undefined) {
        choose(path);
        select();
      }
    },
    step(direction) {
      const path = beside(chosenPath, direction);
      if (path === null) return false;
      choose(path);
      select();
      return true;
    },
    open(number) {
      const path = built?.paths[number];
      if (path === undefined || path === chosenPath) return;
      choose(path);
      select();
    },
    focus() {
      if (container.hidden) return;
      const shadow = tree?.getFileTreeContainer()?.shadowRoot;
      shadow
        ?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')
        ?.focus();
    },
  };
}
