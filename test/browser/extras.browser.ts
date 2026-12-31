// HTML inside Markdown in the built program and a real browser: what is drawn
// keeps the order and the nesting of the file, nothing from the file runs,
// loads, or changes an element, and the colour scheme picks the drawn picture.
// Run with `node --test test/browser/extras.browser.ts`, after
// `npm run build:page && cargo build --release --locked`.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  COMPONENT_STYLES,
  check,
  choose,
  click,
  type Expected,
  inPage,
  png,
  type Sample,
  withSample,
} from "./harness.ts";

/** The new side's drawing of the chosen file. */
const NEW = '#rendered .markdown[aria-label^="The new version"]';

/** The console errors that are expected. Anything else fails. */
const EXPECTED: Expected[] = [COMPONENT_STYLES];

/**
 * One README that holds every case, and a file that is only deep and long.
 * The pictures are a few grey dots; the far picture is on another host, and
 * must never be asked for.
 */
function sample(): Sample {
  const readme = [
    // An h1 inside an open div, and a link that reaches it.
    '<div align="center">',
    "",
    "# Title",
    "",
    "</div>",
    "",
    "[Title](#title)",
    "",
    // An img with a width, loaded from the project.
    '<p align="center"><img src="logo.png" width="120" alt="Logo"></p>',
    "",
    // What comes after a closed div is not inside it.
    '<div align="center">one</div>',
    "",
    "<em>two</em>",
    "",
    // Blocks that must stay text.
    "<script>alert(1)</script>",
    "",
    "<style>body { color: red }</style>",
    "",
    '<svg onload="alert(1)"><circle r="8"/></svg>',
    "",
    '<iframe src="http://outside.invalid/frame"></iframe>',
    "",
    '<form action="http://outside.invalid/post"><input name="x"></form>',
    "",
    // Attributes the file must not put on an element.
    '<img src="logo.png" alt="Hostile" onerror="alert(1)" style="color:red" class="evil" id="evil">',
    "",
    // Addresses that make no element.
    "[Evil](javascript:alert(1))",
    "",
    "[Data](data:text/html;base64,AAAA)",
    "",
    // A picture from another host: the usual note, and no request.
    '<img src="http://outside.invalid/far.png" alt="far">',
    "",
    // A picture whose dark source the colour scheme shows.
    '<picture><source media="(prefers-color-scheme: dark)" srcset="dark.png"><img src="light.png" alt="Logo" width="120"></picture>',
    "",
    // Inline elements, one left unclosed, and a stray close. The unclosed one
    // is last: what it leaves open is the end of the document.
    "a <sub>b</sub> c",
    "",
    "a stray </p> here",
    "",
    "an <sub>unclosed",
    "",
  ].join("\n");
  const deep = [
    "# Deep",
    "",
    "<div>".repeat(2_000),
    "",
    "<a ".repeat(25_000),
    "",
  ].join("\n");
  return {
    before: { "notes.txt": "Made-up sample." },
    after: {
      "README.md": readme,
      "deep.md": deep,
      "logo.png": png(8, 8, 40),
      "dark.png": png(8, 8, 20),
      "light.png": png(8, 8, 200),
    },
  };
}

/** Every picture the README can load, and loaded. */
const PICTURES = inPage(`const all = [...document.querySelectorAll(
  ${JSON.stringify(`${NEW} .md-picture img`)},
)];
return all.length === 4 && all.every((i) => i.complete && i.naturalWidth > 0);`);

/** What the drawing holds, for the assertions below. */
const DRAWING = (body: string) =>
  inPage(`const md = document.querySelector(${JSON.stringify(NEW)});
if (md === null) return null;
${body}`);

test("HTML inside Markdown draws as made elements, and nothing from the file runs", {
  timeout: 120_000,
}, async (t) => {
  await withSample(t, sample, async (run) => {
    const { browser } = run;
    const { page } = browser;
    await run.open();

    await choose(browser, "README.md");
    await click(browser, "document.getElementById('as-rendered')", "Rendered");
    await page.waitFor(PICTURES, "the four pictures");

    // An h1 inside the open div, with its anchor.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const h1 = md.querySelector('h1');
return h1 === null ? null : [h1.textContent, h1.closest('div.md-center') !== null];`),
      ),
      ["Title", true],
      "the h1 is inside a div.md-center",
    );
    await click(
      browser,
      `deep('#rendered a.md-anchor').find((e) => e.textContent === 'Title')`,
      "the anchor link",
    );
    await page.waitFor(
      `document.activeElement?.id === 'md-new-title'`,
      "the link reaches the heading",
    );

    // An img with its width, loaded from the project.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const img = md.querySelector('p.md-center img');
return img === null ? null : [img.getAttribute('width'), img.alt, img.complete && img.naturalWidth > 0];`),
      ),
      ["120", "Logo", true],
      "the img has its width and loaded",
    );

    // What follows a closed div is not inside it.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const one = [...md.querySelectorAll('div.md-center')].find((d) => d.textContent === 'one');
const em = md.querySelector('em');
return [one !== undefined, one !== null && em !== null && !em.closest('div.md-center'), one !== null && !one.querySelector('em')];`),
      ),
      [true, true, true],
      "the em stands outside the closed div",
    );

    // Inline elements, an unclosed one, and a stray close shown as text.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const subs = [...md.querySelectorAll('sub')];
return [
  subs.map((s) => s.textContent),
  subs[1]?.parentElement?.tagName === 'P',
  md.textContent.includes('a stray </p> here'),
  md.querySelectorAll('sub').length === 2,
];`),
      ),
      [["b", "unclosed"], true, true, true],
      "sub, the unclosed sub, and the stray close",
    );

    // The blocks stay text, and make no element of their kind.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`return [
  ['<script>', '</script>', '<style>', '</style>', '<svg', '</svg>', '<circle', '<iframe', '</iframe>', '<form', '</form>'].every((s) => md.textContent.includes(s)),
  md.querySelectorAll('script, style, svg, iframe, form, input, link, meta').length,
];`),
      ),
      [true, 0],
      "the hostile blocks are text only",
    );

    // No attribute of the file is on any element.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const hostile = md.querySelector('img[alt="Hostile"]');
return [
  hostile !== null,
  [...md.querySelectorAll('*')].some((e) => e.getAttribute('onerror') !== null || e.classList.contains('evil') || e.getAttribute('id') === 'evil'),
  document.getElementById('evil') === null,
  [...md.querySelectorAll('[style]')].some((e) => (e.getAttribute('style') ?? '').includes('red')),
];`),
      ),
      [true, false, true, false],
      "onerror, style, class and id are on no element",
    );

    // javascript: and data: make no link; the far picture is a note only.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const links = [...md.querySelectorAll('a')];
return [
  links.every((a) => { const href = a.getAttribute('href'); return href === null || /^(https?|mailto):/.test(href); }),
  links.some((a) => a.textContent === 'Evil' || a.textContent === 'Data'),
  md.querySelector('img[alt="far"]') === null,
  md.textContent.includes('Picture not loaded: http://outside.invalid/far.png'),
];`),
      ),
      [true, false, true, true],
      "no element for a javascript or data link, and the far picture is a note",
    );

    // The colour scheme picks the picture: in the dark the source shows and
    // the img stands aside; in the light the reverse.
    await page.look(1400, "dark");
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const src = md.querySelector('.md-src-dark');
const back = md.querySelector('.md-fallback');
const img = src?.querySelector('img');
return [
  src !== null && getComputedStyle(src).display !== 'none',
  back !== null && getComputedStyle(back).display === 'none',
  img !== null && img.complete && img.naturalWidth > 0,
];`),
      ),
      [true, true, true],
      "in the dark the source shows and the fallback does not",
    );
    await page.look(1400, "light");
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const src = md.querySelector('.md-src-dark');
const back = md.querySelector('.md-fallback');
return [
  src !== null && getComputedStyle(src).display === 'none',
  back !== null && getComputedStyle(back).display !== 'none',
];`),
      ),
      [true, true],
      "in the light the fallback shows and the source does not",
    );

    // Deep and long: drawn without hanging, the nesting cut at its limit.
    const started = Date.now();
    await choose(browser, "deep.md");
    await page.waitFor(
      DRAWING(`return md !== null
  && md.querySelectorAll('div').length === 32
  && md.textContent.includes('<div><div>')
  && md.textContent.includes('<a <a ');`),
      "the deep drawing",
    );
    assert.ok(Date.now() - started < 15_000, "the deep file draws quickly");

    check(run, EXPECTED);
  });
});
