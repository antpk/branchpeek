import { getFacts, getList, sentenceFor } from "./api.ts";
import { setUpPicker } from "./compare.ts";
import { showHeader } from "./header.ts";
import { setUpKeys } from "./keys.ts";
import { type Pane, setUpPane } from "./pane.ts";
import { loadSettings, saveSettings, setUpPanel } from "./panel.ts";
import { setUpTree } from "./tree.ts";
import { type Comparison, listRoute } from "./view.ts";

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`no element ${id}`);
  return found as T;
}

const settings = loadSettings();
const panel = setUpPanel(
  element("main"),
  element("splitter"),
  element<HTMLButtonElement>("panel-toggle"),
  settings,
);
const note = element("tree-note");
const tree = setUpTree(
  element("tree"),
  element("count"),
  note,
  settings.changesOnly,
  (chosen) => void pane.showChosen(chosen),
);
const pane: Pane = setUpPane(settings, {
  stepFile: (direction) => tree.step(direction),
  save: () => saveSettings(settings),
});

const changesOnly = element<HTMLInputElement>("changes-only");
const filter = element<HTMLInputElement>("filter");
const setChangesOnly = (on: boolean) => {
  changesOnly.checked = on;
  settings.changesOnly = on;
  saveSettings(settings);
  tree.setChangesOnly(on);
};
changesOnly.checked = settings.changesOnly;
changesOnly.addEventListener("change", () =>
  setChangesOnly(changesOnly.checked),
);
filter.addEventListener("input", () => tree.setFilter(filter.value));
filter.addEventListener("keydown", (event) => {
  if (event.key === "Enter") tree.chooseMatch();
  else if (event.key === "ArrowDown") tree.focus();
  else return;
  event.preventDefault();
});
setUpKeys(filter, {
  togglePanel: panel.toggle,
  toggleChangesOnly: () => setChangesOnly(!settings.changesOnly),
  focusFilter: () => {
    panel.show();
    filter.focus();
    filter.select();
  },
  leaveFilter: () => {
    filter.value = "";
    tree.setFilter("");
    tree.focus();
  },
  change: pane.change,
  file: (direction) => void tree.step(direction),
  cycleView: pane.cycleView,
  toggleWhole: pane.toggleWhole,
  toggleHelp: () => element("keys-help").togglePopover(),
});

// Answers may arrive in another order than they were asked for.
let latest = 0;
async function load(comparison: Comparison): Promise<void> {
  const asked = ++latest;
  note.textContent = "Loading…";
  element("panel").setAttribute("aria-busy", "true");
  try {
    const list = await getList(listRoute(comparison));
    if (asked !== latest) return;
    tree.load(list);
  } catch (error) {
    if (asked !== latest) return;
    tree.clear();
    note.textContent = sentenceFor(error);
  }
  element("panel").removeAttribute("aria-busy");
}

void pane.showChosen(null);
try {
  const facts = await getFacts();
  showHeader(
    element("repository"),
    element("branch"),
    element("folder"),
    facts,
  );
  setUpPicker(
    {
      uncommitted: element<HTMLButtonElement>("mode-uncommitted"),
      branch: element<HTMLButtonElement>("mode-branch"),
      target: element<HTMLSelectElement>("target"),
      sentence: element("sentence"),
      reason: element("branch-reason"),
    },
    facts,
    (comparison) => void load(comparison),
  );
} catch (error) {
  note.textContent = sentenceFor(error);
}
