// The folder must be plain to see, on the page and in the tab's title: it is how
// a tab that was sent to the wrong one is noticed.
const heading = document.querySelector("h1");
const status = document.getElementById("status");

function show(folder: string, note: string): void {
  if (heading) heading.textContent = folder;
  if (status) status.textContent = note;
}

try {
  // Relative to the folder's own address, which ends in a slash.
  const response = await fetch("facts");
  if (!response.ok) throw new Error(`${response.status}`);
  const { path } = (await response.json()) as { path: string };
  const name = path.split("/").filter(Boolean).pop() ?? path;
  document.title = `${name} · Branchpeek`;
  show(path, "This is a placeholder. The page comes in a later part.");
} catch {
  show(
    "Branchpeek",
    "This folder is not open. Run branchpeek in that folder, then reload.",
  );
}
