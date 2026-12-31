---
title: 'Part 6b: safe HTML in Markdown, and framed sides scroll together'
type: feature
ticket: ''
created: '2026-12-31'
status: in-progress
baseline_revision: 'a2ea1932fc8f59324b6431f6ff536eabfef1b129'
route: full
route_source: auto
risk: medium
review: ''
review_source: ''
lenses_ran: []
review_loop_iteration: 0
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
- [ ] `page/src/markdown-html.ts`, `test/markdown-html.test.ts` -- pure linear tag tokenizer with the allow list and attribute checks (H4-H8)
- [ ] `page/src/renderers/markdown.ts`, `style.css` -- build elements with an open-element stack per token list; links and pictures through existing rules (H1-H3, H7)
- [ ] same -- `picture`/`source` for the colour scheme
- [ ] `pdf-rules.ts`, `html-rules.ts`, tests -- `follow` and `lead` message shapes with range checks, page/place arithmetic
- [ ] `page/pdf/main.ts`, `pdf.ts`, `rendered-view.ts` -- PDF sides linked (S1, S3, S4)
- [ ] `page/html/main.ts`, `html-frame.ts`, `renderers/html.ts` -- HTML sides linked (S2, S4)
- [ ] `test/browser/extras.browser.ts` -- real-browser checks; measure smoothness on a large made-up PDF; screenshots

**Acceptance Criteria:**
- WHEN a Markdown file holds any HTML, the system shall load nothing from outside and run no script.
- WHEN one linked side is scrolled, the system shall move the other once and not move the first again.

## Implementation Notes

## Plan Change Log

## Review Triage Log

## Design Notes

**Allowed:** `p div h1-h6 br hr a img picture source details summary sub sup kbd b strong i em del s code blockquote ul ol li table thead tbody tfoot tr th td`. Attributes: `align` (left/center/right, as a class), `width`/`height` (1-4 digits, optional `%`), `alt`, `title`, `src`, `href`, `open` on details, `media` and `srcset` on source (only `(prefers-color-scheme: dark|light)` and one address). Text between drawn tags is decoded and drawn normally; a block with no allowed tag looks as now. `source` is picked with CSS, since the colour scheme follows the system.

**Scopes:** a tag opened in one token list (the document, a quote, a list item, an inline run) is closed there. A close tag that matches nothing open in that scope shows as text.

**Echo:** no timers. A frame keeps the position the page last set (read back after an instant `scrollTo`); a report at that position carries no `lead`, so the page never passes it on. Any other position is the reader's. A chase would need two follows in a row, and a followed frame never leads. A follow that arrives while a side is hidden is applied when it gets a size; the pixel copy on a side switch skips linked sheets. The PDF frame turns scroll anchoring off and applies the follow again when a page changes shape.

**Shorter side:** by page, it rests at its end while the other goes on; by share, the ends always meet.

## Verification

**Commands:**
- `npm run check` -- passes
- `npm run build:page && cargo build --release --locked && npm run test:browser` -- passes
