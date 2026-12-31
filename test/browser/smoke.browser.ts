// The built program in a real browser, on a made-up repository: the page works,
// and nothing from a reviewed file runs or is fetched from anywhere else.
// Run with `npm run test:browser`, after `cargo build --release`.
//
// The program's addresses hold its key: nothing here may print one, so every
// failure is reported through `redact`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { TOO_MUCH } from "../../page/src/markdown-rules.ts";
import { ensureBrowser } from "../../scripts/browser.ts";
import { type Browser, startBrowser } from "./devtools.ts";

const binary = resolve(
  import.meta.dirname,
  "../..",
  process.env.CARGO_TARGET_DIR ?? "target",
  "release/branchpeek",
);

/** A plain picture of one grey. */
function png(width: number, height: number, grey: number): Buffer {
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

const fence = "```";
const mermaid = (...lines: string[]) =>
  [`${fence}mermaid`, ...lines, fence, ""].join("\n");

function readme(word: string): string {
  return [
    `# Sample ${word}`,
    "",
    "![A grey square](picture.png)",
    "",
    "| Fruit | Count |",
    "| --- | --- |",
    `| ${word} apple | 3 |`,
    "",
    mermaid("flowchart LR", `  A[${word}] --> B[Done]`),
    `${fence}text\n${"made-up ".repeat(60)}\n${fence}\n`,
    ...Array.from({ length: 80 }, (_, i) => `Made-up paragraph ${i}.\n`),
  ].join("\n");
}

/** A table of 200 rows, of which the 150th differs. */
const table = (changed: string) =>
  [
    "name,amount",
    ...Array.from({ length: 200 }, (_, i) =>
      i === 150 ? changed : `item ${i},${i}`,
    ),
    "",
  ].join("\n");

/** A mind map near the most that is drawn: a second or so of work. */
const mindmap = (tag: string) =>
  [
    "mindmap",
    "  root((made up))",
    ...Array.from(
      { length: 196 },
      (_, i) => `${"  ".repeat(2 + (i % 4))}node ${tag} ${i}`,
    ),
    "",
  ].join("\n");

/** A block diagram near the most that is drawn. */
const blocks = (tag: string) =>
  [
    "block-beta",
    "  columns 6",
    ...Array.from({ length: 590 }, (_, i) => `  ${tag}${i}["made up ${i}"]`),
    "",
  ].join("\n");

const HEAVY: Record<string, string> = {
  "heavy-a.mmd": mindmap("a"),
  "heavy-b.mmd": blocks("b"),
  "heavy-c.mmd": mindmap("c"),
  "heavy-d.mmd": blocks("d"),
  "heavy-light.mmd": "flowchart LR\n  A --> B\n",
};

/** Drawn taller than a frame may be. */
const TALL = [
  "flowchart TD",
  ...Array.from({ length: 80 }, (_, i) => `  A${i} --> A${i + 1}`),
  "",
].join("\n");

/** Files that cannot be shown whole, each with the sentence that says so. */
function limits(): Record<string, string> {
  return {
    "limit-faulty.mmd": "flowchart LR\n  A --> --> [\n",
    "limit-oversized.mmd": [
      "flowchart LR",
      ...Array.from({ length: 700 }, (_, i) => `  A${i} --> B`),
      "",
    ].join("\n"),
    "limit-rows.csv": [
      "name,amount",
      ...Array.from({ length: 1005 }, (_, i) => `item ${i},${i}`),
      "",
    ].join("\n"),
    // Within every size limit, and half a minute of the lexer's work.
    "limit-slow.md": `${"*a ".repeat(87_000)}${"b* ".repeat(87_000)}`,
  };
}

/** Everything here would leave a mark or ask `trap` if it ran or loaded. */
function hostile(trap: string): Record<string, string> {
  const run = `console.log('bp-mark');alert('bp-mark');new Image().src='${trap}/ran'`;
  const away = "http://outside.invalid";
  return {
    "hostile.md": [
      "# Hostile",
      "",
      `<script>${run}</script>`,
      "",
      `<img src="x" onerror="${run}">`,
      "",
      `<iframe src="${trap}/iframe"></iframe>`,
      "",
      `<link rel="stylesheet" href="${trap}/link.css">`,
      "",
      `<style>@import url(${trap}/import.css); body { background: url(${trap}/background.png) }</style>`,
      "",
      `<meta http-equiv="refresh" content="0;url=${trap}/refresh">`,
      "",
      `Click [plain script link](javascript:alert('bp-mark')) here.`,
      "",
      `Or [coded script link](javascript&#58;alert('bp-mark')) here.`,
      "",
      `Or [data link](data:text/html,<script>alert('bp-mark')</script>) here.`,
      "",
      `![remote picture](${trap}/remote.png)`,
      `![other host](//outside.invalid/relative.png)`,
      `![reference picture][far]`,
      "![hostile drawing](hostile.svg)",
      "",
      `[far]: ${away}/reference.png`,
      "",
      mermaid(
        "flowchart LR",
        "  A[Script click] --> B[Call click]",
        `  click A href "javascript:alert('bp-mark')"`,
        `  click B call alert("bp-mark")`,
      ),
      mermaid(
        `%%{init: {"securityLevel": "loose", "htmlLabels": true, "themeCSS": "svg { background: url(${trap}/theme.png) }"}}%%`,
        "flowchart LR",
        `  A["<img src='${trap}/label.png' onerror='alert(1)'>label"] --> B[Linked]`,
        `  click B "${trap}/clicked" _blank`,
      ),
      mermaid(
        "flowchart LR",
        `  A@{ img: "${trap}/shape.png", label: "Shape", w: 60, h: 60 }`,
      ),
    ].join("\n"),
    "hostile.svg": [
      `<?xml-stylesheet href="${trap}/sheet.css" type="text/css"?>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" onload="${run}">`,
      `<script>${run}</script>`,
      `<style>@import url(${trap}/svg.css); circle { fill: url(${trap}/fill.svg#a) }</style>`,
      `<image href="${trap}/svg-image.png" width="10" height="10"/>`,
      `<image href="//outside.invalid/svg-relative.png" width="10" height="10"/>`,
      `<foreignObject width="20" height="20"><img xmlns="http://www.w3.org/1999/xhtml" src="${trap}/foreign.png" onerror="${run}"/></foreignObject>`,
      `<rect x="20" y="20" width="100" height="60" onclick="${run}"/>`,
      `<circle cx="200" cy="50" r="20"/>`,
      `<a href="javascript:alert('bp-mark')"><rect x="20" y="100" width="100" height="60" fill="green"/></a>`,
      "</svg>",
      "",
    ].join("\n"),
    "hostile.csv": [
      "formula,markup,script",
      `"=HYPERLINK(""${trap}/formula"",""x"")",<img src=${trap}/cell.png onerror=alert(1)>,<script>alert('bp-mark')</script>`,
      "",
    ].join("\n"),
  };
}

async function repository(root: string, trap: string): Promise<void> {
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
  const write = async (files: Record<string, string | Buffer>) => {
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
  await write({
    "README.md": readme("first"),
    "data.csv": table("pear,1"),
    "picture.png": png(40, 40, 80),
    "app.ts": "export const greeting = 'old made-up sample';\n",
    "unchanged.txt": "Nothing happens here.\n",
  });
  commit();
  git("switch", "-q", "-c", "feature");
  await write({
    "README.md": readme("second"),
    "data.csv": table('plum,"=1+2"'),
    "picture.png": png(60, 60, 160),
    "app.ts": "export const greeting = 'new made-up sample';\n",
    ...hostile(trap),
    ...HEAVY,
    // A picture, and nothing else that is drawn after the text.
    "pictured.md": "# Pictured\n\n![made-up square](picture.png)\n",
    "tall.mmd": TALL,
    ...limits(),
  });
  commit();
}

/** Every element that matches, in the page and in its shadow roots. */
const DEEP = `const deep = (selector, root = document) => [
  ...root.querySelectorAll(selector),
  ...[...root.querySelectorAll('*')].flatMap((e) => e.shadowRoot ? deep(selector, e.shadowRoot) : []),
];`;

const inPage = (body: string) => `(() => { ${DEEP} ${body} })()`;

const rows = inPage(
  `return deep('[role="treeitem"]').map((e) => e.getAttribute('aria-label') ?? e.textContent.trim());`,
);

/** The middle of what an expression finds, brought into view. */
const middle = (found: string) =>
  inPage(`const e = ${found};
    if (!e) return null;
    e.scrollIntoView({ block: 'center' });
    const r = e.getBoundingClientRect();
    return r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;`);

async function click(browser: Browser, found: string, what: string) {
  const at = await browser.page.waitFor(middle(found), what);
  await browser.page.clickAt(at.x, at.y);
}

const row = (name: string) =>
  `deep('[role="treeitem"]').find((e) => (e.getAttribute('aria-label') ?? e.textContent).includes(${JSON.stringify(name)}))`;

async function choose(browser: Browser, name: string) {
  await click(browser, row(name), `the row ${name}`);
  await browser.page.waitFor(
    `document.getElementById('file-path').textContent === ${JSON.stringify(name)}`,
  );
}

/** Each diagram has been drawn, or says why not. */
const diagramsSettled = (count: number) => `(() => {
  const all = [...document.querySelectorAll('#rendered .diagram')];
  all.find((d) => !d.querySelector('iframe:not(.drawing), .diagram-note'))?.scrollIntoView();
  return all.length === ${count} && all.every((d) => d.querySelector('iframe:not(.drawing), .diagram-note'));
})()`;

const pictures = (selector: string, count: number) => `(() => {
  const all = [...document.querySelectorAll('#rendered ${selector}')];
  return all.length === ${count} && all.every((i) => i.complete && i.naturalWidth > 0);
})()`;

const pause = (time: number) => new Promise((done) => setTimeout(done, time));

const INLINE_STYLE = /^Applying inline style violates .*'style-src 'self''/;
const REFUSED = /violates the following Content Security Policy directive/;
const PICTURE_ADDRESS = /\/bytes\/\d+\/\d+\/new$/;

/**
 * The console errors that are expected, each with its reason. Anything else
 * fails.
 */
const EXPECTED: ((text: string, url: string) => boolean)[] = [
  // The tree (@pierre/trees) and the diff component (@pierre/diffs) add
  // `<style>` elements to their shadow roots: a measured scroll bar width, an
  // empty style for the tree's guide lines, and the code theme's CSS. The
  // page's `style-src 'self'` refuses them on purpose; page/src/style.css holds
  // the theme's colours instead, and test/page.test.ts keeps those equal.
  (text, url) => INLINE_STYLE.test(text) && url.endsWith("/main.js"),
  // The hostile diagram's image shape: Mermaid loads the picture to measure it,
  // and the frame's `img-src data:` refuses.
  (text, url) =>
    url.endsWith("/diagram") &&
    REFUSED.test(text) &&
    text.includes("/shape.png'"),
  // The hostile SVG opened at its own address: its `sandbox; default-src
  // 'none'` refuses its scripts, its script link and all it wants to load.
  (text, url) =>
    PICTURE_ADDRESS.test(url) &&
    (REFUSED.test(text) || text.startsWith("Blocked script execution in ")),
];

test("the page works in a real browser, and nothing reviewed runs or loads", {
  timeout: 120_000,
}, async (t) => {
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

  const repo = join(root, "sample");
  await repository(repo, `http://${trapAddress}`);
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

  let key = "";
  let origin = "";
  const redact = (text: string) =>
    origin ? text.replaceAll(key, "KEY").replaceAll(origin, "SERVER") : text;
  let browser: Browser | null = null;
  try {
    const entrance = new URL(branchpeek("url"));
    origin = entrance.origin;
    key = entrance.pathname.split("/")[1] as string;
    browser = await startBrowser(chrome, {
      address: trapAddress,
      direct: entrance.host,
    });
    await scenario(browser, () => branchpeek("--click", repo), entrance.href);
    check(browser, origin, hits, redact);
    await controls(browser, trapAddress, hits);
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
});

async function scenario(
  browser: Browser,
  clickFolder: () => void,
  entrance: string,
) {
  const { page, seen } = browser;
  await page.look(1400, "light");

  // The entrance leads to the folder that was just clicked.
  clickFolder();
  await page.goto(entrance);
  await page.waitFor("location.pathname.includes('/f/')", "the folder's page");

  // The tree.
  await page.waitFor(
    `${rows}.some((r) => r.includes('unchanged.txt'))`,
    "the tree",
  );

  // A file and its code.
  await choose(browser, "app.ts");
  await page.waitFor(
    inPage(
      `return deep('[data-line]', document.getElementById('code')).some((e) => e.textContent.includes('new made-up sample'));`,
    ),
    "the code",
  );

  // Changes only.
  await click(
    browser,
    "document.getElementById('changes-only')",
    "changes only",
  );
  await page.waitFor(`!${rows}.some((r) => r.includes('unchanged.txt'))`);
  await page.waitFor(`${rows}.some((r) => r.includes('app.ts'))`);

  // Rendered Markdown: its picture, table and diagram, both sides.
  await choose(browser, "README.md");
  await click(browser, "document.getElementById('as-rendered')", "Rendered");
  await page.waitFor(pictures(".md-picture img", 2), "the pictures");
  await page.waitFor(diagramsSettled(2), "the diagrams");
  assert.equal(
    await page.evaluate(
      "document.querySelectorAll('#rendered .diagram iframe:not(.drawing)').length",
    ),
    2,
    "both diagrams draw",
  );
  assert.equal(
    await page.evaluate(
      "[...document.querySelectorAll('#rendered td')].filter((td) => td.textContent.endsWith(' apple')).length",
    ),
    2,
  );

  // A table.
  await choose(browser, "data.csv");
  await page.waitFor(
    "[...document.querySelectorAll('#rendered .sheet td')].some((td) => td.textContent === '=1+2')",
    "the table",
  );
  await hiddenCode(browser);

  // A picture, old and new.
  await choose(browser, "picture.png");
  await page.waitFor(pictures(".picture img", 2), "both pictures");

  // A full reload keeps the file, Rendered and the place.
  await choose(browser, "README.md");
  await page.waitFor(pictures(".md-picture img", 2), "the pictures");
  await page.waitFor(diagramsSettled(2), "the diagrams");
  await page.evaluate("document.getElementById('rendered').scrollTop = 700");
  await page.waitFor(
    "Object.values(sessionStorage).some((v) => v.includes('\"scroll\":700'))",
    "the place to be stored",
  );
  // A wide block scrolled sideways leaves the reading place alone.
  await page.evaluate(`new Promise((done) => {
    const pre = [...document.querySelectorAll('#rendered pre')].find((p) => p.scrollWidth > p.clientWidth);
    pre.addEventListener('scroll', () => done(), { once: true });
    pre.scrollLeft = 100;
  })`);
  assert.ok(
    await page.evaluate(
      "Object.values(sessionStorage).some((v) => v.includes('\"scroll\":700'))",
    ),
    "a code block's scroll is not the reading place",
  );
  await page.reload();
  await page.waitFor(
    `document.getElementById('file-path').textContent === 'README.md'
      && document.getElementById('as-rendered').getAttribute('aria-pressed') === 'true'
      && Math.abs(document.getElementById('rendered').scrollTop - 700) < 2`,
    "the same file, Rendered, at the same place",
  );

  await drawingStopped(browser);
  await tall(browser);
  await limited(browser);
  await slowToLex(browser);
  await rapidSwitching(browser);
  await hiddenWhileDrawn(browser);

  // Hostile Markdown: draw all of it, then click what looks clickable.
  await choose(browser, "hostile.md");
  await page.waitFor(pictures(".md-picture img", 1), "the hostile drawing");
  await page.waitFor(diagramsSettled(3), "the hostile diagrams");
  for (const name of ["plain script", "coded script", "data"]) {
    const text = `[...document.querySelectorAll('#rendered p')].find((p) => p.textContent.includes('${name} link'))`;
    // The words themselves, not the middle of their paragraph.
    const at = await page.evaluate(
      inPage(`const p = ${text};
        p.scrollIntoView({ block: 'center' });
        const walk = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
        for (let node; (node = walk.nextNode()); ) {
          const from = node.data.indexOf('${name} link');
          if (from < 0) continue;
          const range = document.createRange();
          range.setStart(node, from);
          range.setEnd(node, from + 3);
          const r = range.getBoundingClientRect();
          return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
        }`),
    );
    await page.clickAt(at.x, at.y);
  }
  assert.equal(
    await page.evaluate(
      `document.querySelectorAll('#rendered a[href]:not([href^="http"]), #rendered script, #rendered iframe:not([src="/diagram"])').length`,
    ),
    0,
    "no script, frame or other link from the file",
  );
  // All over each drawing, so that every node is hit.
  const frames = await page.evaluate(
    "document.querySelectorAll('#rendered .diagram iframe').length",
  );
  assert.ok(frames >= 2, "the diagrams with click directives draw");
  for (let i = 0; i < frames; i++) {
    const box = await page.evaluate(`(() => {
      const f = document.querySelectorAll('#rendered .diagram iframe')[${i}];
      f.scrollIntoView({ block: 'center' });
      const r = f.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    })()`);
    for (let x = 0.05; x < 1; x += 0.05) {
      await page.clickAt(box.x + box.width * x, box.y + box.height / 2);
    }
  }
  await pause(300);

  await choose(browser, "hostile.csv");
  await page.waitFor(
    "[...document.querySelectorAll('#rendered .sheet td')].some((td) => td.textContent.startsWith('<script>'))",
    "the hostile table",
  );

  await choose(browser, "hostile.svg");
  await page.waitFor(pictures(".picture img", 1), "the hostile picture");
  await pause(300);

  // Its own address, as if someone opened the picture in a tab.
  const own = seen.requests.findLast(({ url }) =>
    PICTURE_ADDRESS.test(url),
  )?.url;
  assert.ok(own, "the picture's address");
  await page.goto(own);
  assert.equal(await page.evaluate("document.contentType"), "image/svg+xml");
  await page.clickAt(70, 50);
  await page.clickAt(70, 130);
  await pause(500);
}

/**
 * A rendered file while the window and the view change: the hidden code view is
 * left alone (it would complain), and Code then lands on the change.
 */
async function hiddenCode({ page }: Browser) {
  await page.look(650, "dark");
  await page.waitFor(
    "!document.getElementById('one-side').hidden",
    "Old and New",
  );
  assert.ok(
    await page.evaluate(
      "Math.abs(document.getElementById('view').getBoundingClientRect().top - document.getElementById('side-new').getBoundingClientRect().top) < 2",
    ),
    "the view's select shares the row of Old and New",
  );
  const hidden =
    "[...document.querySelectorAll('#rendered .rendered-side')].map((s) => s.hidden)";
  await click(
    { page } as Browser,
    "document.getElementById('side-old')",
    "Old",
  );
  assert.deepEqual(await page.evaluate(hidden), [false, true], "only old");
  await click(
    { page } as Browser,
    "document.getElementById('side-new')",
    "New",
  );
  assert.deepEqual(await page.evaluate(hidden), [true, false], "only new");
  // Another file takes Old and New away; the focus on them must not be lost.
  await page.evaluate(`(() => {
    document.getElementById('side-new').focus();
    document.getElementById('next-file').click();
  })()`);
  assert.match(
    await page.evaluate("document.activeElement.id"),
    /^(rendered|code)$/,
    "the focus stays on the file",
  );
  await choose({ page } as Browser, "data.csv");
  await page.waitFor("document.querySelector('#rendered .sheet')", "the table");
  await page.look(1400, "light");
  await page.waitFor("document.getElementById('one-side').hidden");
  await page.evaluate("document.getElementById('as-code').click()");
  await page.waitFor("!document.getElementById('whole').hidden", "the code");
  // All lines, so that the change is far down.
  await page.evaluate("document.getElementById('whole').click()");
  // In one go: nothing is drawn yet when the view changes.
  await page.evaluate(`(() => {
    document.getElementById('as-rendered').click();
    const view = document.getElementById('view');
    for (const value of ['unified', 'auto']) {
      view.value = value;
      view.dispatchEvent(new Event('change'));
    }
  })()`);
  await page.waitFor(
    "document.querySelector('#rendered .sheet')",
    "the table again",
  );
  await page.evaluate("document.getElementById('as-code').click()");
  await page.waitFor(
    inPage(
      `const code = document.getElementById('code');
      return code.scrollTop > 1000 && deep('[data-line]', code).some((e) => e.textContent.includes('plum'));`,
    ),
    "the code, at its change",
  );
  await page.evaluate("document.getElementById('whole').click()");
  await page.evaluate("document.getElementById('as-rendered').click()");
  await page.waitFor("document.querySelector('#rendered .sheet')", "Rendered");
}

const NOTE = "Object.keys(sessionStorage).find((k) => k.includes('.drawing:'))";

const shownAs = (name: string, rendered: boolean) =>
  `document.getElementById('file-path')?.textContent === ${JSON.stringify(name)}
    && document.getElementById('as-rendered').getAttribute('aria-pressed') === '${rendered}'`;

/**
 * A drawing that stops the page: the reload after it shows Code. An ordinary
 * reload in the middle of a drawing does not.
 */
async function drawingStopped(browser: Browser) {
  const { page } = browser;
  await page.waitFor(`!${NOTE}`, "no note after a drawing");
  await choose(browser, "heavy-a.mmd");
  await page.waitFor(NOTE, "a note while it is drawn");
  await page.reload();
  await page.waitFor(shownAs("heavy-a.mmd", true), "still Rendered");
  await page.waitFor(diagramsSettled(1), "the diagram");

  // A picture's decoding that never ends.
  await choose(browser, "app.ts");
  await page.waitFor(`!${NOTE}`, "no note");
  await page.evaluate(
    "HTMLImageElement.prototype.decode = () => { for (;;) {} }",
  );
  // Without waiting for an answer: none comes.
  await page.evaluate(
    inPage(
      `const found = ${row("picture.png")}; setTimeout(() => found.click());`,
    ),
  );
  await pause(1000);
  await page.crash();
  await page.reload();
  await page.waitFor(
    `${shownAs("picture.png", false)}
      && document.getElementById('file-note').textContent.includes('Code is shown')`,
    "Code, and why",
  );
  // The choice for other files is as it was, and this one stays held.
  await choose(browser, "data.csv");
  await page.waitFor(shownAs("data.csv", true), "another file, Rendered");
  await choose(browser, "picture.png");
  await page.waitFor(shownAs("picture.png", false), "still Code");
  await click(browser, "document.getElementById('as-rendered')", "Rendered");
  await page.waitFor(pictures(".picture img", 2), "it is tried again");
  await page.waitFor(
    `!${NOTE} && document.getElementById('file-note').textContent === ''`,
  );

  // A picture inside Markdown that is slow to load, then stops the page as it
  // is first painted. The frame asked for here runs ahead of the one that would
  // remove the note.
  await choose(browser, "app.ts");
  await page.waitFor(`!${NOTE}`, "no note");
  await page.evaluate(`HTMLImageElement.prototype.decode = () =>
    new Promise((done) => setTimeout(done, 500))`);
  await page.evaluate(`new MutationObserver((_, observer) => {
    if (!document.querySelector('#rendered .md-picture img')) return;
    observer.disconnect();
    requestAnimationFrame(() => { for (;;) {} });
  }).observe(document.getElementById('rendered'), { childList: true, subtree: true })`);
  await page.evaluate(
    inPage(
      `const found = ${row("pictured.md")}; setTimeout(() => found.click());`,
    ),
  );
  await pause(1500);
  await page.crash();
  await page.reload();
  await page.waitFor(
    `${shownAs("pictured.md", false)}
      && document.getElementById('file-note').textContent.includes('Code is shown')`,
    "Code, and why, for the Markdown",
  );
  // Only that file is held: a picture and another document are Rendered.
  await choose(browser, "picture.png");
  await page.waitFor(shownAs("picture.png", true), "a picture, Rendered");
  await page.waitFor(pictures(".picture img", 2), "both pictures");
  await choose(browser, "README.md");
  await page.waitFor(shownAs("README.md", true), "a document, Rendered");
  await page.waitFor(pictures(".md-picture img", 2), "its pictures");
  await choose(browser, "pictured.md");
  await page.waitFor(shownAs("pictured.md", false), "still Code");
}

/** A diagram taller than its frame may be is scrolled inside it. */
async function tall(browser: Browser) {
  const { page } = browser;
  await choose(browser, "tall.mmd");
  await page.waitFor(diagramsSettled(1), "the tall diagram");
  const box = await page.evaluate(`(() => {
    const r = document.querySelector('#rendered iframe').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + 200, height: r.height };
  })()`);
  assert.equal(box.height, 4000);
  await pause(300);
  const outer = "document.getElementById('rendered').scrollTop";
  const at = await page.evaluate(outer);
  const before = await page.screenshot();
  await page.wheelAt(box.x, box.y, 300);
  await pause(500);
  assert.equal(await page.evaluate(outer), at, "the frame takes the wheel");
  assert.ok(!before.equals(await page.screenshot()), "the drawing moved");
}

/** What cannot be drawn says why, and what can be shown of it still is. */
async function limited(browser: Browser) {
  const { page } = browser;
  for (const [name, sentence] of [
    ["limit-faulty.mmd", "This diagram could not be drawn."],
    ["limit-oversized.mmd", "This diagram is too large to draw."],
  ] as const) {
    await choose(browser, name);
    await page.waitFor(
      `document.querySelector('#rendered .diagram-note')?.textContent === ${JSON.stringify(sentence)}
        && document.querySelector('#rendered .diagram-source').getClientRects().length > 0
        && !document.querySelector('#rendered iframe')`,
      `the source of ${name} and why`,
    );
  }
  await choose(browser, "limit-rows.csv");
  await page.waitFor(
    "document.querySelectorAll('#rendered .sheet tbody tr').length === 1000",
    "1,000 rows",
  );
  assert.match(
    await page.evaluate(
      "document.querySelector('#rendered .rendered-note').textContent",
    ),
    /1,000/,
  );
}

/** A document the lexer chokes on: the page says so and goes on answering. */
async function slowToLex(browser: Browser) {
  const { page } = browser;
  const note = `document.querySelector('#rendered .rendered-note')?.textContent === ${JSON.stringify(TOO_MUCH)}`;
  // The longest the page's thread was not there to answer.
  await page.evaluate(`(() => {
    let last = performance.now();
    window.bpGap = 0;
    window.bpClock = setInterval(() => {
      const now = performance.now();
      window.bpGap = Math.max(window.bpGap, now - last);
      last = now;
    }, 20);
  })()`);
  await choose(browser, "limit-slow.md");
  await page.waitFor(note, "why the document is not shown");
  const gap = await page.evaluate(
    "(clearInterval(window.bpClock), window.bpGap)",
  );
  assert.ok(gap < 1000, `the page stood still for ${gap} ms`);
  // Left while it is being lexed: the next document does not wait for it.
  await choose(browser, "data.csv");
  await choose(browser, "limit-slow.md");
  await pause(300);
  const left = Date.now();
  await choose(browser, "README.md");
  await page.waitFor(
    "document.querySelector('#rendered .markdown h1, #rendered .markdown p')",
    "the next document",
  );
  assert.ok(Date.now() - left < 2000, "the lexer was stopped");
}

/** Removed frames do not keep the last diagram waiting for ever. */
async function rapidSwitching(browser: Browser) {
  const { page } = browser;
  const names = Object.keys(HEAVY);
  const [a, b, c, d, light] = names as [string, string, string, string, string];
  for (const order of [
    [a, b, c, d, light],
    [b, a, d, c],
  ]) {
    for (const name of order) {
      await choose(browser, name);
      // Long enough that its drawing has started.
      await pause(300);
    }
    // Drawn, or the source with a sentence; `PATIENCE` ends a longer wait.
    await page.waitFor(diagramsSettled(1), "the last diagram of a rapid run");
  }
}

/** A side hidden when its drawing arrives, and shown at once, is still drawn. */
async function hiddenWhileDrawn(browser: Browser) {
  const { page } = browser;
  await choose(browser, "data.csv");
  // Ahead of the page's own listener, which starts with the next drawing.
  await page.evaluate(`addEventListener('message', () => {
    const side = document.querySelector('#rendered .rendered-side');
    side.hidden = true;
    window.bpHidden = true;
    setTimeout(() => { side.hidden = false; });
  }, { once: true })`);
  await choose(browser, "heavy-light.mmd");
  await page.waitFor("window.bpHidden", "the reply");
  await page.waitFor(diagramsSettled(1), "the diagram that was hidden");
}

/** Nothing ran, nothing was asked of anyone else, nothing complained. */
function check(
  { seen }: Browser,
  origin: string,
  hits: string[],
  redact: (text: string) => string,
) {
  assert.deepEqual(hits, [], "nothing reaches the outside");
  // What the policy refused was never sent: the trap saw nothing of it, and
  // each refusal is a console error that must be one of the expected.
  const elsewhere = seen.requests
    .filter(({ refused }) => !refused)
    .map(({ url }) => url)
    .filter(
      (url) =>
        !/^(data|blob|about):/.test(url) && new URL(url).origin !== origin,
    );
  assert.deepEqual(elsewhere.map(redact), [], "only the server is asked");
  assert.ok(seen.requests.length > 10, "requests are recorded");
  assert.ok(
    seen.requests.some(({ url }) => url.endsWith("/diagram")),
    "the diagram frames' requests are recorded",
  );
  assert.deepEqual(seen.said.map(redact), [], "nothing from a file runs");
  assert.deepEqual(seen.popups.map(redact), [], "no window is opened");
  const unexpected = seen.errors.filter(
    ({ text, url }) => !EXPECTED.some((expected) => expected(text, url)),
  );
  assert.deepEqual(
    unexpected.map((e) => redact(`${e.text} (${e.url})`)),
    [],
    "no unexpected errors",
  );
}

/** A leak would be seen: both kinds of outside address reach the trap. */
async function controls(
  { page, seen }: Browser,
  trapAddress: string,
  hits: string[],
) {
  for (const url of [
    `http://${trapAddress}/control`,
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
