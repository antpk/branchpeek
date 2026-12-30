// The folder must be plain to see, on the page and in the tab's title: it is how
// a tab that was sent to the wrong one is noticed.
// Only what is used of the page and of `fetch`, so that a test can stand in.
type Page = {
  title: string;
  querySelector(selector: string): { textContent: string | null } | null;
  getElementById(id: string): { textContent: string | null } | null;
};
type Reply = { ok: boolean; status: number; json(): Promise<unknown> };

export async function showFolder(
  page: Page,
  get: (url: string) => Promise<Reply>,
): Promise<void> {
  const show = (folder: string, note: string) => {
    const heading = page.querySelector("h1");
    const status = page.getElementById("status");
    if (heading) heading.textContent = folder;
    if (status) status.textContent = note;
  };
  try {
    // Relative to the folder's own address, which ends in a slash.
    const response = await get("facts");
    if (!response.ok) throw new Error(`${response.status}`);
    const { path } = (await response.json()) as { path: string };
    const name = path.split("/").filter(Boolean).pop() ?? path;
    page.title = `${name} · Branchpeek`;
    show(path, "This is a placeholder. The page comes in a later part.");
  } catch {
    show(
      "Branchpeek",
      "This folder is not open. Run branchpeek in that folder, then reload.",
    );
  }
}
