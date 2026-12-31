// The page at the entrance: asks the server where this tab belongs, and goes
// there or lists the open folders. A separate script: it uses nothing else.

interface Folder {
  url: string;
  repository: string;
  branch: string;
  path: string;
  clicked: boolean;
}

interface Answer {
  go?: string;
  list?: Folder[];
  since?: number;
}

// Relative, so it keeps the key of this page's address.
async function ask(path: string, signal?: AbortSignal): Promise<Answer> {
  const response = await fetch(path, { cache: "no-store", signal });
  if (!response.ok) throw new Error(`${response.status}`);
  return (await response.json()) as Answer;
}

// In place of this page, so that Back does not return to the entrance.
function went({ go }: Answer): boolean {
  if (go !== undefined) location.replace(go);
  return go !== undefined;
}

function element(tag: string, text: string, className = ""): HTMLElement {
  const made = document.createElement(tag);
  made.textContent = text;
  made.className = className;
  return made;
}

function item(folder: Folder): HTMLElement {
  const link = document.createElement("a");
  link.href = folder.url;
  // A plain click replaces this page too; with a modifier it opens as usual.
  link.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    location.replace(folder.url);
  });
  if (folder.repository === "") {
    link.append(element("span", folder.path, "folder-name"));
  } else {
    const name = `${folder.repository} · ${folder.branch}`;
    link.append(element("span", name, "folder-name"));
    link.append(element("span", folder.path, "folder-path"));
  }
  const entry = document.createElement("li");
  entry.append(link);
  if (folder.clicked) {
    entry.append(element("span", "just clicked", "folder-clicked"));
  }
  return entry;
}

function show(folders: Folder[]): void {
  document.title = "Branchpeek: open folders";
  let content: HTMLElement;
  if (folders.length === 0) {
    content = element("p", "No folder is open. Run ");
    content.append(element("code", "branchpeek"), " in one, then reload.");
  } else {
    content = element("ul", "", "folders");
    content.append(...folders.map(item));
  }
  document.body.replaceChildren(element("h1", "Open folders"), content);
}

/** How long after the first ask a tab still asks for a click, in milliseconds. */
const LISTENING = 60_000;

/**
 * One answer, which may move this tab. Each ask holds a connection, and a
 * browser has few for all tabs: a hidden tab gives its own up until seen again.
 * If it fails, the list stays.
 */
function listen(since: number | undefined): void {
  const until = Date.now() + LISTENING;
  let asking: AbortController | null = null;
  let over = false;
  const turn = () => {
    if (document.visibilityState === "hidden") {
      asking?.abort();
      asking = null;
    } else if (!asking && !over && Date.now() < until) {
      const mine = new AbortController();
      asking = mine;
      ask(`listen/${since}`, mine.signal)
        .then(went)
        .catch(() => {})
        .finally(() => {
          if (!mine.signal.aborted) over = true;
        });
    }
  };
  document.addEventListener("visibilitychange", turn);
  turn();
}

async function enter(): Promise<void> {
  const answer = await ask("enter");
  if (went(answer)) return;
  show(answer.list ?? []);
  // A click that comes late still moves this tab.
  listen(answer.since);
}

enter().catch(() => {
  const status = document.getElementById("opening");
  if (status)
    status.textContent = "Branchpeek did not answer. Reload to retry.";
});
