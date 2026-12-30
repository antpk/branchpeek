// The file tree of one list: marks, "changes only", the name filter and the
// chosen file.

import { FileTree } from "@pierre/trees";
import type { Entry, List } from "./model.ts";
import type { Chosen } from "./pane.ts";
import { addMarks } from "./tree-style.ts";
import { buildTree, rowDecoration, type Tree } from "./view.ts";

export type Shown = {
  /** Shows a new list, keeping the chosen path if it is still there. */
  load(list: List): void;
  clear(): void;
  setChangesOnly(on: boolean): void;
  setFilter(text: string): void;
  /** Chooses the first file the filter leaves. */
  chooseMatch(): void;
  focus(): void;
};

export function setUpTree(
  container: HTMLElement,
  count: HTMLElement,
  note: HTMLElement,
  changesOnly: boolean,
  chose: (chosen: Chosen | null) => void,
): Shown {
  let tree: FileTree | null = null;
  let built: Tree | null = null;
  let list: List | null = null;
  let chosenPath: string | null = null;
  let filter = "";
  // True while the page itself moves the selection about.
  let redrawing = false;

  const entryAt = (path: string): Entry | undefined => {
    const number = built?.indexOf.get(path);
    return number === undefined ? undefined : list?.files[number];
  };

  const choose = (path: string | null) => {
    chosenPath = path;
    const number = path === null ? undefined : built?.indexOf.get(path);
    const entry = number === undefined ? undefined : list?.files[number];
    chose(
      number === undefined || !entry
        ? null
        : { snapshot: (list as List).snapshot, number, entry },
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
    count.textContent = text;
    note.textContent =
      shown > 0
        ? ""
        : filter !== ""
          ? "No file name matches."
          : changesOnly
            ? "Nothing changed."
            : "There are no files.";
    // The component shows every row when nothing matches.
    container.hidden = shown === 0;
  };

  /** Selects the chosen row, and only that one. */
  const select = () => {
    if (!tree || chosenPath === null) return;
    for (const path of tree.getSelectedPaths()) {
      if (path !== chosenPath) tree.getItem(path)?.deselect();
    }
    tree.getItem(chosenPath)?.select();
    tree.scrollToPath(chosenPath, { offset: "center" });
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
      getRowAttributes: (row) =>
        row.kind === "file" && entryAt(row.path)?.conflicted
          ? { "data-conflicted": "true" }
          : null,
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
    if (shadow) addMarks(shadow);
    return made;
  };

  const redraw = (expanded: readonly string[]) => {
    if (!tree) return;
    redrawing = true;
    tree.setSearch(null);
    tree.resetPaths(paths(), { initialExpandedPaths: expanded });
    tree.setSearch(filter || null);
    select();
    redrawing = false;
    summary();
  };

  return {
    load(next) {
      const before = chosenPath;
      const open = tree?.getExpandedPaths() ?? [];
      list = next;
      built = buildTree(next.files);
      const first = built.changedPaths[0] ?? null;
      const path =
        before !== null && built.indexOf.has(before) ? before : first;
      if (!tree) {
        tree = create();
        tree.setSearch(filter || null);
      } else {
        tree.setGitStatus(built.gitStatus);
        redraw([...new Set([...open, ...built.expanded])]);
      }
      choose(path);
      select();
      summary();
    },
    clear() {
      tree?.cleanUp();
      container.replaceChildren();
      tree = null;
      built = null;
      list = null;
      count.textContent = "";
      choose(null);
    },
    setChangesOnly(on) {
      changesOnly = on;
      redraw(tree?.getExpandedPaths() ?? []);
    },
    setFilter(text) {
      filter = text.trim();
      tree?.setSearch(filter || null);
      summary();
    },
    chooseMatch() {
      if (!tree || filter === "") return;
      const matches = new Set(tree.getSearchMatchingPaths());
      const path = paths().find((p) => matches.has(p));
      if (path !== undefined) {
        choose(path);
        select();
      }
    },
    focus() {
      const shadow = tree?.getFileTreeContainer()?.shadowRoot;
      shadow
        ?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')
        ?.focus();
    },
  };
}
