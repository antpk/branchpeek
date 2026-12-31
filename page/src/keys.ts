// The page's keys. None of them act while something is being typed.

export type Actions = {
  reload(): void;
  togglePanel(): void;
  toggleChangesOnly(): void;
  focusFilter(): void;
  /** Escape in the filter. */
  leaveFilter(): void;
  change(direction: 1 | -1): void;
  file(direction: 1 | -1): void;
  cycleView(): void;
  toggleWhole(): void;
  toggleWrap(): void;
  toggleRendered(): void;
  toggleHelp(): void;
  /** Whether the list of keys is open: then only `?` and Escape act. */
  helpOpen(): boolean;
};

export function setUpKeys(filter: HTMLInputElement, actions: Actions): void {
  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Escape is left to the browser, which closes the list.
    if (event.key !== "?" && actions.helpOpen()) return;
    // Inside the tree, the event's target is the tree's host.
    const from = event.composedPath()[0];
    const typing =
      from instanceof HTMLSelectElement ||
      from instanceof HTMLTextAreaElement ||
      (from instanceof HTMLInputElement && from.type !== "checkbox");
    if (typing) {
      if (event.key === "Escape" && from === filter) {
        event.preventDefault();
        actions.leaveFilter();
      }
      return;
    }
    const action = {
      r: actions.reload,
      b: actions.togglePanel,
      c: actions.toggleChangesOnly,
      "/": actions.focusFilter,
      n: () => actions.change(1),
      p: () => actions.change(-1),
      j: () => actions.file(1),
      k: () => actions.file(-1),
      u: actions.cycleView,
      e: actions.toggleWhole,
      w: actions.toggleWrap,
      v: actions.toggleRendered,
      "?": actions.toggleHelp,
    }[event.key];
    if (!action) return;
    event.preventDefault();
    action();
  });
}
