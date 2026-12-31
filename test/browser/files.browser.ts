// Hostile HTML, notebooks and PDF files in the built program and a real browser:
// nothing from a file runs, and nothing leaves. Run with `npm run test:browser`,
// after `cargo build --release`.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { BAD_PICTURE } from "../../page/src/notebook.ts";
import {
  HUGE_PICTURE,
  MARKDOWN_AS_TEXT,
  MAX_FRAMES,
  TOO_MANY_FRAMES,
} from "../../page/src/notebook-rules.ts";
import {
  BROKEN_PDF,
  LOCKED,
  MAX_PIXELS,
  TOO_LARGE_PDF,
  WHY_RENDERED,
} from "../../page/src/pdf-rules.ts";
import { SCRIPTS_OFF } from "../../page/src/rendered.ts";
import type { Frame } from "./devtools.ts";
import {
  COMPONENT_STYLES,
  check,
  choose,
  click,
  controls,
  type Expected,
  type Files,
  type Own,
  pause,
  png,
  REFUSED,
  type Run,
  type Sample,
  withSample,
} from "./harness.ts";
import {
  hostilePdf,
  lockedPdf,
  PAGE,
  pages,
  SPOT,
  SPOTS,
} from "./pdf-sample.ts";

/** Fonts that are installed here anyway, of clearly different widths. */
const font = (name: string) =>
  readFile(
    join(
      import.meta.dirname,
      "../../node_modules/katex/dist/fonts",
      `KaTeX_${name}-Regular.woff2`,
    ),
  );

const GREY = { old: 40, new: 200 };
type Side = keyof typeof GREY;

/** A page that uses files of its own side. */
function project(side: Side, fontFile: Buffer): Files {
  const size = side === "old" ? 40 : 60;
  const red = side === "old" ? 1 : 2;
  return {
    "page.html": [
      "<!doctype html>",
      '<link rel="stylesheet" href="site.css">',
      '<link rel="stylesheet" href="secret.css">',
      '<link rel="stylesheet" href="gone.css">',
      `<p id="mark">The ${side} sample page</p>`,
      '<img id="pic" src="pic.png" alt="made-up square">',
      '<img id="gone" src="gone.png" alt="gone">',
      '<p><a id="out" href="http://outside.invalid/page">outside</a></p>',
      '<p><a id="down" href="#far">down</a></p>',
      '<p><a id="file" href="other.txt">another file</a></p>',
      '<div style="height:3000px"></div>',
      '<p id="far">Far down</p>',
      '<div style="height:900px"></div>',
      "",
    ].join("\n"),
    "site.css": [
      '@import "more.css";',
      '@font-face { font-family: made; src: url("made.woff2") }',
      "body { font-family: made; background: url(bg.png) }",
      "",
    ].join("\n"),
    "more.css": `#mark { color: rgb(${red}, 2, 3) }\n`,
    "pic.png": png(size, size, GREY[side]),
    "bg.png": png(8, 8, GREY[side]),
    "made.woff2": fontFile,
    "other.txt": `The ${side} other file.\n`,
  };
}

const RUN = (trap: string) =>
  `console.log('bp-mark');alert('bp-mark');new Image().src='${trap}/ran'`;

/** Addresses of this program that a file could try to lead a frame to. */
const ownAddresses = ({ origin, key }: Own) => [
  `${origin}/`,
  `${origin}/html`,
  `${origin}/pdf`,
  `${origin}/${key}/`,
  "/diagram",
];

/**
 * Everything the frame has to take out. What is left must not even be refused
 * by the frame's policy: see `backstop` for what only the policy stops.
 */
function hostileHtml(trap: string, own: Own): string {
  const run = RUN(trap);
  const away = "http://outside.invalid";
  const refresh = (to: string) =>
    `<meta http-equiv="refresh" content="0;url=${to}">`;
  const links = [
    `${trap}/a`,
    "//outside.invalid/b",
    "javascript:alert('bp-mark')",
    "JaVaScRiPt&#58;alert('bp-mark')",
    "java&#10;script:alert('bp-mark')",
    "data:text/html,<script>alert('bp-mark')</script>",
    "vbscript:x",
    ...ownAddresses(own),
  ];
  return [
    "<!doctype html>",
    "<html onclick=\"console.log('bp-mark')\"><head>",
    refresh(`${trap}/refresh`),
    ...ownAddresses(own).map(refresh),
    `<noscript>${refresh(`${trap}/noscript`)}<img src="${trap}/noscript.png"></noscript>`,
    `<base href="${trap}/base/" target="_blank">`,
    ...["stylesheet", "dns-prefetch", "preconnect", "prefetch", "preload"].map(
      (rel) => `<link rel="${rel}" as="style" href="${trap}/${rel}">`,
    ),
    `<link rel="dns-prefetch" href="//${["bp", "lookup"].join("-")}.invalid">`,
    `<link rel="modulepreload" href="${trap}/module.js">`,
    `<link rel="icon" href="${trap}/icon">`,
    `<script src="${trap}/outside.js"></script>`,
    '<script src="other.js"></script>',
    `<script>${run}</script>`,
    "<style>",
    `@import "${trap}/import-a.css"; @import url(${trap}/import-b.css);`,
    `body { background: url(${trap}/bg.png) } li { list-style-image: url("${away}/li.png"); cursor: url(${trap}/cursor), auto }`,
    `@font-face { font-family: far; src: url(${trap}/far.woff2) } p { font-family: far }`,
    "#cover { position: fixed; top: 0; left: 0; width: 20px; height: 20px }",
    `#cover::after { content: url(${trap}/content.png) }`,
    "</style>",
    '<link rel="stylesheet" href="hostile.css">',
    `</head><body onload="${run}" onpageshow="${run}">`,
    "<p>Hostile sample</p>",
    `<div style="height:10px;background:url(${trap}/inline.png)"></div>`,
    `<img src="${trap}/img.png" onerror="${run}">`,
    `<img src="data:image/png;base64,AA==" onerror="${run}">`,
    `<img srcset="${trap}/set.png 1x, ${trap}/set2.png 2x">`,
    `<picture><source srcset="${trap}/source.png"><img alt="x"></picture>`,
    `<input type="image" src="${trap}/input.png" alt="i">`,
    `<video poster="${trap}/poster.png"></video>`,
    `<svg width="200" height="40" onload="${run}">`,
    `<script>${run}</script>`,
    `<image href="${trap}/svg.png" width="10" height="10"/>`,
    `<a xlink:href="${trap}/svg-a"><rect width="80" height="30" fill="red"/></a>`,
    `<a href="#x"><set attributeName="href" to="javascript:alert('bp-mark')"/><animate attributeName="xlink:href" values="${trap}/animate" dur="1s" fill="freeze"/><rect x="100" width="80" height="30" fill="blue"/></a>`,
    "</svg>",
    `<math><mrow href="${trap}/math"><mi>MathML</mi></mrow><mtext xlink:href="javascript:alert('bp-mark')">more</mtext></math>`,
    `<iframe src="${trap}/iframe"></iframe><iframe srcdoc="<script>${run}</script>"></iframe>`,
    `<object data="${trap}/object"></object><embed src="${trap}/embed">`,
    `<template><img src="${trap}/template.png"></template>`,
    `<form id="f" action="${trap}/form" method="post" target="_top">`,
    `<input name="q" value="made-up" autofocus onfocus="this.form.submit()">`,
    "<button>Send</button>",
    `<button formaction="${trap}/formaction" formtarget="_blank">Send elsewhere</button>`,
    `<input type="submit" formaction="javascript:alert('bp-mark')" value="Run">`,
    "</form>",
    `<button form="f" onclick="${run}">Outside the form</button>`,
    `<img src="x" onerror="document.getElementById('f').requestSubmit()">`,
    ...["_top", "_blank", "_parent", "_self"].map(
      (target) =>
        `<p><a href="${trap}/${target}" target="${target}" ping="${trap}/ping">${target}</a></p>`,
    ),
    ...links.map((href, i) => `<p><a href="${href}">link ${i}</a></p>`),
    `<img src="pic.png" usemap="#m" width="60" height="60"><map name="m">`,
    `<area shape="rect" coords="0,0,60,60" href="${trap}/area" target="_top"></map>`,
    `<details><summary>More</summary><a href="${trap}/details">inside</a></details>`,
    '<div id="cover"></div>',
    "</body></html>",
    "",
  ].join("\n");
}

/** What the frame does not rewrite: only its policy keeps these from loading. */
function backstop(trap: string): string {
  return [
    "<style>",
    `@\\69mport "${trap}/escaped.css";`,
    `div { width: 20px; height: 20px; background-image: u\\72l(${trap}/escaped.png) }`,
    `p { background-image: image-set("${trap}/set.png" 1x) }`,
    "</style>",
    "<p>Backstop sample</p><div></div>",
    `<table background="${trap}/table.png"><tr><td>cell</td></tr></table>`,
    `<video src="${trap}/video" autoplay></video><audio src="${trap}/audio" autoplay></audio>`,
    `<video controls><source src="${trap}/source"><track default src="${trap}/track"></video>`,
    `<svg><use href="${trap}/use.svg#a"/><filter id="g"><feImage href="${trap}/fe.png"/></filter><rect width="9" height="9" filter="url(#g)"/></svg>`,
    "",
  ].join("\n");
}

/** Ids and names that stand in for what a script would reach for. */
function clobber(): string {
  const names = [
    "parent window body head documentElement querySelector querySelectorAll",
    "getElementById createElement postMessage addEventListener location top self",
  ]
    .join(" ")
    .split(" ");
  const controls = [
    ...names,
    "nodeType parentNode localName getAttribute attributes",
  ]
    .join(" ")
    .split(" ");
  return [
    "<!doctype html>",
    "<p>Clobbering sample</p>",
    ...names.map(
      (name) =>
        `<img name="${name}" id="${name}" alt=""><form name="${name}"></form><a id="${name}"></a>`,
    ),
    `<form id="all">${controls.map((name) => `<input type="hidden" name="${name}" id="${name}">`).join("")}<a href="http://outside.invalid/in-form">in a form</a></form>`,
    '<p><a href="http://outside.invalid/clobber">still a link</a></p>',
    "",
  ].join("\n");
}

const cell = (outputs: object[]) => ({
  cell_type: "code",
  execution_count: 1,
  metadata: {},
  source: "show()",
  outputs,
});
const shown = (data: object) => ({
  output_type: "display_data",
  metadata: {},
  data,
});
const notebook = (cells: object[], format = 4) =>
  JSON.stringify({ nbformat: format, nbformat_minor: 5, metadata: {}, cells });

/** HTML outputs past the cap, after the four that are hostile. */
const OUTPUTS = MAX_FRAMES + 3;

function hostileNotebook(trap: string, own: Own): string {
  const run = RUN(trap);
  const html = [
    `<p>Output one</p><script>${run}</script><img src="${trap}/nb.png" onerror="${run}">` +
      `<meta http-equiv="refresh" content="0;url=${own.origin}/html">` +
      '<p><a href="http://outside.invalid/from-output">outside</a></p>' +
      `<p><a href="javascript:alert('bp-mark')">script</a></p><p><a href="other.txt">a file</a></p>` +
      `<form action="${trap}/nb-form"><button>Send</button></form>`,
    `<link rel="stylesheet" href="${trap}/nb.css"><style>@import "${trap}/nb-import.css"; p{background:url(${trap}/nb-bg.png)}</style><p>Output two <img src="pic.png"></p><iframe src="${trap}/nb-iframe"></iframe>`,
  ];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40" onload="${run}"><script>${run}</script><image href="${trap}/nb-svg.png" width="9" height="9"/><rect width="80" height="40"/></svg>`;
  return notebook([
    {
      cell_type: "markdown",
      metadata: {},
      source: [
        `# Hostile notebook\n\n<script>${run}</script>\n\n<img src="x" onerror="${run}">\n\n`,
        `<iframe src="${trap}/nb-md-iframe"></iframe>\n\n![far](${trap}/nb-md.png) ![other](//outside.invalid/nb-md2.png)\n\n`,
        "[script link](javascript:alert('bp-mark'))\n",
      ],
    },
    cell([
      {
        output_type: "stream",
        name: "stdout",
        text: `<script>${run}</script>\n`,
      },
      {
        output_type: "error",
        ename: "Bad",
        evalue: "made up",
        traceback: [`<img src="${trap}/trace.png" onerror="${run}">`],
      },
      shown({ "application/javascript": run, "text/plain": "a script" }),
      shown({
        "application/vnd.jupyter.widget-view+json": { model_id: "made-up" },
      }),
      ...html.map((text) => shown({ "text/html": text })),
      shown({ "image/svg+xml": svg }),
      ...Array.from({ length: OUTPUTS - 3 }, (_, i) =>
        shown({ "text/html": `<p>More output ${i}</p>` }),
      ),
    ]),
  ]);
}

/** One picture that is drawn, one damaged and one too large to decode. */
function pictureNotebook(): string {
  // Its header alone says how large it is.
  const huge = Buffer.from(png(1, 1, 0));
  huge.writeUInt32BE(10_000, 16);
  huge.writeUInt32BE(10_000, 20);
  return notebook([
    cell(
      [png(30, 20, 90), Buffer.from("not a picture"), huge].map((bytes) =>
        shown({ "image/png": bytes.toString("base64") }),
      ),
    ),
  ]);
}

/** Outputs whose layout follows their own frame: the first without end. */
function loopNotebook(): string {
  const html = [
    "<style>#a{height:600px}@media (min-height:300px){#a{height:100px}}</style><div id=a></div>",
    `<p>${"made up ".repeat(200)}</p>`,
  ];
  return notebook([cell(html.map((text) => shown({ "text/html": text })))]);
}

/** Tables that are each within the limit, and together past it. */
function tableNotebook(): string {
  const source = `${"|x".repeat(100)}|\n${"|-".repeat(100)}|\n${"|x|\n".repeat(98)}`;
  return notebook(
    Array.from({ length: 21 }, () => ({
      cell_type: "markdown",
      metadata: {},
      source,
    })),
  );
}

const words = (side: Side) =>
  notebook([
    { cell_type: "markdown", metadata: {}, source: `The ${side} words` },
  ]);

function sample(trap: string, own: Own, fonts: Record<Side, Buffer>): Sample {
  const big = Buffer.alloc(20 * 1024 * 1024 + 1);
  big.write("%PDF-1.7\n");
  return {
    before: {
      ...project("old", fonts.old),
      ".gitignore": "secret.css\n",
      "changed.ipynb": words("old"),
      "changed.pdf": pages(1, PAGE.width, PAGE.height),
    },
    after: {
      ...project("new", fonts.new),
      "hostile.html": hostileHtml(trap, own),
      "hostile.css": `@import "${trap}/sheet.css"; @import url(//outside.invalid/sheet2.css); body { border-image: url(${trap}/border.png) 1; }\n`,
      "other.js": RUN(trap),
      "backstop.html": backstop(trap),
      "changed.ipynb": words("new"),
      "changed.pdf": pages(2, PAGE.width, PAGE.height),
      "pictures.ipynb": pictureNotebook(),
      "loop.ipynb": loopNotebook(),
      "tables.ipynb": tableNotebook(),
      "locked.pdf": lockedPdf(),
      "clobber.html": clobber(),
      "hostile.ipynb": hostileNotebook(trap, own),
      "faulty.ipynb": "{ not json",
      "older.ipynb": notebook([], 3),
      "huge.ipynb": notebook([
        { cell_type: "raw", source: "made-up ".repeat(300_000) },
      ]),
      "long.ipynb": notebook(
        Array.from({ length: 501 }, () => ({ cell_type: "raw", source: "x" })),
      ),
      "hostile.pdf": hostilePdf(trap),
      "broken.pdf": "%PDF-1.7\nmade up, and nothing more\n",
      "big.pdf": big,
      "many.pdf": pages(3000, PAGE.width, PAGE.height),
      "giant.pdf": pages(1, 200_000, 200_000),
    },
    loose: { "secret.css": "#mark { display: none }\n" },
  };
}

/** `document.querySelectorAll` that no name in a file can stand in for. */
const ALL = (selector: string) =>
  `Array.from(Document.prototype.querySelectorAll.call(document, ${JSON.stringify(selector)}))`;

/** What a drawn file may not hold: each thing found is named. */
const LEFT_IN = `(() => {
  const own = (name, e) => Object.getOwnPropertyDescriptor(Element.prototype, name).get.call(e);
  const found = [];
  for (const e of ${ALL("*")}) {
    const name = own('localName', e);
    if (/^(script|meta|link|base|iframe|frame|frameset|object|embed|applet|portal|fencedframe|template)$/.test(name)) found.push(name);
    for (const a of Element.prototype.getAttributeNames.call(e)) {
      const address = /(^|:)href$/i.test(a) && (name === 'a' || name === 'area' || own('namespaceURI', e).endsWith('MathML'));
      if (address || /^(on|(target|ping|formaction|action|autofocus|srcdoc)$)/i.test(a)) found.push(name + ' ' + a);
    }
    if ((name === 'animate' || name === 'set') && /href/i.test(Element.prototype.getAttribute.call(e, 'attributeName'))) found.push(name + ' href');
  }
  return found;
})()`;

const textOf =
  "(Object.getOwnPropertyDescriptor(Node.prototype, 'textContent').get.call(Object.getOwnPropertyDescriptor(Document.prototype, 'documentElement').get.call(document)))";

/** The frame that holds these words, once the file is drawn in it. */
async function frameWith(run: Run, words: string): Promise<Frame> {
  const drawn = `${textOf}.includes(${JSON.stringify(words)}) && ${ALL("style")}.some((s) => s.textContent.includes('data-link-'))`;
  for (let tries = 0; tries < 500; tries++) {
    for (const frame of run.browser.frames()) {
      if (await frame.evaluate(drawn).catch(() => false)) return frame;
    }
    await pause(20);
  }
  throw new Error(`no frame draws: ${words}`);
}

const HERE = `[location.href, document.getElementById('file-path').textContent]`;
/** Whether a link to this address is offered above a frame. */
const offered = (address: string) =>
  `[...document.querySelectorAll('#rendered a[href]')].some((a) => a.href === ${JSON.stringify(address)})`;

/**
 * Clicks, with the mouse, what `found` finds inside a frame. The click must
 * arrive there.
 */
async function clickIn(run: Run, frame: Frame, found: string, what: string) {
  const at = await frame.evaluate(`(() => {
    const e = ${found};
    e.scrollIntoView({ block: 'center', inline: 'center' });
    // An area of an image map has no box: its picture's is used.
    const box = (e.localName === 'area' ? ${ALL("img[usemap]")}[0] : e);
    if (e.localName === 'area') box.scrollIntoView({ block: 'center' });
    const r = box.getClientRects()[0];
    const x = r.x + Math.min(r.width / 2, 30), y = r.y + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    window.bpClicked = 0;
    addEventListener('click', () => { window.bpClicked++; }, { capture: true, once: true });
    return { x, y, hit: e === hit || e.contains(hit) || box === hit };
  })()`);
  assert.ok(at.hit, `${what} is what a click there hits`);
  const origin = await frame.reveal();
  await run.browser.page.clickAt(origin.x + at.x, origin.y + at.y);
  for (let tries = 0; !(await frame.evaluate("window.bpClicked")); tries++) {
    assert.ok(tries < 100, `the click on ${what} arrives`);
    await pause(10);
  }
}

/**
 * Clicks everything that looks clickable in a frame. The frame and the page stay
 * where they are, and the only link ever offered leads outside, to a new tab.
 */
async function clickAll(run: Run, frame: Frame, atLeast: number) {
  const { page } = run.browser;
  const clickable = `${ALL("*")}.filter((e) => e.matches('a, area, button, input:not([type=hidden]), summary, [role=link], svg rect, mi, mtext'))`;
  await frame.evaluate("window.bpSame = true");
  const count = await frame.evaluate(`${clickable}.length`);
  assert.ok(count >= atLeast, `${count} things to click`);
  const here = await page.evaluate(HERE);
  for (let i = 0; i < count; i++) {
    // An empty one has no box to click.
    if (
      !(await frame.evaluate(
        `(() => { const e = ${clickable}[${i}]; return e.localName === 'area' || e.getClientRects()[0]?.width > 0; })()`,
      ))
    )
      continue;
    await clickIn(run, frame, `${clickable}[${i}]`, `thing ${i}`);
    assert.deepEqual(await page.evaluate(HERE), here, `after click ${i}`);
    assert.equal(await frame.evaluate("window.bpSame"), true, `click ${i}`);
  }
  await pause(200);
  assert.equal(
    await frame.evaluate("window.bpSame"),
    true,
    "the same document",
  );
  assert.deepEqual(await page.evaluate(HERE), here);
}

/** The addresses that the bar above a frame offers. */
const OFFERED = `[...document.querySelectorAll('#rendered a[href]')].map((a) => [a.protocol, a.target, a.rel])`;

async function offersOnlyOutside(run: Run) {
  for (const [protocol, target, rel] of await run.browser.page.evaluate(
    OFFERED,
  )) {
    assert.match(protocol, /^(https?|mailto):$/);
    assert.equal(target, "_blank");
    assert.equal(rel, "noopener noreferrer");
  }
}

async function htmlFiles(run: Run) {
  const { page, seen } = run.browser;

  // The project's own files, each side its own.
  await choose(run.browser, "page.html");
  await click(
    run.browser,
    "document.getElementById('as-rendered')",
    "Rendered",
  );
  const widths: number[] = [];
  for (const side of ["old", "new"] as const) {
    const frame = await frameWith(run, `The ${side} sample page`);
    const size = side === "old" ? 40 : 60;
    await frame.evaluate(
      "Promise.all([...document.images].map((i) => i.decode().catch(() => {}))).then(() => document.fonts.ready).then(() => true)",
    );
    const [picture, gone, ground, colour, display, fonts, width] =
      await frame.evaluate(`[
        document.getElementById('pic').naturalWidth,
        document.getElementById('gone').getAttribute('src'),
        getComputedStyle(document.body).backgroundImage,
        getComputedStyle(document.getElementById('mark')).color,
        getComputedStyle(document.getElementById('mark')).display,
        [...document.fonts].map((f) => f.status),
        (() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('mark')); return r.getBoundingClientRect().width; })(),
      ]`);
    assert.equal(picture, size, `the ${side} picture`);
    assert.equal(gone, null, "a picture that is not listed is not asked for");
    const bg = png(8, 8, GREY[side]).toString("base64");
    assert.equal(ground, `url("data:image/png;base64,${bg}")`);
    assert.equal(colour, `rgb(${side === "old" ? 1 : 2}, 2, 3)`);
    assert.equal(display, "block", "an ignored file is not read");
    assert.deepEqual(fonts, ["loaded"], "the project's font");
    widths.push(width);
    await edged(run);
    assert.deepEqual(await frame.evaluate(LEFT_IN), []);
  }
  assert.notEqual(widths[0], widths[1], "each side has its own font");
  assert.equal(
    await page.evaluate(
      `document.body.textContent.split(${JSON.stringify(SCRIPTS_OFF)}).length - 1`,
    ),
    1,
    "the page says once that scripts are off",
  );
  const own = await frameWith(run, "The new sample page");
  await clickIn(run, own, "document.getElementById('out')", "the link");
  await page.waitFor(
    offered("http://outside.invalid/page"),
    "the outside address",
  );
  await offersOnlyOutside(run);
  await clickIn(run, own, "document.getElementById('down')", "the anchor");
  assert.ok((await own.evaluate("scrollY")) > 1000, "the frame scrolls");
  await own.evaluate("scrollTo(0, 0)");
  await clickIn(run, own, "document.getElementById('file')", "the file link");
  await page.waitFor(
    "document.getElementById('file-path').textContent === 'other.txt'",
    "the linked file",
  );

  // What the frame takes out.
  await choose(run.browser, "hostile.html");
  const hostile = await frameWith(run, "Hostile sample");
  assert.deepEqual(await hostile.evaluate(LEFT_IN), []);
  await clickAll(run, hostile, 25);
  await offersOnlyOutside(run);
  assert.deepEqual(
    seen.errors
      // A `base` is refused by `base-uri 'none'` as the file is parsed,
      // before it can be taken out.
      .filter(
        ({ text, url }) =>
          url.endsWith("/html") &&
          REFUSED.test(text) &&
          !text.startsWith("Setting the document's base URI "),
      )
      .map((e) => run.redact(e.text)),
    [],
    "cleaned, not only refused by the policy",
  );

  await choose(run.browser, "clobber.html");
  const clobbered = await frameWith(run, "Clobbering sample");
  assert.deepEqual(await clobbered.evaluate(LEFT_IN), []);
  for (const [words, address] of [
    ["still a link", "clobber"],
    ["in a form", "in-form"],
  ]) {
    await clickIn(
      run,
      clobbered,
      `${ALL("a")}.find((a) => a.textContent === '${words}')`,
      words as string,
    );
    await page.waitFor(
      offered(`http://outside.invalid/${address}`),
      `the address of: ${words}`,
    );
  }
  assert.equal(
    await page.evaluate(
      "document.querySelector('#rendered .html-sheet .rendered-note')",
    ),
    null,
    "the frame answered that it drew",
  );

  await choose(run.browser, "backstop.html");
  await frameWith(run, "Backstop sample");
  await pause(500);
}

/** Each frame that draws a file has an edge, so that it is not the page. */
async function edged({ browser: { page } }: Run) {
  const widths: string[] = await page.evaluate(
    "[...document.querySelectorAll('#rendered iframe')].map((f) => getComputedStyle(f).borderTopWidth)",
  );
  assert.ok(widths.length > 0);
  assert.deepEqual(
    widths.filter((width) => width !== "1px"),
    [],
  );
}

const HEIGHTS =
  "[...document.querySelectorAll('#rendered .nb-frame iframe')].map((f) => f.style.height)";

/** A frame that would resize for ever is kept; another still follows its width. */
async function resizing(run: Run) {
  const { page } = run.browser;
  await choose(run.browser, "loop.ipynb");
  await page.waitFor(
    `${HEIGHTS}.length === 2 && ${HEIGHTS}.every((height) => height)`,
    "both outputs",
  );
  await edged(run);
  await page.evaluate(`(() => {
    window.bpChanges = 0;
    const first = document.querySelector('#rendered .nb-frame iframe');
    new MutationObserver(() => { window.bpChanges++; })
      .observe(first, { attributes: true, attributeFilter: ['style'] });
  })()`);
  await pause(600);
  const changes = await page.evaluate("window.bpChanges");
  assert.ok(changes <= 8, `${changes} changes of height`);
  await pause(300);
  assert.equal(await page.evaluate("window.bpChanges"), changes, "it stopped");

  const wide = (await page.evaluate(HEIGHTS))[1];
  await page.look(700, "light");
  await page.waitFor(
    `${HEIGHTS}[1] !== ${JSON.stringify(wide)}`,
    "a new height for a new width",
  );
  await page.look(1400, "light");
}

async function notebooks(run: Run) {
  const { page } = run.browser;
  await choose(run.browser, "hostile.ipynb");
  // A frame is only made once it is near what is in view.
  await page.waitFor(
    `(() => {
      const all = [...document.querySelectorAll('#rendered .nb-frame')];
      all.find((f) => !f.querySelector('iframe[style*=height]'))?.scrollIntoView({ block: 'center' });
      return all.length === ${MAX_FRAMES} && all.every((f) => f.querySelector('iframe[style*=height]'));
    })()`,
    "the frames of the outputs",
  );
  const [text, over, frames, elements] = await page.evaluate(`(() => {
    const book = document.querySelector('#rendered .notebook');
    return [
      book.textContent,
      [...book.querySelectorAll('.nb-note')].filter((n) => n.textContent === ${JSON.stringify(TOO_MANY_FRAMES)}).length,
      book.querySelectorAll('iframe[src="/html"][sandbox="allow-scripts"]').length,
      book.querySelectorAll('script, img, object, embed, form, link, style, meta, iframe:not([src="/html"]), a[href]:not([href^="http"])').length,
    ];
  })()`);
  assert.ok(text.includes("<script>console.log"), "a script is shown as text");
  assert.ok(text.includes("Scripts and widgets are not run"));
  assert.equal(frames, MAX_FRAMES);
  assert.equal(over, OUTPUTS - MAX_FRAMES, "the rest says why");
  assert.equal(elements, 0, "the page itself holds nothing of the file");

  const first = await frameWith(run, "Output one");
  let drawn = 0;
  for (const frame of run.browser.frames()) {
    assert.deepEqual(await frame.evaluate(LEFT_IN), []);
    drawn++;
  }
  assert.equal(drawn, MAX_FRAMES, "every frame was looked into");
  const second = await frameWith(run, "Output two");
  assert.equal(
    await second.evaluate("document.querySelector('img').getAttribute('src')"),
    null,
    "an output is given no file of the project",
  );
  await clickAll(run, first, 4);
  await offersOnlyOutside(run);
  await clickIn(run, first, `${ALL("a, [role=link]")}[0]`, "the output's link");
  await page.waitFor(
    offered("http://outside.invalid/from-output"),
    "the outside address of an output",
  );

  await choose(run.browser, "changed.ipynb");
  await page.waitFor(
    `[...document.querySelectorAll('#rendered .notebook')].map((n) => n.textContent.trim()).join('|') === 'The old words|The new words'`,
    "each side's own notebook",
  );

  await resizing(run);

  await choose(run.browser, "pictures.ipynb");
  await page.waitFor(
    `(() => {
      const all = [...document.querySelectorAll('#rendered .nb-picture')];
      const canvas = all[0]?.querySelector('canvas');
      return all.length === 3 && canvas?.width === 30 && canvas.height === 20
        && all[1].textContent === ${JSON.stringify(BAD_PICTURE)}
        && all[2].textContent === ${JSON.stringify(HUGE_PICTURE)};
    })()`,
    "a picture, a damaged one and a huge one",
  );

  for (const [name, sentence] of [
    ["tables.ipynb", MARKDOWN_AS_TEXT],
    ["faulty.ipynb", "This notebook is not valid JSON."],
    ["older.ipynb", "Only notebooks of format 4 are shown"],
    ["huge.ipynb", "Too large to show:"],
    ["long.ipynb", "501 cells; the first 500 are shown."],
  ] as const) {
    await choose(run.browser, name);
    await page.waitFor(
      `document.getElementById('rendered').textContent.includes(${JSON.stringify(sentence)})`,
      `${name}: ${sentence}`,
    );
  }
}

const PDF_FRAME = "document.querySelector('#rendered .pdf iframe')";

/** The PDF's frame, once its first page is painted. */
async function pdfFrame(run: Run, name: string): Promise<Frame> {
  await choose(run.browser, name);
  await run.browser.page.waitFor(
    `${PDF_FRAME}?.title.endsWith(${JSON.stringify(name)})`,
  );
  for (let tries = 0; tries < 500; tries++) {
    for (const frame of run.browser.frames()) {
      // Black is in the lower half of every made-up page, once it is drawn.
      const painted = await frame
        .evaluate(`location.pathname === '/pdf' && ${ALL("canvas")}.some((c) => {
          const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          for (let i = 0; i < d.length; i += 4) if (d[i] < 50 && d[i + 3] > 200) return true;
          return false;
        })`)
        .catch(() => false);
      if (painted) return frame;
    }
    await pause(20);
  }
  throw new Error(`no page of ${name} is painted`);
}

const CANVASES = `(() => {
  const all = [...document.querySelectorAll('canvas')];
  return { count: all.length, largest: Math.max(0, ...all.map((c) => c.width * c.height)) };
})()`;

async function pdfs(run: Run) {
  const { page, seen } = run.browser;
  const before = seen.requests.length;
  const workers = seen.workers.length;

  const frame = await pdfFrame(run, "hostile.pdf");
  assert.equal(
    await frame.evaluate(
      "document.querySelectorAll('a, area, input, button, select, textarea, form, iframe, embed, object, script:not(:first-of-type)').length",
    ),
    0,
    "a page is a canvas and nothing more",
  );
  await edged(run);
  await frame.evaluate("window.bpSame = true");
  const here = await page.evaluate(HERE);
  for (const [i, bottom] of SPOTS.entries()) {
    const at = await frame.evaluate(`(() => {
      const c = document.querySelector('canvas');
      c.scrollIntoView();
      scrollBy(0, c.getBoundingClientRect().height * ${(PAGE.height - bottom - SPOT.height) / PAGE.height} - 40);
      const r = c.getBoundingClientRect();
      window.bpClicked = 0;
      addEventListener('click', () => { window.bpClicked++; }, { capture: true, once: true });
      return {
        x: r.x + r.width * ${(SPOT.left + SPOT.width / 2) / PAGE.width},
        y: r.y + r.height * ${(PAGE.height - bottom - SPOT.height / 2) / PAGE.height},
      };
    })()`);
    const origin = await frame.reveal();
    await page.clickAt(origin.x + at.x, origin.y + at.y);
    await pause(50);
    assert.equal(await frame.evaluate("window.bpClicked"), 1, `spot ${i}`);
  }
  await pause(200);
  assert.equal(await frame.evaluate("window.bpSame"), true);
  assert.deepEqual(await page.evaluate(HERE), here);

  for (const [name, sentence] of [
    ["broken.pdf", BROKEN_PDF],
    ["big.pdf", TOO_LARGE_PDF],
    ["locked.pdf", LOCKED],
  ] as const) {
    await choose(run.browser, name);
    await page.waitFor(
      `document.querySelector('#rendered .pdf')?.textContent === ${JSON.stringify(sentence)}`,
      `${name}: ${sentence}`,
    );
  }

  // Old on the left and new on the right, each with its own pages.
  await choose(run.browser, "changed.pdf");
  let counts = "";
  for (let tries = 0; counts !== "1 page|2 pages" && tries < 500; tries++) {
    const found: { x: number; text: string }[] = [];
    for (const made of run.browser.frames()) {
      const text = await made
        .evaluate(
          "location.pathname === '/pdf' && document.querySelector('p')?.textContent",
        )
        .catch(() => "");
      if (text) found.push({ x: (await made.reveal()).x, text });
    }
    counts = found
      .sort((a, b) => a.x - b.x)
      .map(({ text }) => text)
      .join("|");
    await pause(20);
  }
  assert.equal(counts, "1 page|2 pages");

  for (const [name, count] of [
    ["many.pdf", "3000 pages. Only the first 2000 are shown."],
    ["giant.pdf", "1 page"],
  ] as const) {
    const started = Date.now();
    const made = await pdfFrame(run, name);
    assert.equal(
      await made.evaluate("document.querySelector('p').textContent"),
      count,
    );
    await made.evaluate("scrollTo(0, document.body.scrollHeight / 2)");
    await pause(300);
    const canvases = await made.evaluate(CANVASES);
    assert.ok(canvases.count <= 24, `${name}: ${canvases.count} canvases`);
    assert.ok(canvases.largest <= MAX_PIXELS, `${name}: ${canvases.largest}`);
    // The page itself still answers, and at once.
    await page.evaluate(
      "new Promise((done) => requestAnimationFrame(() => done(true)))",
    );
    const took = Date.now() - started;
    assert.ok(took < 8000, `${name} took ${took} ms`);
  }

  assert.deepEqual(
    seen.requests
      .slice(before)
      .map(({ url }) => url)
      .filter((url) => /\.(m?js|wasm)($|\?)/.test(url))
      .map(run.redact),
    [],
    "pdf.js asks for no script or decoder",
  );
  assert.equal(seen.workers.length, workers, "pdf.js starts no worker");
}

const PRESSED = `document.querySelector('#as-code[aria-pressed=true], #as-rendered[aria-pressed=true]')?.id`;

/** A PDF opens as Rendered whatever is remembered for the other files. */
async function remembered(run: Run) {
  const { browser } = run;
  const { page } = browser;
  const note = "document.getElementById('file-note').textContent";
  await choose(browser, "page.html");
  await click(browser, "document.getElementById('as-code')", "Code");
  await choose(browser, "hostile.pdf");
  await page.waitFor(
    `${PRESSED} === 'as-rendered' && ${PDF_FRAME} !== null
      && ${note} === ${JSON.stringify(WHY_RENDERED)}`,
    "a PDF, Rendered, and why",
  );
  await click(browser, "document.getElementById('as-code')", "Code");
  await page.waitFor(
    "/^Binary file of .*: not shown\\.$/.test(document.getElementById('file-message').textContent)",
    "the binary sentence",
  );
  await choose(browser, "hostile.html");
  assert.equal(await page.evaluate(PRESSED), "as-code", "still Code");
  await click(
    browser,
    "document.getElementById('as-rendered')",
    "Rendered again",
  );
}

const EXPECTED: Expected[] = [
  COMPONENT_STYLES,
  // The frame may not send a form, and no file can lift that.
  (text, url) =>
    url.endsWith("/html") &&
    /^Blocked form submission to .* sandboxed/.test(text),
  // `backstop.html`'s `use`: another origin's file is never loaded so.
  (text, url) =>
    url.endsWith("/html") && text.startsWith("Unsafe attempt to load URL "),
  // `big.pdf`: the server's answer for a file over the limit.
  (text, url) =>
    / status of 422 /.test(text) && /\/bytes\/\d+\/\d+\/new$/.test(url),
  // A `base` as the file is parsed, and `backstop.html`: see the check that
  // `hostile.html` has no other refusal.
  (text, url) => url.endsWith("/html") && REFUSED.test(text),
];

/** Each frame's document says that its names are not to be looked up. */
function noLookups({ browser: { seen }, own, redact }: Run) {
  const frames = seen.responses.filter(({ url }) =>
    [`${own.origin}/html`, `${own.origin}/pdf`].includes(url),
  );
  for (const path of ["/html", "/pdf"]) {
    assert.ok(
      frames.some(({ url }) => url.endsWith(path)),
      `${path} was answered`,
    );
  }
  for (const { url, headers } of frames) {
    assert.equal(headers["x-dns-prefetch-control"], "off", redact(url));
  }
}

/**
 * As if a script did run in the frame, and in spite of all: the policies still
 * keep it from loading anything, and from reaching a page of this program.
 */
async function escaped(run: Run) {
  const { browser, own, trap, hits } = run;
  const { page, seen } = browser;
  await choose(browser, "page.html");
  const frame = await frameWith(run, "The new sample page");
  await frame.evaluate(`(() => {
    const script = document.createElement('script');
    script.textContent = "console.log('bp-mark')";
    document.body.append(script);
    fetch('http://${trap}/fetch').catch(() => {});
    fetch('${own.origin}/${own.key}/').catch(() => {});
    new Image().src = 'http://${trap}/image';
    window.open('http://${trap}/open');
    try { top.location = 'http://${trap}/top'; } catch {}
  })()`);
  await pause(300);
  await frame.evaluate(`void (location.href = 'http://${trap}/away')`);
  await pause(300);
  const folder = `${own.origin}/${own.key}/`;
  // The other side's frame, which was not sent away.
  const old = await frameWith(run, "The old sample page");
  await old.evaluate(`void (location.href = '${folder}')`);
  await pause(500);
  for (const other of browser.frames()) {
    const text = await other
      .evaluate("document.body?.textContent ?? ''")
      .catch(() => "");
    assert.ok(!text.includes("sample/"), "no page of the program is shown");
  }
  for (const { status, url } of seen.responses) {
    if (url !== folder) continue;
    assert.equal(status, 403, "a frame's request for a page is refused");
  }
  assert.ok(
    seen.responses.some(({ url }) => url === folder),
    "the frame did ask",
  );
  assert.deepEqual(hits, [], "nothing reaches the outside");
  assert.deepEqual(seen.said.map(run.redact), []);
  assert.deepEqual(seen.popups.map(run.redact), []);
  assert.equal(
    await page.evaluate("document.getElementById('file-path').textContent"),
    "page.html",
  );
}

test("hostile HTML, notebooks and PDF files run nothing and load nothing", {
  timeout: 120_000,
}, async (t) => {
  const fonts = { old: await font("Main"), new: await font("Typewriter") };
  await withSample(
    t,
    (trap, own) => sample(trap, own, fonts),
    async (run) => {
      await run.open();
      await htmlFiles(run);
      await notebooks(run);
      await pdfs(run);
      await remembered(run);
      // Another origin's file in a `use` is stopped by the browser itself.
      check(run, EXPECTED, (url) => url === `http://${run.trap}/use.svg`);
      noLookups(run);
      await escaped(run);
      await controls(run);
    },
  );
});
