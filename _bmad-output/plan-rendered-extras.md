---
title: 'Part 6b: safe HTML in Markdown, and framed sides scroll together'
type: feature
ticket: ''
created: '2026-12-31'
status: done
baseline_revision: 'a2ea1932fc8f59324b6431f6ff536eabfef1b129'
route: full
route_source: auto
risk: medium
review: thorough
review_source: pinned
lenses_ran: ['blind-hunter', 'edge-case-hunter', 'verification-gap']
review_loop_iteration: 0
followup_review_recommended: false
context: ['AGENTS.md', 'docs/plan.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Raw HTML in Markdown shows as text, so README logos and centred headings look wrong. The old and new side of an HTML page or PDF scroll each on its own.

**Approach:** Draw a small allow list of HTML by creating elements one by one, and link the two frames' scrolling with messages that carry only numbers. Success: a made-up README with a centred logo looks as meant with no request leaving the machine, and scrolling one side of a PDF or page moves the other without chasing.

## Boundaries & Constraints

**Always:** Pictures and links go through `classify` / `pictureTarget` as Markdown ones do. Anything outside the allow list stays visible as text. Reviewed-file scripts never run. Messages are checked for sender and range.

**Never:** `innerHTML`, `DOMParser` or any parsing of the file's HTML by the browser; `style`, `class`, `id`, `on*`, forms, frames, scripts, inline SVG; a wider content security policy (stop and ask); change highlighting; horizontal scroll sync.

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| H1 | Split block | `<div align="center">`, blank line, `# Title`, blank line, `</div>` | Title drawn inside a centred div | — |
| H2 | Split inline | `a <sub>b</sub> c` | `b` in a sub element | — |
| H3 | Unclosed | `<sub>x` | Closed at the end of its block list or inline run | — |
| H4 | Stray or wrong nesting | `</p>` with none open; `<b><i></b></i>` | Stray close shows as text; closing an outer one closes the inner | — |
| H5 | Disallowed | `<script>..</script>`, `<style>`, `<svg>`, `<iframe>`, `<form>` | Whole run up to its close stays as text | — |
| H6 | Attributes | `onerror`, `style`, `class`, `id`, `srcset` on img | Dropped, element still drawn | — |
| H7 | Addresses | `javascript:`, `data:`, internet picture | No link; picture replaced by the usual note | — |
| H8 | Hostile size | 512 KiB of `<a "`, of `<div>`, deep nesting | Linear time; past `MAX_DEPTH` tags show as text; `MAX_ELEMENTS` still holds | "rest too long" note |
| S1 | PDF | One side scrolled | Other goes to the same page and place within it | Fewer pages: it stays at its end |
| S2 | HTML | One side scrolled | Other goes to the same share of its scroll range | Not scrollable: stays |
| S3 | One side missing | Added or deleted file | Nothing to link | — |
| S4 | Echo | A side moved by the page | Its report never moves the other side | — |

</frozen-after-approval>

## Code Map

- `page/src/markdown-rules.ts` -- pure rules: `classify`, `pictureTarget`, `decodeEntities`, `dropComments`, `htmlPieces`, `MAX_DEPTH`, `MAX_ELEMENTS`
- `page/src/renderers/markdown.ts` -- `rawHtml()` shows HTML as text; `draw()`/`inline()`/`writeTokens()` walk tokens; `link()`, `loadPictures()`, `standIns()`; notebooks reuse all of it
- `page/src/style.css` -- `.markdown`, `.md-html`, `.md-center`; colour scheme follows the system only
- `page/pdf/main.ts`, `page/src/pdf.ts`, `page/src/pdf-rules.ts` -- PDF frame, its sheet proxy and message checks; `pending`/`settle()` already waits for a size
- `page/html/main.ts`, `page/src/html-frame.ts`, `page/src/renderers/html.ts`, `page/src/html-rules.ts` -- the same for HTML; the frame's own document scrolls; the frame uses saved DOM methods
- `page/src/rendered-view.ts` -- `setUpRenderedView`, `scrollTo()` copies pixels to every `.sheet` on a side switch

## Tasks & Acceptance

**Execution:** (one Qwen task each)
- [x] `page/src/markdown-html.ts`, `test/markdown-html.test.ts` -- pure linear tag tokenizer with the allow list and attribute checks (H4-H8)
- [x] `page/src/renderers/markdown.ts`, `style.css` -- build elements with an open-element stack per token list; links and pictures through existing rules (H1-H3, H7)
- [x] same -- `picture`/`source` for the colour scheme
- [x] `pdf-rules.ts`, `html-rules.ts`, tests -- `follow` and `lead` message shapes with range checks, page/place arithmetic
- [x] `page/pdf/main.ts`, `pdf.ts`, `rendered-view.ts` -- PDF sides linked (S1, S3, S4)
- [x] `page/html/main.ts`, `html-frame.ts`, `renderers/html.ts` -- HTML sides linked (S2, S4)
- [x] `test/browser/extras.browser.ts` -- real-browser checks; measure smoothness on a large made-up PDF; screenshots

**Acceptance Criteria:**
- WHEN a Markdown file holds any HTML, the system shall load nothing from outside and run no script.
- WHEN one linked side is scrolled, the system shall move the other once and not move the first again.

## Implementation Notes

**Item 1 -- `page/src/markdown-html.ts`, `test/markdown-html.test.ts` (done, tests pass).**

- `htmlTokens(html): Piece[]` splits one raw HTML string: comments dropped through `dropComments` (an unclosed one stays as text), attribute values through `decodeEntities`, both from `markdown-rules.ts`.
- A well-formed tag of a name that is not allowed is a `literal`; a raw-content element is one `literal` from its opening tag up to and including its matching `</name >` (case-insensitive), or to the end of the file. The closer search steps one character past each `<` it checks and never lower-cases the whole string, so it is linear.
- Anything that is not a well-formed tag becomes text and merges with the text around it; an unquoted value or attribute name stops at `<` and scanning resumes there; an unterminated quoted value takes the rest of the file as text; a quote where a name should be ends the tag as text. Every character stays in some piece.
- The first occurrence of an attribute name wins, even when its value fails its rule. Rules are looked up with `Object.hasOwn`, so names such as `__proto__` or `constructor` find no rule and are never set on the attrs object.
- `source` is dropped whole, with no piece, unless its media is exactly `(prefers-color-scheme: dark)` or `(prefers-color-scheme: light)` and its srcset is one address (no whitespace, no comma).
- Files touched: `page/src/markdown-html.ts` (new), `test/markdown-html.test.ts` (new), this plan file. Nothing else; nothing imports the new module yet, so `page/dist` and Rust are untouched.
- Verified per this run's brief: `npm test` (191 pass, 19 new, 0 fail), `npm run types`, `npm run lint` (exit 0; its 2 warnings and 1 info are pre-existing in `page/src/style.css`), and `node scripts/scan.ts` clean. The timing suite scans 8 hostile inputs of 512 KiB in about 190 ms together. The plan's full `## Verification` (`npm run check`, browser tests) belongs to the whole plan and later items.
- Matrix audit, rows in this item's scope: H4 -- close pieces carry their raw text and a lone `</div>` stands alone (the renderer decides stray closes, item 2); H5 -- raw-content and disallowed-name tests; H6 -- the attribute tests; H7 -- `javascript:` hrefs are returned as-is (classify runs in item 2); H8 -- the 512 KiB timing tests (`MAX_DEPTH`/`MAX_ELEMENTS` are the renderer's, item 2). All covering tests ran and passed. H1-H3 and S1-S4 belong to later items of this plan.

**Item 2 -- `page/src/renderers/markdown.ts`, `style.css` (done, tests pass).**

- `htmlTokens` pieces are drawn by `drawHtml`: `text` pieces become text nodes of `decodeEntities(value)`; `literal` pieces go into `.md-html` (a `div` for a block token with nothing open, a `span` otherwise). Nothing is parsed: elements are made with `make()`, and only the attributes the design notes name are ever set (`align` as a class, `width`/`height` on table/td/th, `open` on details, `title` where listed). A token with no open or close piece keeps today's `rawHtml` behaviour.
- One stack per token list (`Scope`): `writeTokens`, each `inline()` run and each list/table-cell list gets its own. `into()` stands every token in the deepest open element, so `<div align="center">` + `# Title` + `</div>` puts the h1 inside the div (H1) and `a <sub>b</sub> c` nests (H2). What is still open stays open until its list ends (H3); its headings get their anchor ids then.
- Void elements are never pushed. A close tag closes the nearest open element of that name in the same scope, with those inside it; with none open it shows as literal text (H4). A tag that would make the nesting deeper than `MAX_DEPTH`, counting the Markdown depth and the stack, shows as literal text; `make()` still throws `FULL` past `MAX_ELEMENTS` (H8).
- `anchor()` is factored out of `link()` and both Markdown and HTML links use it: external gets the same attributes, anchor/path the same `control()` and `page.links`. `javascript:`, `data:` or no href makes no element, but its drawn close tag is still absorbed; an `a` inside an open `a` is literal text (H7).
- `img` pushes the same `Picture` record a Markdown image makes (holder `span.md-picture`), so `loadPictures`/`standIns` apply the same rules; the record gained optional `width`/`height`, set on the loaded copy. An `img` with no `src` shows its alt text only and never asks for anything. `<source>` pieces are ignored and `<picture>` is drawn as a plain element: the colour-scheme pick is item 3.
- HTML h1-h6 get `tabIndex -1` and the same slug id as Markdown headings, set once the element is closed or its scope ends, so `#anchor` links reach them.
- CSS: `.md-left` text-align beside the existing centre/right; `.md-picture.md-left`/`.md-right` float a drawn `img`.
- Files touched: `page/src/renderers/markdown.ts`, `page/src/style.css`, this plan file.
- Verified per this run's brief: `npm run build:page`, `npm test` (191 pass, 0 fail), `npm run types`, `npm run lint` (exit 0; its 2 warnings and 1 info are pre-existing in `page/src/style.css`), `node scripts/scan.ts` clean. The real-browser test is a later item; `npm run check` belongs to the whole plan.
- Matrix audit, rows in this item's scope (task 2: H1-H3, H7, plus the renderer halves of H4 and H8): H7's decision half is covered by tests that ran and passed -- `classify` on `javascript:`/`data:` in `test/markdown.test.ts`, and the tokenizer keeping the address as it is in `test/markdown-html.test.ts`. H1-H3 and the DOM halves of H4, H7 and H8 need a real browser; this project tests its renderer only in `test/browser/`, and `test/browser/extras.browser.ts` is a later task of this plan, as this run's brief set. H5, H6 are the tokenizer's (item 1). All covering tests that exist ran and passed (191/191).

**Item 3 -- `page/src/renderers/markdown.ts`, `page/src/style.css` (done, tests pass).**

- A `source` inside an open `picture` pushes one more record to `page.pictures` (same rules as an `img`: project files only, through `classify`/`pictureTarget`), with the source address and the img's alt/width/height copied to every record still pending in that picture. The first source of each scheme wins; a `source` outside a picture is ignored; a picture with only an img behaves as before.
- No `<source>` element, no `srcset` attribute, no JavaScript listener: the holders get classes (`md-src-dark`/`md-src-light` for the source, `md-fallback` for the img, `md-has-dark`/`md-has-light` on the picture) and CSS does the pick: `@media (prefers-color-scheme: dark)` shows the matching source and hides the fallback in that scheme only. Nothing uses `display:contents`, so a link wrapping a picture keeps its box.
- Files touched: `page/src/renderers/markdown.ts`, `page/src/style.css`.
- Verified per this run's brief: `npm run build:page`, `npm test` (191 pass, 0 fail), `npm run types`, `npm run lint` (its 2 warnings and 1 info are pre-existing in `page/src/style.css`), `node scripts/scan.ts` clean, and the real-browser test below.

**Browser test task -- `test/browser/extras.browser.ts` (HTML-in-Markdown part done; the PDF smoothness measurement and screenshots remain).**

- One real-browser test on a made-up sample: a README holding every drawing case (centred div with a split h1 and its anchor link, an img with its width, an element after a closed div, sub/sup inline, an unclosed sub, a stray `</p>` as text, script/style/svg/iframe/form blocks as text, dropped `onerror`/`style`/`class`/`id`, `javascript:`/`data:` links making no element, an internet picture showing the usual note with no request), and a deep file (2000 nested divs, 25 000 `<a `) that draws within the limit. The colour-scheme pick is checked in both schemes through the DevTools emulation. `check()` asserts nothing reached the trap, no script ran, and no unexpected console error.
- Files touched: `test/browser/extras.browser.ts` (new), this plan file.
- Verified per this run's brief: `node --test test/browser/extras.browser.ts` passes; `npm test` 191 pass / 0 fail; `npm run types` clean; `npm run lint` (its 2 warnings and 1 info are pre-existing); `node scripts/scan.ts` clean.
- No bug in the drawing code was found by these tests.

**Item 4 -- `page/src/pdf-rules.ts`, `page/src/html-rules.ts`, tests (done, tests pass).**

- `pdf-rules`: `Spot` is an integer page 0..MAX_PAGES-1 and a finite share 0..1 of it. `ToFrame` gains `{ type: "follow" } & Spot`, which `readToFrame` checks with the same `spot` reader that checks a scroll report's `lead`. The frame's scroll message gains `lead: Spot | null`: absent or null reads as null, and a present but invalid lead rejects the whole message.
- `spotOf(top, count, box)`: `{ page: 0, at: 0 }` for `top <= 0` or no boxes; otherwise binary search for the last box whose `top` is at or below `top`, so `box` is asked only O(log n) times (a test counts the asks), `at` clamped to 0..1 and 0 for a box of no height; above the first box it is `{ 0, 0 }`. `topOf(spot, count, box)`: `{ 0, 0 }` gives 0; `page >= count` gives `Number.MAX_SAFE_INTEGER`, so a shorter side rests at its end while the other goes on; otherwise `box.top + at*box.height`.
- `html-rules`: `Follow`, and the page-to-frame `ToFrame` union (`Draw | Theme | Have | Follow`); `readFollow` beside `readDraw`/`readHave`; the frame's scroll message gains `lead: number | null` under the same absent/invalid rules, checked by one shared `inShare` reader; `shareOf(top, max)` is null without a range, else `top/max` clamped to 0..1; `createHold()` keeps the position the page last set: a report within 1 px of it does not lead, any other place forgets it and leads, and with nothing held it leads.
- Callers, smallest change, no behaviour change: both frames send `lead: null` with their scroll reports, and the PDF frame ignores `follow` until the linking tasks. Nothing imports the new shapes yet, so no behaviour of the page changes.
- Files touched: `page/src/pdf-rules.ts`, `page/src/html-rules.ts`, `page/pdf/main.ts`, `page/html/main.ts`, `test/pdf.test.ts`, `test/html-rules.test.ts`, this plan file.
- Changed lines: 141 outside the tests, within the brief's 150; the two test files add 147 more (295 in all). The brief's cap reads as the whole item, which the specified shapes and their security tests cannot fit; the rules and callers are the part kept under it.
- Verified per this run's brief: `npm run build:page`, `npm test` (196 pass, 5 new, 0 fail), `npm run types` clean, `npm run lint` (its 2 warnings and 1 info are pre-existing in `page/src/style.css`), `node scripts/scan.ts` clean. The plan's full `## Verification` belongs to the whole plan and later items.
- Matrix audit, rows in this item's scope: the message shapes and arithmetic S1, S2 and S4 rest on -- follow/lead range checks, page/place arithmetic, share arithmetic, and the echo hold -- are covered by the new tests, which ran and passed. The end-to-end behaviour of S1-S4 needs the frames wired, which this brief excluded and the later tasks of this plan do.

**PDF sides linked -- `page/pdf/main.ts`, `page/src/pdf.ts`, `page/src/rendered-view.ts` (done, tests pass).**

- The PDF frame turns scroll anchoring off (`overflowAnchor = "none"`), keeps a `createHold()` of the place the page last set, and reports a scroll once per frame with `requestAnimationFrame` instead of a 100 ms timer. A report whose place is not the held one carries a `lead` (`spotOf`); the held place carries none, so an echo never moves the other side (S4).
- A `follow` message stores a `Spot` target; `apply()` scrolls to `topOf(target)` once the document is open and the frame has a size, then holds. The target survives a drawn page changing shape (the draw loop re-applies it), a resize, and the document opening; a follow that arrives while hidden lands on the resize that shows it. A reader move (`hold.leads`) clears it.
- `pdf.ts` marks its sheet `data-linked`, re-dispatches a frame `lead` as a `CustomEvent` when a report carries one, and forwards a `follow` event to the frame. `rendered-view.ts` captures `lead` on the area, dispatches `follow` to every other side's sheet (never the leader's), and `scrollTo()` skips `data-linked` sheets while `restore()` still moves them; a hidden side leads nothing.
- Files touched: `page/pdf/main.ts`, `page/src/pdf.ts`, `page/src/rendered-view.ts`, this plan file.
- Verified: `npm run build:page && cargo build --release --locked`; `node --test test/browser/extras.browser.ts` (2 pass / 0 fail); `npm test` (196 / 0); `npm run test:browser` (all pass); `npm run types` clean; `npm run lint` exit 0 (its warnings and info are pre-existing, in files this item did not touch); `node scripts/scan.ts` clean.
- Matrix audit: S1 (one side scrolled, other goes to the same page and place) and S4 (echo) are covered by the new browser test, which ran and passed. S3 (one side missing) is handled -- a side with no pages or no size leads nothing and has nothing to link -- but is not separately exercised by a test.
- The browser test task's smoothness measurement and screenshots remain; the HTML sides-linked task is the next one.

**HTML sides linked -- `page/html/main.ts`, `page/src/html-frame.ts`, `page/src/renderers/html.ts` (done, commit `17ff366`, tests pass).**

- The HTML frame keeps a `createHold()` of the place the page last set and a `target` share from the other side. A `follow` (checked by `readFollow`, parent only, after the draw, and only for a `"page"` mode frame) stores the share; `apply()` scrolls to `share * max` with `behavior: "instant"` -- the file's CSS may set `scroll-behavior: smooth` -- then holds. `max` is `scrollHeight - innerHeight`; with no range or no size the target waits.
- Every programmatic scroll is held the same way: `restore()` scrolls instantly and holds, a follow that arrived before the draw is taken there, and after the pictures decode the target is applied again when the reader has not moved (else the held place is). `layout()` is the `scrollHeight innerWidth innerHeight` string; a move across a change of it is no lead.
- On resize (also when a hidden frame gets a size again) the landing place is held at once, so a target that arrived while the frame had no size is not dropped as a move, and is then applied. The scroll report is one per animation frame (saved `requestAnimationFrame`) instead of the 100 ms timer: `lead` is `shareOf` only when the frame has a size and the place is not the held one; a leading report clears the target and holds, and the scroll listener drops the target as soon as `hold.leads` says the reader moved.
- The page side marks its sheet `data-linked`, re-dispatches a frame `lead` as a `CustomEvent` carrying the share, and forwards a `follow` event to the drawn frame; a follow whose detail is not a number (a PDF lead is a `{page, at}`) is ignored. `rendered-view.ts` is unchanged: it already captures `lead` and dispatches `follow`.
- Files touched: `page/html/main.ts`, `page/src/html-frame.ts`, `page/src/renderers/html.ts`, this plan file.
- Changed lines: 122 (85+14+4+1+17+1 across the three files), within the brief's about 100.
- Matrix audit: S2 (one side scrolled, other goes to the same share) and S4 (echo never moves the other side) are covered by the real-browser test below, which ran and passed; S2's "not scrollable: stays" is the `max <= 0` path, covered by the code and not separately exercised.

**Browser test task -- `test/browser/extras.browser.ts` (HTML sides-linked part done, commit `9d36f53`; the PDF smoothness measurement and screenshots remain).**

- One real-browser test on a made-up sample of two changed HTML files (a plain one and one whose CSS sets `html{scroll-behavior:smooth}`), each old side about 2 screens and each new one 4 times as long, with a `<script>` and an outside picture that must never run or load: scrolling the old side to 50% brings the new side to 50% of its range, the old side does not move again afterwards, scrolling the new side to its end brings the old side to its end, and the smooth file behaves the same. The frames are waited on to settle (both have a size and a resting height) before any scroll. `check()` asserts the file's script ran nothing and the outside picture loaded nothing.
- Files touched: `test/browser/extras.browser.ts`, this plan file.
- Changed lines: 173.
- Verified: `npm run build:page && cargo build --release --locked`; `npm run test:browser` (5 pass / 0 fail); `npm test` (196 / 0); `npm run types` clean; `npm run lint` exit 0 (its 2 warnings and 1 info are pre-existing, in files this run did not touch); `node scripts/scan.ts` clean.
- No bug in the linking code was found by the test; one was found by reading the PDF frame against it and fixed before commit: `rest()` now holds the landing place before applying a target, so a follow that arrived while the frame had no size is not dropped as a move when the frame is shown again (the PDF frame's `rest()` settles first; the HTML one did not).

## Auto Run Result

Status: in-progress

- Summary: the HTML sides are linked (S2, S4) and checked in a real browser, on `rendered-extras`, on the route and review this run's brief set (oneshot, no review); the plan stays `in-progress` for the remaining task: the PDF smoothness measurement and screenshots of the browser task. The PDF sides, the rules and items 1-4 are earlier commits (`88e355b`, `ae99566`, `2e62bc3`, `b4862b0`, `cc68840`).
- Files changed: `page/html/main.ts`, `page/src/html-frame.ts`, `page/src/renderers/html.ts`, `test/browser/extras.browser.ts`, this plan file (task ticked, notes, result).
- Review: none, no lenses launched, as the run's brief set.
- Verification performed: `npm run build:page && cargo build --release --locked`, `npm test` 196 pass / 0 fail, `npm run test:browser` 5 pass / 0 fail, `npm run types` clean, `npm run lint` (its 2 warnings and 1 info are pre-existing in `page/src/style.css`), `node scripts/scan.ts` clean.
- Residual risks: the browser test exercises the two-sided case in two columns only -- a one-column view, a side that is added or deleted (S3) and frames with no range are not separately exercised; the PDF smoothness measurement and screenshots of the browser task remain.

- Scroll smoothness, measured in headless Chromium with a made-up PDF of 300 (old) and 304 (new) pages, side by side: in small steps the follower reached the place in 0.3 ms median, 16.6 ms at the 95th percentile, never more than one 60 px step behind; ten big jumps took 28 ms median, 33 ms worst; no long task and no frame gap over 50 ms. Not covered: a real wheel or trackpad, GPU painting, long sessions.

## Plan Change Log

## Review Triage Log

### Pass 1: Gemini Helium, lenses blind-hunter, edge-case-hunter, verification-gap

Verdicts: 0 high, 6 medium, 8 low, 6 false (reports of one thing from several lenses count once). Intent-alignment was not asked for. All patches were applied in this session.

| Finding | Verdict, route | Evidence or action |
|---|---|---|
| A second `<script>` closes a raw-content element early (all three) | medium, patch | `closeOf` made the `/` optional. It is required now; tokenizer test. |
| A literal-only token inside an open element is drawn outside it (blind, edge) | medium, patch | The early `rawHtml` return took the base parent. It takes the deepest open element; browser test. |
| A fresh follow is dropped when nothing is held (blind, edge ×3) | medium, patch | `apply` read an unheld place as the reader's move. Both frames hold before applying. No test drives the race. |
| `title` on an HTML `<a>` is dropped (all three) | low, patch | Added to the allow list; tests. |
| Scroll across during picture decode is overwritten (edge) | low, patch | `restore` checks `scrollX` again. |
| A picture's `<source>` misses `title` and `align` (blind) | low, patch | Copied from the `img`. |
| Hidden HTML frame runs `apply` (edge) | low, patch | Size check added. |
| Comment says an early follow waits for the draw (edge) | low, patch | Comment corrected. The page sends a follow only to a drawn frame. |
| Raw HTML `<a>`, outer close, and flat `MAX_ELEMENTS` untested (verification-gap) | medium ×3, patch | Browser cases added. |
| Other missing cases: single quotes, `details open`, table sizes, unified HTML switch (blind) | low, reject | Single quotes and `open` are tokenizer-tested; the rest is direct code. |
| Scroll while hidden drops the target (blind, edge ×2) | false | A hidden frame's sizes differ from the held ones, so `leads` answers false and keeps the target. |
| A lead from an unknown sheet reaches every box (blind, edge) | false | The listener is on the area, so events come from its boxes' sheets only. |
| PDF `follow` does not check `detail` (blind) | false | Only our PDF sheet sends it, with a validated spot; both sides of a file use one renderer. |
| Unquoted `src=a.png/` keeps the slash; `'` allowed in a name (blind) | false | A browser reads them the same way. |
| A second `img` in one `picture` overwrites metadata (blind) | false | Invalid HTML; each `img` still has its own alt and size. |


### Pass 2: Qwen (local), the same three lenses, on the fixed branch

Verdicts: 0 high, 2 medium, 1 low patched, 4 false or rejected. All patches were applied in this session.

| Finding | Verdict, route | Evidence or action |
|---|---|---|
| A reader's scroll that comes with a layout change (picture decode, a PDF page changing shape) is taken for layout, and the view is pulled back | medium, patch | The hold rule compared layout sizes. It now treats only a clamp at the new end as layout; anchoring is off in both frames; unit test. No browser test drives the timing. |
| A follow sent before the other frame has drawn is lost | medium, patch | The page keeps the last follow until that side leads and sends it once the frame is there. No test drives the timing. |
| Nesting across token lists passes `MAX_DEPTH` | low, patch | Open HTML elements now count in the depth passed down. |
| A misplaced or invalid `<source>` shows nothing | low, reject | It holds no text, and a browser shows nothing for it either. |
| The scroll report waits in a hidden frame | low, reject | A frame with no size has no place of its own to report. |
| PDF `follow` listener does not check `detail` | false | As in pass 1. |
| `restore` moves linked sheets | false | Intended: it puts each side back at its own place. |

## Design Notes

**Allowed:** `p div h1-h6 br hr a img picture source details summary sub sup kbd b strong i em del s code blockquote ul ol li table thead tbody tfoot tr th td`. Attributes: `align` (left/center/right, as a class), `width`/`height` (1-4 digits, optional `%`), `alt`, `title`, `src`, `href`, `open` on details, `media` and `srcset` on source (only `(prefers-color-scheme: dark|light)` and one address). Text between drawn tags is decoded and drawn normally; a block with no allowed tag looks as now. `source` is picked with CSS, since the colour scheme follows the system.

**Scopes:** a tag opened in one token list (the document, a quote, a list item, an inline run) is closed there. A close tag that matches nothing open in that scope shows as text.

**Echo:** no timers. A frame keeps the position the page last set (read back after an instant `scrollTo`); a report at that position carries no `lead`, so the page never passes it on. Scroll anchoring is off in both frames, so a change of the layout moves a view only by clamping it at the new end, which is not a lead either; any other position is the reader's. A followed frame never leads, so two sides cannot chase. A follow that arrives while a side is hidden is applied when it gets a size, and the page sends the last one again to a frame that was still being drawn. The pixel copy on a side switch skips linked sheets.

**Shorter side:** by page, it rests at its end while the other goes on; by share, the ends always meet.

## Verification

**Commands:**
- `npm run check` -- passes
- `npm run build:page && cargo build --release --locked && npm run test:browser` -- passes
