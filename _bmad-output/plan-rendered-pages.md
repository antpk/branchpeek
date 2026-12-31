---
title: 'Rendered view for HTML, PDF and notebooks'
type: feature
ticket: ''
created: '2026-12-31'
status: in-progress
baseline_revision: 'e9c8ee3'
route: full
route_source: auto
risk: high
review: thorough
review_source: pinned
lenses_ran: []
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
- [ ] `page/html/main.ts`, `scripts/`, `src/{lib.rs,server}` -- the `/html` frame page and its route
- [ ] `page/src/{html-rules,html-frame,renderers/html}.ts`, `src/server/{image,api}.rs` -- resources by the list, links, fonts
- [ ] `page/src/{notebook,ansi}.ts` -- notebook reading and terminal colours, pure, with tests
- [ ] `page/src/renderers/notebook.ts` -- cells and outputs
- [ ] PDF reader and a higher limit for PDF bytes (by measurement)
- [ ] SVG in a frame, only if it measurably helps
- [ ] `test/browser/` -- hostile files of every kind

**Acceptance Criteria:**
- WHEN any test file of the new kinds is rendered, the browser shall request nothing outside the server and run nothing from the file.
- WHEN an HTML page is shown, the page shall say that scripts are off.
- `npm run check` shall pass in about 90 seconds or less.

## Implementation Notes

## Plan Change Log

## Review Triage Log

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
