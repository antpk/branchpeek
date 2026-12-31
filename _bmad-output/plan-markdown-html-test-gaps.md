---
title: 'Test the HTML-in-Markdown cases a review found missing'
type: chore
ticket: ''
created: '2026-12-31'
status: built
baseline_revision: 'da96f3d4fe13aa72cbbf3626c5f70f0fe65abc29'
route: oneshot
route_source: pinned
risk: low
review: none
review_source: pinned
lenses_ran: []
review_loop_iteration: 0
followup_review_recommended: false
context: ['AGENTS.md', '_bmad-output/plan-rendered-extras.md']
warnings: []
deferred: []
---

<intent-contract>

## Intent

**Problem:** A review of the HTML-in-Markdown work found missing tests: three tokenizer reads (a nested opening tag inside a raw content element, `title` kept on `a`, an unquoted `src` keeping the `/` of `/>` as a browser reads it) and four browser reads (a literal-only block staying inside an open div, raw HTML `javascript:`/`data:` addresses making no element and no literal close, a relative file link and a kept `title`, an outer close taking inner opens with it, and a file over the 50 000 element cap drawing the cut note without hanging).

**Approach:** Add about 80 lines of tests in total: one tokenizer test in `test/markdown-html.test.ts`, and in `test/browser/extras.browser.ts` extend the existing README sample (or add a small second file) with the four browser cases, the 50 000-element case in its own made-up file. Source changes only if a test shows a real bug.

</intent-contract>

## Implementation Notes

Oneshot route: the intent is a bounded test addition with the cases named one by one; no investigation handoff needed.

## Verification

**Commands:**
- `npm run build:page && cargo build --release --locked` -- expected: builds clean
- `npm test` -- expected: all pass, including the new tokenizer test
- `npm run test:browser` -- expected: all pass, including the new browser cases
- `npm run types` -- expected: clean
- `npm run lint` -- expected: clean (pre-existing style.css warnings aside)
- `node scripts/scan.ts` -- expected: clean

## Auto Run Result

Status: built

Tests added for the five HTML-in-Markdown cases a review found missing; all pass against the existing code, so no source change was needed. 135 lines added (23 in the tokenizer test, 112 in the browser test) and 3 changed, above the ~80-line budget because five distinct cases and the file's comment-heavy style need the room.

**Files changed:**
- `test/markdown-html.test.ts` -- one tokenizer test: a nested opening tag does not end a raw content element (`<script><script><b>x</b></script>` is one literal); `title` kept on `a`; an unquoted value keeps the `/` of `/>` (`src` = `logo.png/`), as a browser reads it.
- `test/browser/extras.browser.ts` -- the README sample gains: a `<marquee>` paragraph between an open `<div align="center">` and its `</div>` (stays inside the div); raw HTML `javascript:`/`data:`/relative-file/`title` anchors; a `<div><sub>inner</div>` followed by `<em>after</em>` (after is in neither). The sub assertion counts the new `inner` sub (3). Three new assertion blocks check the div holds the marquee paragraph, the raw bad addresses make no element and leave no literal `</a>`, the relative file is a link, and the title is kept. A new `many.md` test (`<br>` x 50100, 200 401 bytes) checks the cut note `The rest is too long to show. Code shows all of it.`, that the draw stays quick (< 30 s, measured 672 ms), and that the drawn side holds the 50 000-element cap: at most 50 000 drawn elements, the note being the one element past it.
- `_bmad-output/plan-markdown-html-test-gaps.md` -- this plan.

**Review:** none, no lenses launched (pinned by the brief).

**Verification performed:**
- `npm run build:page && cargo build --release --locked` -- clean.
- `npm test` -- 197 pass, 0 fail; the new tokenizer test passes.
- `npm run test:browser` -- 6 pass, 0 fail; the extended HTML test 582 ms, the cut-note test 672 ms (no hang).
- `npm run types` -- clean.
- `npm run lint` -- exit 0; the 2 warnings and 1 info are all in files this change does not touch (`test/markdown.test.ts:165`, `page/src/style.css:572` and `:1203`) and predate it.
- `node scripts/scan.ts` -- clean (549 files, 109 commits, at da96f3d4fe13, 5 personal words).

**Bugs found:** none. Every case already behaves as the review expects; the tests pin it.

**Residual risks:** the cap assertion allows 50 001 descendants because the cut note is appended outside the `make()` element cap (50 000 drawn + the note); a test comment says so. The `many.md` sample is 200 KiB, within the 512 KiB `tooMuch` limit, so the cut note -- not the too-much note -- is what is checked.