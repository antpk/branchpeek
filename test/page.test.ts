import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

// Needs `npm run build:page` first.
const dist = new URL("../page/dist/", import.meta.url);

test("the built page loads its script as a module", () => {
  const html = readFileSync(new URL("index.html", dist), "utf8");
  assert.match(html, /<title>Branchpeek<\/title>/);
  assert.match(html, /<script type="module" src="\/main\.js"><\/script>/);
  assert.ok(existsSync(new URL("main.js", dist)));
});

// Runs the built script against a stand-in page and server. `run` makes each
// import a new one, so that the script runs again.
async function runScript(run: string, reply: Response) {
  const heading = { textContent: "Branchpeek" };
  const status = { textContent: "" };
  const document = {
    title: "Branchpeek",
    querySelector: (selector: string) => (selector === "h1" ? heading : null),
    getElementById: (id: string) => (id === "status" ? status : null),
  };
  const asked: string[] = [];
  const fetch = async (url: string) => {
    asked.push(url);
    return reply;
  };
  const real = globalThis.fetch;
  Object.assign(globalThis, { document, fetch });
  try {
    await import(new URL(`main.js?${run}`, dist).href);
  } finally {
    Object.assign(globalThis, { fetch: real });
    Reflect.deleteProperty(globalThis, "document");
  }
  assert.deepEqual(asked, ["facts"]);
  return { heading, status, document };
}

test("the built script shows the folder and names it in the title", async () => {
  const path = ["", "made-up", "sample-branch"].join("/");
  const page = await runScript("open", Response.json({ path }));
  assert.equal(page.heading.textContent, path);
  assert.equal(page.document.title, "sample-branch · Branchpeek");
});

test("the built script says when the folder is not open", async () => {
  const page = await runScript("closed", new Response("", { status: 404 }));
  assert.equal(page.heading.textContent, "Branchpeek");
  assert.match(page.status.textContent, /not open/);
  assert.equal(page.document.title, "Branchpeek");
});
