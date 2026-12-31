// "Where am I": repository, branch and folder, on the page and in the tab.

import type { Facts } from "./model.ts";
import { pageTitle } from "./view.ts";

/** The path in two parts, so that a long one loses its middle, not its end. */
function showPath(into: HTMLElement, path: string): void {
  const names = path.split("/");
  const cut = Math.max(names.length - 2, 0);
  const head = document.createElement("span");
  head.className = "path-head";
  head.textContent = names.slice(0, cut).join("/");
  const tail = document.createElement("span");
  tail.className = "path-tail";
  tail.textContent = (cut > 0 ? "/" : "") + names.slice(cut).join("/");
  into.replaceChildren(head, tail);
  into.title = path;
}

export function showHeader(
  repository: HTMLElement,
  branch: HTMLElement,
  folder: HTMLElement,
  facts: Facts,
): void {
  const { kind, name } = facts.head;
  repository.textContent = facts.name;
  repository.title = facts.folder;
  branch.textContent =
    kind === "detached" ? `detached at ${name.slice(0, 7)}` : name;
  branch.title = name;
  showPath(folder, facts.folder);
  document.title = pageTitle(facts);
}
