import { failureOf, getFacts, getList } from "./api.ts";
import { setUpPicker } from "./compare.ts";
import { createRunner, keepShown, STALE_TRIES } from "./fresh.ts";
import { showHeader } from "./header.ts";
import { setUpKeys } from "./keys.ts";
import { type Pane, setUpPane } from "./pane.ts";
import { loadPlace, loadSettings, saveSettings, setUpPanel } from "./panel.ts";
import { sideLabels } from "./sides.ts";
import { setText } from "./text.ts";
import { setUpTree } from "./tree.ts";
import { listRoute } from "./view.ts";

/** An answer this fast shows no sign of loading, in milliseconds. */
const QUIET = 400;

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
const tree = setUpTree(
  element("tree"),
  element("count"),
  element("tree-note"),
  settings.changesOnly,
  (chosen, empty) => void pane.showChosen(chosen, empty),
  (previous, next) => pane.steps(previous, next),
  loadPlace(),
);
const loading = element("loading");
const problem = element("problem");

/** The list the tree shows: the comparison it answers. */
let shownRoute: string | null = null;
let shownFacts = "";
let staleTries = 0;
/** Why the list could not be read again, or nothing. */
let listProblem = "";
/** True while the banner is about a file and not the list. */
let fileFailed = false;

/** Says what is wrong with the list, or with nothing clears the banner. */
function listSays(text: string): void {
  listProblem = text;
  fileFailed = false;
  setText(problem, text);
}

const picker = setUpPicker(
  {
    uncommitted: element<HTMLButtonElement>("mode-uncommitted"),
    branch: element<HTMLButtonElement>("mode-branch"),
    target: element<HTMLSelectElement>("target"),
    sentence: element("sentence"),
    reason: element("branch-reason"),
  },
  () => run("replace"),
);

async function load(signal: AbortSignal): Promise<void> {
  const slow = setTimeout(() => setText(loading, "Loading…"), QUIET);
  // Until the facts say otherwise, the question is the one already answered.
  let route = shownRoute;
  // Names the branch of the new facts: only once what is under it does too.
  let showWhere = () => {};
  try {
    const facts = await getFacts(signal);
    if (signal.aborted) return;
    showWhere = () => {
      picker.draw();
      const seen = JSON.stringify(facts);
      if (seen === shownFacts) return;
      shownFacts = seen;
      showHeader(
        element("repository"),
        element("branch"),
        element("folder"),
        facts,
      );
    };
    const comparison = picker.update(facts);
    route = listRoute(comparison);
    const list = await getList(route, signal);
    if (signal.aborted) return;
    showWhere();
    listSays("");
    pane.compare(sideLabels(facts.head.kind, comparison));
    tree.load(list, route === shownRoute);
    shownRoute = route;
  } catch (error) {
    if (signal.aborted) return;
    const { kind, message } = failureOf(error);
    if (keepShown(kind, shownRoute !== null && route === shownRoute)) {
      listSays(`${message} What is shown may be out of date.`);
      pane.outdated(message);
    } else {
      showWhere();
      listSays("");
      shownRoute = null;
      tree.clear();
      void pane.showChosen(null, message);
    }
  } finally {
    clearTimeout(slow);
    if (!signal.aborted) setText(loading, "");
  }
}

const run = createRunner(load, () => performance.now());
const reload = (reason: "auto" | "manual") => {
  // An automatic one may not even run, and must not renew the tries.
  if (reason === "manual") staleTries = 0;
  run(reason);
};

const pane: Pane = setUpPane(settings, {
  stepFile: (direction) => tree.step(direction),
  openFile: (number) => tree.open(number),
  save: () => saveSettings(settings),
  stale: () => {
    if (staleTries >= STALE_TRIES) return false;
    staleTries++;
    run("replace");
    return true;
  },
  read: () => {
    staleTries = 0;
    if (fileFailed) listSays(listProblem);
  },
  failed: (message) => {
    fileFailed = true;
    setText(problem, `${message} What is shown may be out of date.`);
  },
  reload: () => reload("manual"),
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
  reload: () => reload("manual"),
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
  toggleWrap: pane.toggleWrap,
  toggleRendered: pane.toggleRendered,
  toggleHelp: () => element("keys-help").togglePopover(),
  helpOpen: () => element("keys-help").matches(":popover-open"),
});

element("reload").addEventListener("click", () => reload("manual"));
window.addEventListener("focus", () => reload("auto"));
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") reload("auto");
});

run("manual");
