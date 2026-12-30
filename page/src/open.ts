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
async function ask(path: string): Promise<Answer> {
  const response = await fetch(path, { cache: "no-store" });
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

async function enter(): Promise<void> {
  const answer = await ask("enter");
  if (went(answer)) return;
  show(answer.list ?? []);
  // Once: a click that comes late still moves this tab. If it fails, the list
  // stays.
  went(await ask(`listen/${answer.since}`).catch(() => ({})));
}

enter().catch(() => {
  const status = document.getElementById("opening");
  if (status)
    status.textContent = "Branchpeek did not answer. Reload to retry.";
});
