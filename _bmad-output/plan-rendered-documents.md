---
title: 'Rendered view for documents, pictures and tables'
type: feature
ticket: ''
created: '2026-12-31'
status: in-progress
baseline_revision: '823cf28caeeffa4d1cac56af58d5eeb6e47276ba'
route: full
route_source: auto
risk: high
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
context: ['{project-root}/AGENTS.md', '{project-root}/docs/plan.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The page shows documents, pictures and tables only as code, or not at all. The owner wants to read them as they will look.

**Approach:** A Code / Rendered switch above the file, Code by default. Rendered shows old left and new right, or one at a time when narrow, for Markdown (project pictures, Mermaid), SVG and images, and CSV/TSV. Success: the owner reads a changed document, picture and table as they will look, and nothing from a reviewed file runs or loads from elsewhere.

## Boundaries & Constraints

**Always:** Read only. Loopback, key and request checks, "a folder's address never shows another folder", git deadline, 2 MB file limit all stay. A document's pictures come from the same side as the document and from the same list, or the page says the files changed. Nothing is fetched from outside the server. Existing look stays. Libraries MIT or similar, pinned, no install scripts, with notices.

**Never:** HTML, PDF or notebooks (part 6; no dead button). Highlighting of changes in Rendered. A script, style, form or event attribute from a file reaching the page. SVG as a document in the page's origin. A looser policy on the main page for Mermaid's sake.

## I/O & Edge-Case Matrix

| Scenario | Input | Expected | Error handling |
|---|---|---|---|
| Picture in Markdown | relative path to a listed image | drawn from the same side | not listed: placeholder with the path |
| Internet picture | `http:`, `//`, `data:` | placeholder with the address | nothing loaded |
| Hostile path | `..` above the root, `.git`, ignored file, symlink | placeholder | nothing read |
| Hostile markup | raw HTML, `javascript:` link | shown as text / no link | none runs |
| Faulty or huge diagram | bad or oversized source | source and a plain sentence | frame removed after a time limit |
| New, deleted, moved, unchanged | any renderable | one side, or both, correctly headed | |
| Too large, empty, broken | | a plain sentence | |
| Big table | over 1,000 rows | first 1,000 and a sentence | |
| Files changed meanwhile | stale picture | list read again | never a silent mix |

</frozen-after-approval>

## Code Map

- `src/server/pages.rs` -- `Route`, `Data`, `route()`; add `bytes/<list>/<n>/<old|new>` and `/diagram`.
- `src/server/api.rs` -- `respond`, snapshots, stamps (`stale`); the `file` handler is the model for `bytes`.
- `src/server/http.rs` -- `SECURITY_HEADERS`, `Response`; needs per-response policy and encoding.
- `src/server/mod.rs` -- serves the static files.
- `src/git/read.rs` -- `read()`; `Version::Binary` keeps no bytes. Exact-path lookup among tracked and untracked-not-ignored files only.
- `src/git/mod.rs` -- `MAX_FILE_BYTES` (2 MiB).
- `scripts/build-page.ts`, `scripts/notices.ts`, `src/lib.rs` -- bundle, notices, embedding.
- `page/src/pane.ts` -- file header, code view, loading, stale handling. `view.ts` -- `describeFile`. `tree.ts` -- chosen file. `main.ts`, `keys.ts`, `settings.ts`, `index.html`, `style.css`.
- `test/*.test.ts` -- pure modules only; `scripts/gitleaks.ts` -- the pattern for a pinned, checksummed download.

## Tasks & Acceptance

**Execution:**
- [ ] `src/git/read.rs`, `src/server/{api,pages,http}.rs` -- `bytes` route for images, with tests
- [ ] `package.json`, `scripts/build-page.ts`, `page/diagram/`, `src/{lib.rs,server}` -- Mermaid frame page, with tests
- [ ] `page/src/rendered.ts`, `pane.ts`, `settings.ts`, `keys.ts`, `index.html` -- switch, two sides, key, remembered; images
- [ ] `page/src/csv.ts` -- parser and table, with tests
- [ ] `page/src/markdown.ts` -- tokens to DOM, links, pictures, code colours, with tests
- [ ] `page/src/diagram.ts` -- frames for `mermaid` blocks and `.mmd`
- [ ] `test/browser/`, `scripts/browser.ts`, CI -- browser tests

**Acceptance Criteria:**
- WHEN a renderable file is chosen, the page shall offer Code and Rendered, with Code first chosen.
- WHEN the page is reloaded, it shall keep the choice, the file and the scroll place.
- WHEN any test page is rendered, the browser shall request nothing outside the server.
- `npm run check` shall pass in well under two minutes.

## Implementation Notes

## Plan Change Log

## Review Triage Log

## Design Notes

**Pictures travel by list number, never by path.** The page resolves a document's relative reference against the list it already has and asks `bytes/<list>/<n>/<old|new>`. The server's invariant (the page never names a path) holds, a path out of the repository or into `.git` cannot be expressed, and the stamp check answers `stale` when a picture moved on. Ignored files are not in the list, so a document cannot show them (they may hold secrets and are not part of the review). Untracked, unignored files can show on the new side: they are already listed and readable. The old side reads the base only; a symlink is not followed.

The type comes from the extension, from a short image list. The response has `nosniff` and `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`, so opening the address runs nothing.

**Markdown:** `marked` 18.4.4 (MIT, no dependencies), lexer only. The page builds the DOM with `createElement` and `textContent`; there is no HTML string and so nothing to sanitise. Raw HTML shows as text; comments are dropped; `<br>` breaks a line.

**Mermaid:** 11.17.2 (MIT; 12 and 13 add an EPL dependency). One self-contained page at `/diagram`, the script inline and allowed by its hash, gzip in the program (about 1 MB; 3.3 MB plain). Loaded only when a file needs it, in `iframe sandbox="allow-scripts"` (opaque origin) with `default-src 'none'; script-src 'sha256-…'; style-src 'unsafe-inline'; frame-ancestors 'self'; sandbox allow-scripts`. Strict mode, text labels, limits on size and edges, links removed. The main policy gains only `frame-src 'self'`.

**Tables:** own parser, no library; 1,000 rows and 100 columns drawn.

**Browser tests:** our own small client of Chrome's DevTools protocol over Node's `WebSocket`, no new package. `chrome-headless-shell` 159 pinned by checksum, kept in `node_modules/.cache` like gitleaks; `BRANCHPEEK_BROWSER` overrides.

Before this part: program 4,701,160 bytes, idle server 3.4 MB resident, `npm run check` 58 s.

## Verification

**Commands:**
- `npm run check` -- expected: passes, well under two minutes.

**Manual checks:**
- Real page at 1400 and 650, light and dark, on a made-up repository.
