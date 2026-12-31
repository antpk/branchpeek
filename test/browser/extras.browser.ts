// What the built program and a real browser do with three extras: HTML inside
// Markdown keeps the order and the nesting of the file, nothing from the file
// runs, loads, or changes an element, and the colour scheme picks the drawn
// picture; the two sides of a changed PDF scroll together; and the two sides
// of a changed HTML page scroll together.
// Run with `node --test test/browser/extras.browser.ts`, after
// `npm run build:page && cargo build --release --locked`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Spot, spotOf, topOf } from "../../page/src/pdf-rules.ts";
import type { Frame } from "./devtools.ts";
import {
  COMPONENT_STYLES,
  check,
  choose,
  click,
  type Expected,
  inPage,
  pause,
  png,
  type Run,
  type Sample,
  withSample,
} from "./harness.ts";
import { PAGE, pages } from "./pdf-sample.ts";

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
    // A block of text only stays inside the open div it stands between.
    '<div align="center">',
    "",
    "<marquee>x</marquee>",
    "",
    "</div>",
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
    // The same addresses written as raw HTML: no element, and no literal
    // close left behind.
    '<a href="javascript:alert(1)">Evil</a>',
    "",
    '<a href="data:text/html;base64,AAAA">Data</a>',
    "",
    // A relative address of a listed file is a link, and a title is kept.
    '<a href="logo.png">The logo</a>',
    "",
    '<a href="https://example.invalid/" title="Tip">Outside</a>',
    "",
    // A picture from another host: the usual note, and no request.
    '<img src="http://outside.invalid/far.png" alt="far">',
    "",
    // A picture whose dark source the colour scheme shows.
    '<picture><source media="(prefers-color-scheme: dark)" srcset="dark.png"><img src="light.png" alt="Logo" width="120"></picture>',
    "",
    // Inline elements, one left unclosed, and a stray close. The unclosed one
    // stays unclosed: it is drawn inside its paragraph and never closed.
    "a <sub>b</sub> c",
    "",
    "a stray </p> here",
    "",
    "an <sub>unclosed",
    "",
    // A close of an outer element closes the ones inside it: what follows is
    // in neither of them.
    "<div><sub>inner</div>",
    "",
    "<em>after</em>",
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
  md.querySelectorAll('sub').length === 3,
];`),
      ),
      [["b", "unclosed", "inner"], true, true, true],
      "sub, the unclosed sub, and the stray close",
    );

    // A close of an outer element closes the ones inside it: `after` is in
    // neither the sub nor that div.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const sub = [...md.querySelectorAll('sub')].find((s) => s.textContent === 'inner');
const box = sub?.parentElement;
const em = [...md.querySelectorAll('em')].find((e) => e.textContent === 'after');
return [
  sub !== undefined && box?.tagName === 'DIV',
  em !== undefined && !box?.contains(em),
  em !== undefined && !sub?.contains(em),
];`),
      ),
      [true, true, true],
      "the outer close ends the sub and the div with it",
    );

    // A block of text only stays inside the open div it stands between.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const box = [...md.querySelectorAll('div.md-center')].find((d) => d.textContent.includes('<marquee>'));
return [
  box !== undefined,
  box?.querySelector('p')?.textContent === '<marquee>x</marquee>',
];`),
      ),
      [true, true],
      "the literal-only block stays inside the div",
    );

    // Raw HTML addresses: javascript: and data: make no element and leave no
    // literal close; a listed file is a link; a title is kept.
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`const links = [...md.querySelectorAll('a')];
return [
  !links.some((a) => a.textContent === 'Evil' || a.textContent === 'Data'),
  !md.textContent.includes('</a>'),
  links.some((a) => a.classList.contains('md-file') && a.textContent === 'The logo'),
  links.some((a) => a.title === 'Tip' && a.href.startsWith('https://example.invalid/')),
];`),
      ),
      [true, true, true, true],
      "raw HTML: no element for the bad addresses, the file is a link, the title kept",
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

/** A file of more allowed elements than one side may draw. */
function manySample(): Sample {
  return {
    before: { "many.md": "<br>".repeat(10) },
    after: { "many.md": "<br>".repeat(50_100) },
  };
}

test("more elements than a side may draw ends in the cut note", {
  timeout: 120_000,
}, async (t) => {
  await withSample(t, manySample, async (run) => {
    const { browser } = run;
    const { page } = browser;
    await run.open();
    await choose(browser, "many.md");
    await click(browser, "document.getElementById('as-rendered')", "Rendered");
    const started = Date.now();
    await page.waitFor(
      DRAWING(`return md !== null && md.querySelector('p.md-cut') !== null;`),
      "the cut note",
    );
    assert.ok(Date.now() - started < 30_000, "the big file draws quickly");
    assert.deepEqual(
      await page.evaluate(
        DRAWING(`return [
  md.querySelector('p.md-cut')?.textContent,
  md.querySelectorAll('br').length <= 50_000,
  // The drawn cap holds; the note is the one element past it.
  md.querySelectorAll('*').length <= 50_001,
];`),
      ),
      ["The rest is too long to show. Code shows all of it.", true, true],
      "the note shows and the drawn side holds the cap, not more",
    );
    check(run, EXPECTED);
  });
});

/** A PDF whose old side has 3 pages and whose new side has 8. */
function pdfSample(): Sample {
  return {
    before: { "changed.pdf": pages(3, PAGE.width, PAGE.height) },
    after: { "changed.pdf": pages(8, PAGE.width, PAGE.height) },
  };
}

/** `document.querySelectorAll` that no name in a file can stand in for. */
const ALL = (selector: string) =>
  `Array.from(Document.prototype.querySelectorAll.call(document, ${JSON.stringify(selector)}))`;

/** Black is in the lower half of every made-up page, once it is drawn. */
const PAINTED = `location.pathname === '/pdf' && ${ALL("canvas")}.some((c) => {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  for (let i = 0; i < d.length; i += 4) if (d[i] < 50 && d[i + 3] > 200) return true;
  return false;
})`;

/** The frame's page boxes, in document coordinates. */
const BOXES = `${ALL(".page")}.map((b) => {
  const r = b.getBoundingClientRect();
  return { top: r.top + scrollY, height: r.height };
})`;

/** Scrolls `frame` to `at` into page `index`, as a reader would. */
const toSpot = (frame: Frame, index: number, at: number) =>
  frame.evaluate(`(() => {
    const boxes = ${ALL(".page")};
    const r = boxes[${index}].getBoundingClientRect();
    scrollTo(0, r.top + scrollY + ${at} * r.height);
  })()`);

type Box = { top: number; height: number };

/** The frame's place, among its page boxes. */
const placeOf = async (frame: Frame): Promise<Spot> => {
  const [top, boxes] = (await Promise.all([
    frame.evaluate("scrollY"),
    frame.evaluate(BOXES),
  ])) as [number, Box[]];
  return spotOf(top, boxes.length, (i) => boxes[i]);
};

/** The same page, and a place within a small tolerance of the one wanted. */
const sameSpot = (got: Spot, want: Spot) =>
  got.page === want.page && Math.abs(got.at - want.at) <= 0.005;

/** The two frames of `changed.pdf`, once both are painted: old first. */
async function pdfSides(run: Run): Promise<[Frame, Frame]> {
  const { frames } = run.browser;
  await choose(run.browser, "changed.pdf");
  for (let tries = 0; ; tries++) {
    const found: { x: number; text: string; frame: Frame }[] = [];
    for (const frame of frames()) {
      const text = await frame
        .evaluate(
          "location.pathname === '/pdf' && document.querySelector('p')?.textContent",
        )
        .catch(() => "");
      if (text) found.push({ x: (await frame.reveal()).x, text, frame });
    }
    const pair = found.sort((a, b) => a.x - b.x);
    if (
      pair.length === 2 &&
      pair[0].text === "3 pages" &&
      pair[1].text === "8 pages"
    ) {
      for (const { frame } of pair) {
        for (let painted = 0; ; painted++) {
          if (await frame.evaluate(PAINTED).catch(() => false)) break;
          assert.ok(painted < 500, "a page of changed.pdf is painted");
          await pause(20);
        }
      }
      return [pair[0].frame, pair[1].frame];
    }
    assert.ok(tries < 500, "changed.pdf: the old and the new frame");
    await pause(20);
  }
}

/** Waits until `frame` rests within `tol` pixels of the spot `want`. */
async function waitSpot(
  frame: Frame,
  want: Spot,
  boxes: Box[],
  tol = 2,
): Promise<number> {
  const to = topOf(want, boxes.length, (i) => boxes[i]);
  for (let tries = 0; ; tries++) {
    const top = (await frame.evaluate("scrollY")) as number;
    if (Math.abs(top - to) <= tol) return top;
    assert.ok(tries < 500, `the frame reaches page ${want.page} at ${want.at}`);
    await pause(20);
  }
}

/** Waits until `frame` rests at the spot `want`, by the boxes it has now. */
async function waitPlace(frame: Frame, want: Spot): Promise<void> {
  for (let tries = 0; ; tries++) {
    if (sameSpot(await placeOf(frame), want)) return;
    assert.ok(tries < 500, `the frame reaches page ${want.page} at ${want.at}`);
    await pause(20);
  }
}

/** Waits until `frame` rests at the very end of its document. */
async function waitEnd(frame: Frame): Promise<number> {
  for (let tries = 0; ; tries++) {
    const [top, end] = (await frame.evaluate(
      "[scrollY, document.documentElement.scrollHeight - document.documentElement.clientHeight]",
    )) as [number, number];
    if (Math.abs(top - end) <= 1) return top;
    assert.ok(tries < 500, "the frame rests at its end");
    await pause(20);
  }
}

test("the two sides of a changed PDF scroll together", {
  timeout: 120_000,
}, async (t) => {
  await withSample(t, pdfSample, async (run) => {
    const { browser } = run;
    const { page } = browser;
    await run.open();
    const [oldFrame, newFrame] = await pdfSides(run);
    const oldBoxes = (await oldFrame.evaluate(BOXES)) as Box[];
    const newBoxes = (await newFrame.evaluate(BOXES)) as Box[];

    // Scrolling the old frame to the middle of page 2 brings the new frame
    // to the same page and place.
    await toSpot(oldFrame, 1, 0.5);
    await pause(500);
    const oldTop = (await oldFrame.evaluate("scrollY")) as number;
    const want = spotOf(oldTop, oldBoxes.length, (i) => oldBoxes[i]);
    assert.ok(
      sameSpot(want, { page: 1, at: 0.5 }),
      "the old frame is mid page 2",
    );
    const newTop = await waitSpot(newFrame, want, newBoxes);
    assert.ok(
      sameSpot(
        spotOf(newTop, newBoxes.length, (i) => newBoxes[i]),
        want,
      ),
      "the new frame is at the same page and place",
    );

    // The old frame does not move again afterwards: no chasing.
    await pause(400);
    assert.equal(
      (await oldFrame.evaluate("scrollY")) as number,
      oldTop,
      "the old frame rests where the reader put it",
    );

    // Scrolling the new frame to page 7 leaves the old frame resting at its
    // end, and the new frame where it was put.
    await toSpot(newFrame, 6, 0.5);
    await waitEnd(oldFrame);
    assert.ok(
      sameSpot(await placeOf(newFrame), { page: 6, at: 0.5 }),
      "the new frame stays at page 7",
    );

    // Scrolling the old frame again moves the new frame again.
    await toSpot(oldFrame, 0, 0.5);
    await waitSpot(newFrame, { page: 0, at: 0.5 }, newBoxes);

    // One column: the new side is shown and the old side is hidden. Scroll
    // the new side to the middle of page 2, then switch to the old side:
    // the follow that arrived while it was hidden lands when it is shown,
    // at the linked place.
    await page.evaluate(`(() => {
      const choice = document.getElementById('view');
      choice.value = 'unified';
      choice.dispatchEvent(new Event('change'));
    })()`);
    await page.waitFor(
      "!document.getElementById('one-side').hidden",
      "the side buttons",
    );
    // The frame has its new width before the reader scrolls it.
    await pause(300);
    await toSpot(newFrame, 1, 0.5);
    // The follow reaches the hidden side without moving the shown one, so
    // the new frame stays where it was put. Checked before the swap, because
    // a side that is hidden no longer reports its place.
    await pause(250);
    assert.ok(
      sameSpot(await placeOf(newFrame), { page: 1, at: 0.5 }),
      "the new frame stays where it was put",
    );
    await click(browser, "document.getElementById('side-old')", "the old side");
    await page.waitFor(
      "document.getElementById('side-old').getAttribute('aria-pressed') === 'true'",
      "the old side shown",
    );
    // The shown side is wider now than in two columns: the place is asked
    // for by the spot, not by the pixels of the older width.
    await waitPlace(oldFrame, { page: 1, at: 0.5 });

    check(run, EXPECTED);
  });
});

/**
 * A made-up HTML page: `count` paragraphs of made-up text, a script that must
 * never run, and a picture from another host that must never be asked for.
 */
function htmlPage(count: number, style = ""): string {
  return [
    style,
    "<script>alert(1)</script>",
    '<img src="http://outside.invalid/pixel.png" alt="far">',
    ...Array.from(
      { length: count },
      (_, i) =>
        `<p>Made-up paragraph ${i + 1}: the quick brown fox and the lazy dog walked home through the rain, and back again to the meadow by the old stone wall.</p>`,
    ),
  ].join("\n\n");
}

/** Two changed HTML files: each old side is about 2 screens, each new one 4 times as long. */
function htmlSample(): Sample {
  const smooth = "<style>html{scroll-behavior:smooth}</style>";
  return {
    before: {
      "plain.html": htmlPage(20),
      "smooth.html": htmlPage(24, smooth),
    },
    after: {
      "plain.html": htmlPage(80),
      "smooth.html": htmlPage(96, smooth),
    },
  };
}

/** The paragraph count of an HTML frame, or -1 for any other frame. */
const PARAGRAPHS = `location.pathname === '/html'
  ? Array.from(Document.prototype.querySelectorAll.call(document, 'p')).length
  : -1`;

/** The two frames of an HTML file, once both are drawn: old first. */
async function htmlSides(
  run: Run,
  oldCount: number,
  newCount: number,
): Promise<[Frame, Frame]> {
  const { frames } = run.browser;
  for (let tries = 0; ; tries++) {
    const found: { x: number; count: number; frame: Frame }[] = [];
    for (const frame of frames()) {
      const count = (await frame
        .evaluate(PARAGRAPHS)
        .catch(() => -1)) as number;
      if (count === oldCount || count === newCount) {
        found.push({ x: (await frame.reveal()).x, count, frame });
      }
    }
    const pair = found.sort((a, b) => a.x - b.x);
    if (
      pair.length === 2 &&
      pair[0].count === oldCount &&
      pair[1].count === newCount
    ) {
      return [pair[0].frame, pair[1].frame];
    }
    assert.ok(tries < 500, "the old and the new HTML frame");
    await pause(20);
  }
}

/**
 * Waits until the frame has a size, its document scrolls, and its height
 * rests: the frames settle before a reader moves one.
 */
async function settled(frame: Frame): Promise<void> {
  let last = -1;
  for (let tries = 0; ; tries++) {
    const [width, height, tall] = (await frame.evaluate(
      "[innerWidth, innerHeight, document.documentElement.scrollHeight]",
    )) as [number, number, number];
    if (width > 0 && height > 0 && tall > height && tall === last) return;
    last = tall;
    assert.ok(tries < 500, "the frame settles");
    await pause(20);
  }
}

/** Scrolls `frame` to `share` of its scroll range, as a reader would. */
const toShare = (frame: Frame, share: number) =>
  frame.evaluate(`(() => {
    const max = document.documentElement.scrollHeight - innerHeight;
    scrollTo({ top: ${share} * max, left: scrollX, behavior: 'instant' });
    return max;
  })()`);

/** Waits until `frame` rests within `tol` of `share` of its scroll range. */
async function waitShare(
  frame: Frame,
  share: number,
  tol = 0.005,
): Promise<void> {
  for (let tries = 0; ; tries++) {
    const at = (await frame.evaluate(
      "document.documentElement.scrollHeight > innerHeight ? scrollY / (document.documentElement.scrollHeight - innerHeight) : -1",
    )) as number;
    if (Math.abs(at - share) <= tol) return;
    assert.ok(tries < 500, `the frame reaches the share ${share}`);
    await pause(20);
  }
}

test("the two sides of a changed HTML page scroll together", {
  timeout: 120_000,
}, async (t) => {
  await withSample(t, htmlSample, async (run) => {
    const { browser } = run;
    await run.open();

    // The plain file: the old side about 2 screens, the new 4 times as long.
    await choose(browser, "plain.html");
    await click(browser, "document.getElementById('as-rendered')", "Rendered");
    const [oldFrame, newFrame] = await htmlSides(run, 20, 80);
    await settled(oldFrame);
    await settled(newFrame);

    // Scrolling the old side to half its range brings the new side to half
    // of its range.
    await toShare(oldFrame, 0.5);
    await waitShare(newFrame, 0.5);

    // The old side does not move again afterwards: no chasing.
    const held = (await oldFrame.evaluate("scrollY")) as number;
    await pause(400);
    assert.equal(
      (await oldFrame.evaluate("scrollY")) as number,
      held,
      "the old side rests where the reader put it",
    );

    // Scrolling the new side to its end brings the old side to its end.
    await toShare(newFrame, 1);
    await waitShare(oldFrame, 1);
    const [top, end] = (await oldFrame.evaluate(
      "[scrollY, document.documentElement.scrollHeight - innerHeight]",
    )) as [number, number];
    assert.ok(
      Math.abs(top - end) <= 1,
      "the old side rests at its end, not past it",
    );

    // The smooth file behaves the same: the file's CSS may ask for a smooth
    // scroll, and the linked place is still set at once.
    await choose(browser, "smooth.html");
    const [smoothOld, smoothNew] = await htmlSides(run, 24, 96);
    await settled(smoothOld);
    await settled(smoothNew);
    await toShare(smoothOld, 0.5);
    await waitShare(smoothNew, 0.5);
    const smoothHeld = (await smoothOld.evaluate("scrollY")) as number;
    await pause(400);
    assert.equal(
      (await smoothOld.evaluate("scrollY")) as number,
      smoothHeld,
      "the smooth side rests where the reader put it",
    );

    // The file's script and its outside picture ran and loaded nothing.
    check(run, EXPECTED);
  });
});
