---
title: 'The page: file tree and side-by-side diff'
type: feature
ticket: ''
created: '2026-12-30'
status: built
baseline_revision: 'c33f3aeeb1009fc3a9f8e7bc9b52530ff0316a42'
route: full
route_source: auto
risk: high
review: thorough
review_source: pinned
lenses_ran: ['helium:blind-hunter', 'helium:edge-case-hunter', 'helium:verification-gap', 'probe', 'blind-hunter', 'edge-case-hunter', 'verification-gap', 'intent-alignment', 'fix-review']
review_loop_iteration: 0
context: ['docs/plan.md', '_bmad-output/deferred-work.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The server shows only a folder's path. The owner cannot review a branch.

**Approach:** Private JSON routes over `branchpeek::git`, and a bundled page with `@pierre/trees` on the left and `@pierre/diffs` on the right. Success: the owner can review a real branch with it.

## Boundaries & Constraints

**Always:** The repository is never changed. Loopback only; key and request checks as they are; a folder's address never shows another folder. File names and content are hostile until shown as text; content travels only as JSON data. No inline or outside scripts, nothing loaded from the internet. All files in the tree by default, with a "Changes only" switch; unchanged files open in full. New, modified, moved, deleted marked by colour and a letter; untracked and conflicted told apart. The page says in words what is compared, and shows repository, folder and branch (also in the tab title). Light and dark follow the system. Usable at 600 to 700 px and with the keyboard. Licence notices travel with the program.

**Never:** PR comparison or a dead button for it, comments, AI, committing, inbox, file watching.

## I/O & Edge-Case Matrix

| Scenario | State | Behaviour |
|---|---|---|
| Start | on a branch other than the default target | Branch → target; otherwise Uncommitted |
| Nothing changed / no commits / detached / unrelated histories / not a repository / server stopped | | a plain sentence; the tree still shows files where it can |
| Unviewable | binary, too large, symlink, submodule, not UTF-8, identical sides | a plain sentence |
| Stale | working tree or base moved after the list was read | server says stale; page reloads the list, then the file |
| Folder | deleted, or replaced by another or a symlink since opened | refused, plain sentence |
| Slow git | longer than the deadline | killed; plain sentence |
| 50,000 files | | tree usable; measured |

</frozen-after-approval>

## Code Map

- `src/git/mod.rs` -- `Repository::open/facts/resolve`; `list.rs::files` already returns ALL non-ignored files; `read.rs::read(base, path, old_path)` returns `Versions`; `Base` is opaque, keep it server-side. `MAX_FILE_BYTES` 2 MiB.
- `src/git/run.rs:81-163` -- the single spawn point `Git::output`; no timeout.
- `src/server/pages.rs:28-53` -- `route()`; queries are stripped; `facts()` and `json_string` hand-written. `src/server/mod.rs:247-285` -- `respond()`, run git outside the state lock; `MAX_CONNECTIONS` 32, handler time unbounded.
- `src/server/state.rs:283-350` -- `Folders` canonicalizes once, never rechecks.
- `src/server/http.rs:170-228` -- request checks (do not change), CSP and headers; statuses lack 409/500/503.
- `src/lib.rs` embeds `page/dist/`; `tests/server.rs` has `Sandbox`; `tests/git/fixture.rs` makes repos; `test/page.test.ts` stubs `document`.

## Tasks & Acceptance

**Execution:**
- [x] S1 `src/git/{run,mod}.rs` -- a deadline on a `Repository`: every git process group is killed when it passes; distinct timeout error.
- [x] P1 `package.json`, `scripts/build-page.ts`, `src/lib.rs`, `src/server/{http,pages,mod}.rs`, `src/main.rs`, `AGENTS.md` -- esbuild bundle of page with the components, stubbed to chosen grammars and two themes; CSS route; CSP `style-src-attr 'unsafe-inline'`; generated third-party notices embedded, `branchpeek licenses`.
- [x] S2 `src/server/{api,mod,pages,state,http}.rs` -- facts, list and file routes; folder and repository identity check; 30 s deadline per request; at most 2 git requests at once.
- [x] P2 `page/src/model.ts` + tests -- parse the data, tree paths (collisions), default comparison, sentences, change order.
- [x] P3 `page/src/*` -- tree side: header, comparison picker, tree, marks, switch, filter, resize/hide.
- [x] P4 `page/src/*` -- diff side: split/unified, full file, sentences, next/previous change and file, keys.
- [x] P5 `page/src/*` -- fresh data (button, focus, stale), states and errors.
- [x] Made-up repository, screenshots, measurements.

**Acceptance Criteria:**
- WHEN a folder is opened, the system shall list every non-ignored file and show the chosen file's two versions.
- WHEN a request names a target that facts does not list, or a snapshot or index that does not exist, the system shall refuse it.
- WHEN names or contents hold markup, the system shall show them as text.
- WHEN data is reloaded, the system shall keep the chosen file and scroll position.
- `npm run check` passes and stays well under two minutes.

## Implementation Notes

The hub's brief stands for plan approval: it asks for a working version and screenshots before the user sees the plan. Sonnet subagents built one task at a time.

- One dependency of the diff component (`@pierre/patches`, WebAssembly) is replaced by `diff`, which has the same API.
- The component's blocked `<style>` elements carried the theme colours, so `style.css` supplies them as variables.
- Added beyond the plan: a "Whole file" button (`e`), since the component's expand controls cannot be reached by keyboard.
- Measured with 50,000 files: list 1.0 to 1.3 MB and about 0.2 s; tree shown in 0.9 s; scrolling at 60 frames a second.
- 2026-12-30, the entrance (replaces the rules of the part 3 plan): `/open` answers at once with a small page whose script (`open.js`) asks `enter`; only those requests are tabs. A tab counts clicks from 10 s before it arrived. Unused clicks of one folder: go at once (oldest tab first). Of two or more: list. Only used ones: follow the newest after 1 s. None: list after 2 s. A tab showing the list asks `listen/<mark>` once and is moved by a click made within a minute. One clicked folder never ends in the list, so abandoned connections only cost 1 s. A ninth waiting tab pushes out the oldest, which is answered without taking a click.

## Plan Change Log

## Review Triage Log

81 findings: false: 9, medium: 21, low: 49, maybe-false: 2; routes reject: 29, patch: 35, defer: 17.

Round 1 (H) is Helium, medium effort; round 2 is Sonnet: probe (P), blind (B), edge (E), verification gap (V), intent (I); F reviews the fixes.

| Finding | Verdict | Route | Evidence |
|---|---|---|---|
| H1 open.ts go/url unchecked | false | reject | The server builds only /key/f/id/ paths. |
| H2 listen since/timeout unchecked | false | reject | The server always sends since and ends the wait at 60 s. |
| H3 header named new branch over old content | medium | patch | Fixed in main.ts. |
| H4 pane stuck on 'reading again' | medium | patch | Fixed in pane.ts. |
| H5 focus reload reset the stale retry cap | low | patch | Only manual reload resets. |
| H6 file header ahead of body after a failed read | low | reject | The page says it may be out of date. |
| H7 gone file path kept and reselected | low | reject | A file that returns is rightly reselected. |
| H8 'Changes only' hides the chosen unchanged file | low | reject | The file stays open, as expected. |
| H9 redundant tree resets on reload | low | reject | Measured fast with 50,000 files. |
| H10 filter Enter picked first in list order | low | patch | Uses tree order; trimming spaces left. |
| H11 focus() on a hidden tree | low | patch | Does nothing when hidden. |
| H12 fallback notice never clears | false | reject | It explains the comparison until one is chosen. |
| H13 change position recorded late | low | reject | A two-frame window. |
| H14 extra blank line in full view | maybe-false | reject | Cosmetic if real; needs a render of a file ending in a blank line. |
| H15 fallback view could throw | maybe-false | reject | No input shown that makes it throw. |
| H16 arrows ignored inside the code view | false | reject | The focused column scrolls natively. |
| H17 folders reopen after dropping under 200 changes | low | reject | Rare; needs more state. |
| H18 symlink to submodule wording | low | reject | Rare; needs more branches. |
| H19 parser strictness | false | reject | The server never sends these. |
| H20 open.ts never run by a test | medium | patch | test/entrance.test.ts. |
| H21 page wiring untested | medium | defer | No DOM test tool in the project. |
| H22 replace during a queued reload untested | low | reject | One line, covered by reading. |
| H23 busy retry abort untested | low | patch | Test added. |
| H24 describeFile cases untested | low | reject | No behaviour at risk beyond wording. |
| H25 parser rejections untested | low | reject | Server output is pinned instead. |
| H26 pickChange boundary untested | low | reject | Cosmetic. |
| H27 --old-name marker untested | low | patch | Test added. |
| P1 six list tabs stall all others | medium | patch | A hidden tab drops its listen. |
| P2 swapped .git shows another repository | medium | patch | .git identity remembered. |
| P3 submodule or sparse entry read at a later moment without stale | low | defer | Stamps do not cover them. |
| P4 reload picks another file with the same shown name | low | patch | Backslashes doubled in shown names. |
| P5 focus lost changing file from the code view | medium | patch | Focus kept. |
| P6 keys act behind the Keys popover | low | patch | Ignored while open. |
| P7 2,000,000-line file freezes 5 s | low | defer | Needs a line cap. |
| P8 ref over about 4,000 bytes cannot be compared | low | reject | Pathological name. |
| P9 sparse checkout lists twice | low | defer | Speed only. |
| P10 bidi and control characters shown raw in names | medium | patch | Shown as escapes. |
| P11 automatic reload dropped during a load | medium | patch | One follow-up is queued. |
| B1 deleted and new file of one path share state | low | patch | Identity includes deleted. |
| B2 out-of-date banner stays | low | patch | Cleared on a good read. |
| B3 list tabs stall others | medium | patch | Same as P1. |
| B4 abandoned requests hold git turns | low | defer | 45 fast key presses showed no busy; slow repositories only. |
| B5 four kept lists cause false stale | medium | patch | 2 per comparison, 8 in all. |
| B6 auto reload dropped | medium | patch | Same as P11. |
| B7 j/k ignore the filter | low | patch | Steps through matches. |
| B8 tabs overwrite each other's settings | low | reject | Cosmetic; needs merging. |
| B9 Apache text could become one character | low | patch | Build fails instead. |
| B10 notices list other platforms' crates | low | reject | Only libc is listed. |
| B11 page wiring untested | medium | defer | Same as H21. |
| B12 git can outlive a stopped server | low | defer | Its own process group. |
| B13 single-letter keys cannot be turned off | low | defer | Accessibility setting not asked for. |
| E1 'removed' said after switching comparison | low | patch | The choice is forgotten. |
| E2 folders reopen | low | reject | Same as H17. |
| E3 old comparison's diff stays under the new one | low | patch | Not kept. |
| E4 abandoned requests | low | defer | Same as B4. |
| E5 view or width change loses the place | low | patch | Scroll anchor. |
| E6 symlink to submodule wording | low | reject | Same as H18. |
| E7 sideways scroll not restored | low | reject | Cosmetic. |
| V1 built page script never run | medium | defer | Needs a DOM or browser test. |
| V2 reload keeping file and scroll untested in the page | medium | defer | Same tool needed; checked by hand. |
| V3 stale retry wiring untested | medium | defer | Same. |
| V4 markup not checked on the page side | medium | defer | Same; probed by hand in Chromium. |
| V5 entrance script never run | medium | patch | Test added. |
| V6 bundled differ not the one tested | medium | defer | Needs a bundle test. |
| V7 too_large and submodule JSON unpinned | low | patch | Tests. |
| V8 operation and head spellings unpinned | low | patch | Tests. |
| V9 busy, timeout, failed unpinned | low | patch | Tests. |
| V10 waiting limit untested | low | patch | Test. |
| V11 key guard untested | low | patch | test/keys.test.ts. |
| V12 no 50,000-file check | low | patch | Test added. |
| I1 folder path tooltip showed the root | low | patch | Shows the opened folder. |
| I2 untracked move marked U, not R | low | reject | Untracked is told apart; the row shows the old name. |
| I3 conflicts show '!' not a state letter | false | reject | They are told apart. |
| I4 'Changes only' is remembered | false | reject | All files is the first view. |
| I5 names reach server HTML | false | reject | Escaped as text. |
| I6 one policy addition | false | reject | Accepted by the plan. |
| I7 no test runs the page wiring | medium | defer | Same as H21. |
| F1 shown names could collide | low | patch | Backslashes doubled. |
| F2 a hidden list tab can miss a click for good | low | defer | Only if the click opens no tab of its own. |
| F3 submodule deinit or worktree repair needs branchpeek run again | low | defer | It does replace .git. |
| T1 entrance tests failed on a busy machine | medium | patch | They assumed connection order; 12 passes under load after. |

## Design Notes

**Routes**, under the existing `/<key>/f/<id>/`; no query strings, so request parsing is unchanged:

- `facts` -> `{"folder","root","name","head":{"kind":"branch"|"detached"|"unborn","name"},"operation":null|"merge"|"rebase"|"cherry-pick"|"revert","defaultTarget":null|HEX,"targets":[{"name","ref":HEX,"remote":bool}]}`. HEX is the full ref's bytes. `defaultTarget` equals one `ref`.
- `list` (Uncommitted) and `list/HEX` (Branch) -> `{"snapshot":N,"base":null|"<commit>","files":[F,...]}`. F is `"path"` for an unchanged plain file, else `["path","CODE"]` or `["path","CODE","oldPath"]`. CODE is one of `.NMRD` (R = moved), then any of `u` untracked, `c` conflicted, `l` symlink, `s` submodule. A path that is not UTF-8 is shown with `\xNN` escapes.
- `file/N/I` -> `{"old":V,"new":V}`; V is `{"type":"missing"|"text"|"not_utf8"|"binary"|"too_large"|"symlink"|"submodule", "text"?, "size"?, "limit"?, "target"?, "commit"?}`.
- Errors: `{"error":CODE,"message":"plain sentence"}`. CODE: `stale` 409 (includes an unknown snapshot), `repository` 422 (not a repository, no commits, unrelated histories, unknown target), `folder` 410, `busy` 503, `timeout` 504, `failed` 500.

**Snapshot:** the server keeps the last 4 lists (folder, `Base`, entries, and a size/mtime/ctime/inode stamp of each working file). `file` resolves the base again and checks the stamp before and after reading; a difference is `stale`. So the page can only read listed files, never names a path, and cannot mix two moments unnoticed.

**Bundler:** esbuild, exact pin: one binary, no install script, no plugins needed beyond aliasing. One `main.js`, no splitting. Grammars: the common set without ruby and php (by far the largest). Themes: Pierre light and dark.

**CSP:** only `style-src-attr 'unsafe-inline'` is added: the diff component writes token colours and grid spans as `style` attributes. Its injected `<style>` elements stay blocked; theme defaults apply.

**Component limits:** the tree has no conflicted status or old path (row decoration), and cannot hold a file and a folder of one name (the page renames the deleted one). The diff has no next-change call (computed from hunks) and shows nothing for an unbundled language (force `text`).

## Verification

**Commands:**
- `npm run check` -- expected: passes, under two minutes.

**Manual checks:**
- Real page at 1400 (light, dark) and 650 wide, and Changes only, on a made-up repository; no CSP violations except the known injected styles; 50,000 files.
