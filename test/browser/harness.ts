// What the browser tests share: the built program on a made-up repository, a
// real browser whose every request is recorded, and the steps taken in it.
//
// The program's addresses hold its key: nothing may print one, so every failure
// is reported through `redact`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { ensureBrowser } from "../../scripts/browser.ts";
import { type Browser, startBrowser } from "./devtools.ts";

const binary = resolve(
  import.meta.dirname,
  "../..",
  process.env.CARGO_TARGET_DIR ?? "target",
  "release/branchpeek",
);

/** A plain picture of one grey. */
export function png(width: number, height: number, grey: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const made = Buffer.alloc(body.length + 8);
    made.writeUInt32BE(data.length, 0);
    body.copy(made, 4);
    made.writeUInt32BE(crc32(body), body.length + 4);
    return made;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits for a grey dot
  const rows = Buffer.alloc((width + 1) * height, grey);
  for (let row = 0; row < height; row++) rows[row * (width + 1)] = 0;
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

export type Files = Record<string, string | Buffer>;

export type Sample = {
  /** The first commit, on `main`. */
  before: Files;
  /** The second, on a branch: what differs or is new. */
  after: Files;
  /** Written last and committed nowhere. */
  loose?: Files;
};

/** Where the program listens, and its key. */
export type Own = { origin: string; key: string };

async function repository(root: string, sample: Sample): Promise<void> {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      stdio: "ignore",
      env: {
        PATH: process.env.PATH,
        HOME: dirname(root),
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
    });
  const write = async (files: Files) => {
    for (const [name, content] of Object.entries(files)) {
      await writeFile(join(root, name), content);
    }
  };
  const commit = () => {
    git("add", "-A");
    git("commit", "-q", "-m", "Made-up sample");
  };
  await mkdir(root);
  git("init", "-q", "-b", "main");
  git("config", "user.name", ["Test", "Person"].join(" "));
  git("config", "user.email", ["tester", "example.com"].join("@"));
  await write(sample.before);
  commit();
  git("switch", "-q", "-c", "feature");
  await write(sample.after);
  commit();
  await write(sample.loose ?? {});
}

/** Every element that matches, in the page and in its shadow roots. */
const DEEP = `const deep = (selector, root = document) => [
  ...root.querySelectorAll(selector),
  ...[...root.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? deep(selector, e.shadowRoot) : []),
];`;

export const inPage = (body: string) => `(() => { ${DEEP} ${body} })()`;

export const rows = inPage(
  `return deep('[role="treeitem"]').map((e) => e.getAttribute('aria-label') ?? e.textContent.trim());`,
);

/** The middle of what an expression finds, brought into view. */
const middle = (found: string) =>
  inPage(`const e = ${found};
    if (!e) return null;
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    return r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;`);

export async function click(browser: Browser, found: string, what: string) {
  const at = await browser.page.waitFor(middle(found), what);
  await browser.page.clickAt(at.x, at.y);
}

export const row = (name: string) =>
  `deep('[role="treeitem"]').find((e) => (e.getAttribute('aria-label') ?? e.textContent).includes(${JSON.stringify(name)}))`;

export async function choose(browser: Browser, name: string) {
  await click(browser, row(name), `the row ${name}`);
  await browser.page.waitFor(
    `document.getElementById('file-path').textContent === ${JSON.stringify(name)}`,
  );
}

export const pause = (time: number) =>
  new Promise((done) => setTimeout(done, time));

export const INLINE_STYLE =
  /^Applying inline style violates .*'style-src 'self''/;
export const REFUSED =
  /violates the following Content Security Policy directive/;

/** A console error that is expected. */
export type Expected = (text: string, url: string) => boolean;

/**
 * The tree (@pierre/trees) and the diff component (@pierre/diffs) add `<style>`
 * elements to their shadow roots: a measured scroll bar width, an empty style
 * for the tree's guide lines, and the code theme's CSS. The page's
 * `style-src 'self'` refuses them on purpose; page/src/style.css holds the
 * theme's colours instead, and test/page.test.ts keeps those equal.
 */
export const COMPONENT_STYLES: Expected = (text, url) =>
  INLINE_STYLE.test(text) && url.endsWith("/main.js");

export type Run = {
  browser: Browser;
  /** The trap's address: the proxy, and the "outside" server. */
  trap: string;
  /** What reached the trap. */
  hits: string[];
  own: Own;
  /** Opens the sample folder, as a click and then the entrance do. */
  open(): Promise<void>;
  redact(text: string): string;
};

/**
 * Starts the program and the browser on the sample that `make` gives, runs
 * `scenario`, and takes both down with every temporary file.
 */
export async function withSample(
  t: TestContext,
  make: (trap: string, own: Own) => Sample,
  scenario: (run: Run) => Promise<void>,
): Promise<void> {
  assert.ok(existsSync(binary), "build first: cargo build --release --locked");
  const chrome = await ensureBrowser();

  // Short, because the control socket's path has a small limit.
  const root = await mkdtemp(join(tmpdir(), "bpb-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  // Both the proxy and the "outside" server: whatever arrives has leaked.
  const hits: string[] = [];
  const trap = createServer((request, response) => {
    hits.push(request.url ?? "");
    response.setHeader("Content-Type", "text/html");
    response.end("<script>console.log('bp-mark')</script>");
  });
  trap.on("connect", (request, socket) => {
    hits.push(request.url ?? "");
    socket.destroy();
  });
  await new Promise<void>((done) => trap.listen(0, "127.0.0.1", done));
  t.after(() => {
    trap.closeAllConnections();
    trap.close();
  });
  const trapAddress = `127.0.0.1:${(trap.address() as { port: number }).port}`;

  await mkdir(join(root, "home"));
  const branchpeek = (...args: string[]) =>
    execFileSync(binary, args, {
      cwd: root,
      encoding: "utf8",
      timeout: 20_000,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        HOME: join(root, "home"),
        BRANCHPEEK_STATE_DIR: join(root, "s"),
        BRANCHPEEK_PORT: "0",
      },
    }).trim();

  const own: Own = { origin: "", key: "" };
  const redact = (text: string) =>
    own.origin
      ? text.replaceAll(own.key, "KEY").replaceAll(own.origin, "SERVER")
      : text;
  let browser: Browser | null = null;
  try {
    const entrance = new URL(branchpeek("url"));
    own.origin = entrance.origin;
    own.key = entrance.pathname.split("/")[1] as string;
    const repo = join(root, "sample");
    await repository(repo, make(`http://${trapAddress}`, own));
    const started = await startBrowser(chrome, {
      address: trapAddress,
      direct: entrance.host,
    });
    browser = started;
    const open = async () => {
      await started.page.look(1400, "light");
      // The entrance leads to the folder that was just clicked.
      branchpeek("--click", repo);
      await started.page.goto(entrance.href);
      await started.page.waitFor(
        "location.pathname.includes('/f/')",
        "the folder's page",
      );
    };
    await scenario({
      browser: started,
      trap: trapAddress,
      hits,
      own,
      open,
      redact,
    });
  } catch (error) {
    const seen = browser?.seen.errors.map((e) => `\n  ${e.text} (${e.url})`);
    // Not the error itself: its fields could hold an address.
    throw new Error(
      redact(`${(error as Error).stack}\nbrowser errors:${seen?.join("")}`),
    );
  } finally {
    try {
      await browser?.close();
    } finally {
      branchpeek("stop");
    }
  }
}

/** Nothing ran, nothing was asked of anyone else, nothing complained. */
export function check(
  { browser: { seen }, hits, own, redact }: Run,
  expected: Expected[],
  /**
   * Addresses that the browser records and then does not send, without saying
   * that the policy refused them. That nothing was sent, the trap shows.
   */
  unsent: (url: string) => boolean = () => false,
) {
  assert.deepEqual(hits, [], "nothing reaches the outside");
  // What the policy refused was never sent: the trap saw nothing of it, and
  // each refusal is a console error that must be one of the expected.
  const elsewhere = seen.requests
    .filter(({ refused }) => !refused)
    .map(({ url }) => url)
    .filter(
      (url) =>
        !/^(data|blob|about):/.test(url) &&
        !unsent(url) &&
        new URL(url).origin !== own.origin,
    );
  assert.deepEqual(elsewhere.map(redact), [], "only the server is asked");
  assert.ok(seen.requests.length > 10, "requests are recorded");
  assert.deepEqual(seen.said.map(redact), [], "nothing from a file runs");
  assert.deepEqual(seen.popups.map(redact), [], "no window is opened");
  const unexpected = seen.errors.filter(
    ({ text, url }) => !expected.some((one) => one(text, url)),
  );
  assert.deepEqual(
    unexpected.map((e) => redact(`${e.text} (${e.url})`)),
    [],
    "no unexpected errors",
  );
}

/** A leak would be seen: both kinds of outside address reach the trap. */
export async function controls({ browser: { page, seen }, trap, hits }: Run) {
  for (const url of [
    `http://${trap}/control`,
    "http://outside.invalid/control",
  ]) {
    await page.goto(url);
    assert.ok(hits.includes(url), `the trap sees ${url}`);
    assert.ok(
      seen.requests.some((made) => made.url === url && !made.refused),
      `the record holds ${url}`,
    );
  }
  assert.ok(seen.said.includes("bp-mark"), "a script's mark is seen");
}
