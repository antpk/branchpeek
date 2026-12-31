---
title: 'Rendered view for HTML, PDF and notebooks'
type: feature
ticket: ''
created: '2026-12-31'
status: built
baseline_revision: 'e9c8ee3'
route: full
route_source: auto
risk: high
review: thorough
review_source: pinned
lenses_ran: [blind-hunter, edge-case-hunter, verification-gap, intent-alignment]
review_loop_iteration: 0
context: ['{project-root}/AGENTS.md', '{project-root}/docs/plan.md', '{project-root}/_bmad-output/plan-rendered-documents.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** HTML pages, PDFs and Jupyter notebooks show only as code, or not at all.

**Approach:** The Code / Rendered switch of part 5 covers them too, old left and new right, or one at a time when narrow. Success: each shows old and new, and a test file with a script and an outside link runs and loads nothing.

## Boundaries & Constraints

**Always:** Code is the default. HTML is drawn with its scripts off and nothing from the internet, in a sandboxed frame of opaque origin with its own policy, never in the page's origin. Its styles, pictures and fonts come from the same side and only through the file list. The page says once that scripts are off. Notebooks show the saved results and are never run. The request checks, the key, the loopback rule and read-only stay. New libraries are few, permissive, pinned, without install scripts, with notices.

**Never:** Highlighting of changes. Loosening the request checks or the main page's policy for a file's sake. `srcdoc`. A file's script, event attribute, form, `meta refresh`, `base`, nested frame, plugin, outside `@import` or outside `url()` having any effect. A click in a drawn file taking the frame or the page elsewhere.

## I/O & Edge-Case Matrix

| Scenario | Input | Expected | Error handling |
|---|---|---|---|
| HTML with project style and picture | relative `link`, `img`, CSS `url()` | drawn with the same side's files | unlisted: left out |
| Hostile HTML | scripts, handlers, forms, refresh, base, frames, outside URLs | nothing runs, no request | |
| Link click | outside / project / `#` | address offered for a new tab / file chosen / frame scrolls | unlisted: said so |
| Notebook | markdown, code, text, error, picture, table outputs | cells with numbers and colours | scripts, widgets: a sentence |
| Faulty, huge, old notebook | bad JSON, over the limit, nbformat 3 | a sentence | |
| PDF | several pages | page count, pages drawn as they come into view | broken, locked, too large: a sentence |
| New, deleted, moved file | any | one side or both, correctly headed | |

</frozen-after-approval>

## Code Map

- `page/src/rendered.ts` -- `Kind`, `KINDS`, `textSide`, `sameText`; add kinds html, notebook, pdf.
- `page/src/rendered-view.ts` -- `RENDERERS`, `Drawn` (`node` + `load(chosen, signal)`), scroll keeping via `sheetOf`.
- `page/src/diagram.ts`, `page/diagram/main.ts`, `scripts/diagram.ts` -- the frame pattern: sandbox, hash policy, queue near the viewport, time limit.
- `scripts/build-page.ts`, `src/lib.rs`, `src/server/{pages,mod,http}.rs` -- bundle, embed, route, `Response::frame`.
- `page/src/markdown-rules.ts` -- `classify`, `sideFiles` (path resolution); `page/src/renderers/markdown.ts` -- DOM from tokens, code colours.
- `src/server/{api,image}.rs` -- `bytes` route (by name and first bytes); `src/git/read.rs` `read_content`; `MAX_FILE_BYTES` 2 MiB.
- `test/browser/{devtools,smoke.browser}.ts` -- records every request, popups, errors.

## Tasks & Acceptance

**Execution:**
- [x] `page/html/main.ts`, `scripts/`, `src/{lib.rs,server}` -- the `/html` frame page and its route
- [x] `page/src/{html-rules,html-frame,renderers/html}.ts`, `src/server/{image,api}.rs` -- resources by the list, links, fonts
- [x] `page/src/{notebook,ansi}.ts` -- notebook reading and terminal colours, pure, with tests
- [x] `page/src/renderers/notebook.ts` -- cells and outputs
- [x] PDF reader and a higher limit for PDF bytes (by measurement)
- [x] SVG in a frame: measured, not built (see `deferred-work.md`)
- [x] `test/browser/` -- hostile files of every kind

**Acceptance Criteria:**
- WHEN any test file of the new kinds is rendered, the browser shall request nothing outside the server and run nothing from the file.
- WHEN an HTML page is shown, the page shall say that scripts are off.
- `npm run check` shall pass in about 90 seconds or less.

## Implementation Notes

- Built as bounded tasks by Sonnet subagents, each diff committed after its checks.
- One new library: pdfjs-dist 6.5.438 (Apache 2.0, no install scripts, audit clean; its three published advisories are fixed by 6.2.108), legacy build, run on the frame's own thread, with the JBIG2 and JPX decoders and no character maps or standard fonts. Helvetica, Times, Courier, Symbol and Dingbats were readable without them.
- The main page's content policy is unchanged. New: the policies of `/html` and `/pdf` (the latter with `wasm-unsafe-eval`), and `X-DNS-Prefetch-Control: off` on frames.
- The browser's own PDF viewer was rejected: a sandboxed frame showed nothing and headless Chromium has none.
- Limits: PDF bytes 20 MiB, two such reads at a time (server peak 124 MiB with 24 requests); other files 2 MiB; 200 files, 8 MiB, 20,000 references and 8 MiB of CSS searched per HTML side; 20 HTML outputs per notebook side; 2,000 PDF pages, about 8 canvases.
- Measured: program 5,913,280 to 6,723,888 bytes; idle server about 3.3 MB resident (3.4 before), 9 MB after three files. Click to drawn after a reload, both sides: HTML 85 ms, notebook 79 ms, PDF 150 ms. `npm run check` 53 s (58 s before part 5, about 66 s on the base).
- Not proven or not tried: name lookups by the browser (the headless one does none even for a control page); desktop Chrome, Firefox or Safari for the finished page; T3 Code's browser; CI and macOS.

## Plan Change Log

## Review Triage Log

Pass 1, four lenses on Gemini Helium.

| Finding | Verdict | Route | Evidence and action |
|---|---|---|---|
| A frame removed while its files are read never settles (blind, edge) | medium | patch | The early return skipped `settle()`: guard and queue stayed held. |
| A key from the PDF frame does not move focus, so Escape cannot close the key list (blind) | low | patch | Uses the same `press()` as HTML. |
| `@import` dropped for depth is not reported; `url(" #x")` read as a path (blind, edge) | low | patch | Direct corrections. |
| "Left out" line stays above a failed redraw (edge) | low | patch | Hidden. |
| `/pdf/` missing from a header test; a test comment says more than it asserts; no `.ipynb` name test (blind, gaps) | low | patch | Direct. |
| PDF first view, per-file Code and the kept setting not tested in the browser (gaps) | medium | patch | Test added. |
| No old and new test for notebooks and PDFs; notebook pictures not tested; `supports`/`layer` imports not tested; locked PDF not tested (gaps) | medium | patch | Tests added. |
| `load()` again makes a second frame for a waiting output (blind, edge) | false | reject | `pane.ts` aborts the earlier signal before every new load, which ends the waiting one. |
| Keydown target may not be an element (blind) | false | reject | In a document a key event targets the focused element, the body or the root. |
| `restore` reads window and prototype properties after the file is in (blind, edge) | false | reject | Both are the window's own properties, which named access does not replace. |
| Zero-size PDF page divides by zero (blind, edge) | false | reject | pdf.js gives an empty page box its default size. |
| Aborted PDF load leaves its frame, or waits out the busy delay (blind, edge) | low | reject | The next load replaces the frame; the delay is short. |
| HTML sheet's scroll setter does not move a drawn frame (blind) | low | reject | A new drawing takes the place with it; scroll kept over reload was seen. |
| Notebook output links: no Dismiss, silent for other addresses (blind) | low | reject | Output links are rare. |
| Colon-form true colour, empty colour parameter, cut in a surrogate pair, odd JPEG markers (blind, edge) | low | reject | Cosmetic and rare. |
| `Turn::held` could be given another gate; small PDFs also take a large turn (blind) | low | reject | One caller; speed only. |
| A 404 with a JSON body read as a broken PDF (edge) | low | reject | A gone folder answers 410, a stale list 409. |
| Notebooks with HTML outputs do not say scripts are off (intent) | low | reject | The sentence was asked for HTML pages; a notebook says it for each script output. |
| No narrow-width test of the new kinds (intent) | low | reject | The layout is part 5's, tested there; looked at 650 wide. |

Pass 2, a Sonnet that had not built the code, told to break out. No frame escape, outside request or unlisted read.

| Finding | Verdict | Route | Evidence and action |
|---|---|---|---|
| A 175-byte HTML file froze the page (CSS comment pattern) | high | patch | Pattern cannot cross a comment's end; two quadratic ones fixed too. |
| A GIF passed the decoded-size limit by its frames | high | patch | Every frame's extent is read. |
| A notebook output frame had no edge | medium | patch | Same edge as the others. |
| A notebook output resized its frame for ever | medium | patch | At most 8 changes in 2 s at one width. |

Pass 3, a second such Sonnet, on those fixes.

| Finding | Verdict | Route | Evidence and action |
|---|---|---|---|
| A stylesheet importing itself froze the page 11 s | high | patch | Budgets for references and searched characters. |
| A JPEG with `FF 00` passed the decoded-size limit | high | patch | Refused, as are a second start or frame header. |
| Many table-heavy notebook cells held the page 1.8 s | low | patch | One table budget for a notebook side. |

The fixes of pass 3 were read by the orchestrator and tested, not reviewed again.

## Design Notes

**HTML frame.** `/html` (no key, no content): one gzipped document with one hashed script. Policy: `default-src 'none'; script-src 'sha256-…'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts`; element `sandbox="allow-scripts"`. The script parses the file inside the frame with `DOMParser`, removes `script`, `meta`, `link`, `base`, frames, plugins, `template`, handlers and every anchor's address, then puts the tree in its own document. The policy, and the main page's `frame-src 'self'` (which bounds where the frame can go), hold even if the removal misses something.

**Resources.** The frame reports stylesheet, picture and CSS texts with their references; the page resolves them against the file list of the same side (`classify`), reads styles through `file/`, pictures and fonts through `bytes/`, and sends them back as text and `data:` URLs. Limits per side: 200 files, 8 MiB.

**Links.** A click is sent to the page: a project path chooses the file; an outside address is shown above the frame as a real link for a new tab.

**Notebooks.** Read in the page from the JSON text (2 MiB). Markdown through part 5's code. Pictures through `createImageBitmap` onto a canvas, so the main policy stays. HTML and SVG outputs through the frame.

## Verification

**Commands:**
- `npm run check` -- expected: passes, about 90 s or less.

**Manual checks:**
- Real page at 1400 and 650, light and dark, on a made-up repository.
