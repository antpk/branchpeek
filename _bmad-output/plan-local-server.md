---
title: 'Part 3: the branchpeek command and local page server'
type: feature
ticket: ''
created: '2026-12-30'
status: built
baseline_revision: 'af65e4c1aa631e5a945b14ff53e28eece278a006'
route: full
route_source: pinned
risk: high
review: thorough
review_source: pinned
lenses_ran: ['blind-hunter', 'edge-case-hunter', 'verification-gap', 'intent-alignment']
review_loop_iteration: 0
context: ['AGENTS.md', 'docs/plan.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The program only prints its version. Nothing serves the page, and T3 Code opens its fixed address the moment a command starts, so a page can show an error or an earlier branch.

**Approach:** One program that is both the command and a small background server on 127.0.0.1, controlled over a private Unix socket, with an entrance address that moves a new tab to one folder's own address only when the click is unambiguous. Success: tests show a reused server, two folders kept apart, outside requests refused, and every order of click and page.

## Boundaries & Constraints

**Always:** Listen on 127.0.0.1 only. Serve only folders opened with the command. Change nothing in an opened folder; state lives in a per-user folder. A folder's address never shows another folder. The entrance never guesses: in doubt it lists. Linux and macOS.

**Never:** Reading git (part 2). Tree or diff (part 4). The T3 Code action, starting at login, installing anything (part 5). No web request can open a folder. No async runtime.

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|---------------|----------------------------|----------------|
| E1 | Page before click | one tab waiting, no unclaimed click, then click X | tab goes to X at once | — |
| E2 | Click before page | click X, then tab | tab goes to X after 1.5 s | — |
| E3 | No click | tab, nothing for the wait time | list of open folders | — |
| E4 | Earlier folder open | X already claimed by a tab; new tab, then click Y | new tab goes to Y, never X | — |
| E5 | Two clicks close, two folders | two tabs waiting together, or both clicks before them | each tab lists, X and Y on top (a lone tab that already went at once, E1, is not in doubt) | — |
| E6 | Two tabs, one click | click X, tabs A and B | both list | — |
| E7 | Tab closed while waiting | closed tab, live tab, click X | live tab goes to X | closed tab dropped |
| E8 | Many tabs waiting | 8 already waiting, one more | it gets the list at once; other pages still answer | — |
| E9 | Two buttons within a fraction of a second | tab A waiting, click B before click A and tab B | tab A goes to B (known limit) | the page names its folder |
| S1 | Second launch | server running | reused; same port | — |
| S2 | Two launches at once | no server | one server, both succeed | loser exits quietly |
| S3 | Other version or build running | folders open | old one stopped, new one started, folders reopened | message on stderr |
| S4 | Port taken by another program | — | non-zero exit | message names the port and how to change it |
| S5 | Server killed hard | stale socket and lock left | next start works | — |
| R1 | Foreign or repeated `Host`, cross-site fetch or frame, foreign `Origin`, not GET, a body, bad line endings, too long, too slow | — | 400, 403, 405 or closed | no content |
| R3 | Link from another page or app | top-level page visit with the right key | served | without the key: refused |
| R4 | Two paths with one id | second one opened | refused with a clear message | first is never replaced |
| R2 | Wrong or missing key, unknown folder id | — | 404; unknown id with right key says how to open it | — |

</frozen-after-approval>

## Code Map

- `src/main.rs` -- prints the version; becomes argument parsing only.
- `src/lib.rs` -- embeds `INDEX_HTML`, `MAIN_JS`; add only `pub mod server;` (part 2 edits this file too).
- `Cargo.toml` -- no dependencies; add one line.
- `page/src/main.ts` -- placeholder; show the folder path with `textContent`.
- `tests/embedded_page.rs` -- `prints_its_version` runs the program with no arguments; change to `--version`.

## Tasks & Acceptance

**Execution** (one at a time, in order):
- [x] `src/server/entrance.rs` -- pure decision over (waiting tabs, clicks, now); unit tests E1–E6 with made-up times
- [x] `src/server/http.rs` -- request parsing (GET only, 8 KiB, read timeout), checks R1, fixed security headers; unit tests
- [x] `src/server/state.rs` -- private state folder, key, lock, program identity, folder ids
- [x] `src/server/mod.rs` -- server: TCP and control socket loops, routes, shared state, E7
- [x] `src/server/client.rs` -- connect, start in background (`Cargo.toml`: `libc` for `setsid`), replace another build
- [x] `src/main.rs`, `src/lib.rs`, `tests/embedded_page.rs` -- commands
- [x] `page/src/main.ts` -- show the folder
- [x] `tests/server.rs` -- S1–S4, R1, R2, two folders, E1–E4 end to end; temp state folder, port 0, no process left
- [x] `README.md`, `AGENTS.md`, `docs/plan.md` -- only the lines this part makes wrong or proves; the entrance address is private, never committed, renewed by deleting `key` and restarting; the development settings; the notes for parts 4 and 5

**Acceptance Criteria:**
- WHEN two folders are open, each address shall serve only its own path.
- WHEN the server has been stopped and a folder is opened again, its address shall be the same as before.
- `npm run check` shall pass, and the tests shall finish well under a minute without fixed sleeps.

### Round 2: fresh Claude Sonnet, four lenses, on 3a14be2

Reviewers that built none of the code. Verdicts: 0 high, 8 medium, 15 low, 1 maybe-false, 6 false or by design. No intent gap, no plan loopback. All code changes are small, so no third round.

| # | Lens | Finding | Verdict | Route and evidence |
|---|------|---------|---------|--------------------|
| 1 | blind | folder addresses carry the key too, but only the entrance was called private | medium | patched: README and AGENTS.md say every printed address is private |
| 2 | blind | background server keeps the starter's descriptors above 2 | medium | patched: close-on-exec from 3 up; the new test failed before |
| 3 | blind; edge case | a reply slower than 5 s resends a click | low | patched: a timeout returns the error. Round 1 judged the lost-reply form only |
| 4 | verification gap | a ninth tab retiring a click is untested | medium | patched: unit test, seen failing without the retire |
| 5 | verification gap; blind | 32-connection cap untested | medium | patched: end-to-end test |
| 6 | verification gap; blind | control refusals untested | medium | patched: end-to-end test |
| 7 | verification gap | policy headers compared only with themselves; script type unchecked | medium | patched: literal assertions |
| 8 | verification gap | `status` and `stop` from another build untested | medium | patched: end-to-end test |
| 9 | verification gap | a folder deleted before a replacement is untested | low | patched: end-to-end test |
| 10 | verification gap | other-port warning on open untested; taken port not timed | low | patched: assertions |
| 11 | intent alignment (R3) | a link into the entrance is untested | low | patched: end-to-end test |
| 12 | blind | argument parsing untested | low | patched: unit test |
| 13 | blind | `--click` default folder undocumented | low | patched: README |
| 14 | blind | the control messages another build needs are not said to be stable | low | patched: protocol comment |
| 15 | blind; intent alignment | macOS claimed but never run | medium | patched: README says only Linux is tested. Reported |
| 16 | blind | open folders are never rechecked; a path later swapped for a symlink | maybe-false | deferred to part 4, which reads content |
| 17 | blind; edge case | two new builds at once, or `stop` then a start, may not keep a non-default port | low | rejected: needs `--port` without the variable; saving the port adds state |
| 18 | blind; edge case | a folder opened between `list` and `stop` is not reopened; waiting tabs are cut | low | rejected: only during a build replacement, and running the command again fixes it |
| 19 | edge case | `stop` or `status` during a start or a concurrent stop can misreport | low | rejected: a window of milliseconds |
| 20 | edge case | run with `sudo`, root-owned files are left | low | rejected: needs the user to run it as root |
| 21 | blind, carried | filesystem work under the lock | low | carried: round 1 row 14 |
| 22 | blind, carried | page says "not open" for every error | low | carried: round 1 row 19 |
| 23 | edge case; intent alignment, carried | macOS tests sleep 500 ms | low | carried: round 1 row 23 |
| 24 | blind | the server log only grows | low | rejected: only errors are written |
| 25 | blind | the waiting-tab test helper reads kernel wait names | false | it fails closed with a named timeout, and works on the Linux CI uses |
| 26 | edge case; intent alignment | two quick buttons; a press whose tab never loaded | false | the accepted limits, tested and in README |
| 27 | intent alignment | orders are not exhaustively generated | false | every matrix row and the interleavings named by round 1 are tested |
| 28 | intent alignment | nothing loads the page in a browser | false | checked once by hand in headless Firefox: redirect, script and policy work |
| 29 | intent alignment | `/main.js` needs no key; a cross-site wrong key gets 403 | false | decided in Design Notes: public code, and refusal comes first |
| 30 | intent alignment | tests shorten the times through an undocumented variable | false | it is for tests, as the plan says |

## Design Notes

**Commands.** `branchpeek [folder]` opens and prints the folder's address. `branchpeek --click [folder]` also counts as a click for the entrance; with no folder it uses `T3CODE_WORKTREE_PATH`, else `T3CODE_PROJECT_ROOT`, else the current folder (no shell syntax needed). `serve` (foreground; exit 3 if already running), `stop`, `status`, `url` (entrance address), `--version`. `--port` or `BRANCHPEEK_PORT`; default 7420; 0 picks a free one.

**Addresses.** `/<key>/open` entrance, `/<key>/` list, `/<key>/f/<id>/` one folder, `/<key>/f/<id>/facts` its JSON `{"path":…}`; `/main.js` needs no key (public code). `<id>` is a 128-bit FNV-1a of the canonical path, so it survives restarts; a second path with a taken id is refused. The folder page shows the full path, and the tab title names the folder.

**State** in `$BRANCHPEEK_STATE_DIR`, else `$XDG_STATE_HOME/branchpeek`, else `~/.local/state/branchpeek`: mode 0700, refused if it cannot be set; holds `key`, `server.lock`, `server.sock`, `server.log`. Not the runtime folder: a service and a terminal may see different ones.

**Start.** The client tries the socket; if silent it spawns `serve` in a new session and retries until it answers or the child fails. The server holds `server.lock` (`File::try_lock`) for life, so only its holder touches the socket. It binds TCP before the socket, so an answering socket means the page is ready. Open folders are kept in memory only. Whoever starts it, `serve` changes to `/` and removes every `GIT_*` variable; a started server has no terminal streams (errors go to `server.log`).

**Versions.** The server reports version + size + modification time of its program. A different client lists its folders, sends `stop <that identity>` (ignored if it no longer matches, so a fresh server is not stopped), starts its own and reopens them.

**Entrance.** The server holds the `/open` request itself (no script) and answers `303` to the folder, or an escaped HTML list. A click is unclaimed until a tab takes it. For a tab that arrived at `a`, candidates are unclaimed clicks at or after `a − 10 s`:
- two or more folders among them: list now;
- the usual case, at once: this is the only waiting tab, and there is exactly one unclaimed candidate click, which arrived after the tab: claim it and redirect. No short settle: a tab opens at the press and its command comes later, so two quick presses already mean two waiting tabs;
- otherwise, one folder: once nothing new has arrived for 1.5 s (click or tab) and waiting tabs do not outnumber candidate clicks, claim one and redirect;
- at `a + 15 s`: list. A list claims nothing, but the clicks that tab could have taken can no longer be taken by any tab (they still show on top), so a tab left alone never gets its neighbour's click.

The redirect puts the folder's address in the tab, so a reload stays on it. At most 8 tabs wait; a further one gets the list at once. Times are overridable for tests. **Limits that remain:** (1) two buttons pressed within a fraction of a second, where the second command beats both the first command and the second tab: the first tab gets the second folder. (2) if a click's tab never loads and, within 10 s, another tab arrives whose own click is more than 1.5 s behind it, that tab gets the earlier folder (the page shows its path). Tabs carry nothing that ties them to a command, so this cannot be closed, only narrowed. A first click with no server still gets T3 Code's error page; part 5's start at login fixes it.

**Safety.** `Host` must name `127.0.0.1`, `localhost` or `[::1]`, any port (forwarding may change it); this stops DNS rebinding. `Sec-Fetch-Site`, if sent, must be `none` or `same-origin`; `cross-site` and `same-site` are allowed only for a top-level visit (`Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`) to an address with the right key, so links in other apps work and frames and fetches do not. `Origin`, if sent, must match `Host`. Headers: CSP `default-src 'none'; script-src, style-src, connect-src, img-src 'self'; base-uri, form-action, frame-ancestors 'none'`, `nosniff`, `no-store`, `no-referrer`, `X-Frame-Options: DENY`, same-origin resource and opener policies. Part 4 may need to widen the CSP.

**Other users of the machine** can reach the port, so every private address carries a 128-bit random key (mode 0600, stable until the file is deleted). A key in the path, not a cookie: cookies are sent to every port on 127.0.0.1. Protected: folder paths and, later, file content; opening folders (socket in the 0700 folder). Not protected: against root or anything running as the same user; the key in browser history, T3 Code's action settings and screenshots; another user who takes the port first and imitates the page to collect the key; another user using up connections (capped at 32, each request dropped after a few seconds).

**Request limits.** Request line and each header line at most 8 KiB in total for the whole head, at most 64 headers, one deadline for the whole request (not per read), lines end in CRLF only, one `Host`, no `Content-Length` or `Transfer-Encoding`, no bytes after the head.

**Development.** Use a separate `BRANCHPEEK_STATE_DIR` and `BRANCHPEEK_PORT`, or a development build keeps replacing the installed one. Tests always set both, with a temporary `HOME`.

**For part 5.** T3 Code may stop a terminal's child processes when a thread settles, and a new session may not be enough; starting at login avoids it. **For part 4.** Repository and branch go on the page and in the tab title, beside the folder.

**Code layout** (`src/server/`): `entrance.rs` pure, `http.rs` request reading, checks and response writing, `state.rs` state folder, key, lock, identity, ids, open folders, `mod.rs` the running server and control protocol, `client.rs` the command's side. Control messages are NUL-separated, one request per connection, ended by shutting down the write side: `hello` (reply: identity, port, key), `open <path>` and `click <path>` (reply: `ok` + URL, or `err` + message), `list`, `stop <identity or empty>`.

**HTTP library: none.** Only GET, no bodies, one request per connection: about a hundred lines on `std`, against four crates for `tiny_http`. The only new dependency is `libc`. No `serde`: the control messages are NUL-separated and the only JSON is one string.

**Seen in T3 Code's source** (not run): the desktop app tunnels `127.0.0.1` to the code machine with the address unchanged; each run opens a new tab, with no wait and no retry; the web app on a second machine may rewrite the host to the machine's network address, which a loopback-only server refuses. That last one is for part 5.

## Implementation Notes

- Built one module at a time by Claude Sonnet agents, each diff checked before the next.
- Added while building: a list retires the clicks its tab could have taken; `src/server/pages.rs` holds routing and the list page; a replacement with no port asked for reuses the old port.
- Checked by hand: the entrance, redirect and page script in headless Firefox; idle server about 3 MB resident, 2 threads.

## Plan Change Log

- Hub approval of af65e4c, with changes (also in the frozen section): immediate redirect in the usual case; cross-site top-level visits with the key; refuse id collisions; `serve` independent of its starter; hard-kill, request-limit and tab-cap requirements; development settings; notes for parts 4 and 5.

## Review Triage Log

### Round 1: Gemini Helium, four lenses, on d06959c

Verdicts: 0 high, 3 medium, 10 low, 10 false or by design. No intent gap, no plan loopback.

| # | Lens | Finding | Verdict | Route and evidence |
|---|------|---------|---------|--------------------|
| 1 | verification gap; intent alignment (E9) | `main.js` is never run | medium | patched: Node test with stubbed `document` and `fetch`, both replies |
| 2 | verification gap; blind | `--click` default folder untested | medium | patched: end-to-end test |
| 3 | verification gap | `stop` with another identity untested | medium | patched: end-to-end test |
| 4 | verification gap; blind | other-port warning untested | low | patched: end-to-end test |
| 5 | blind | `serve` exit 3 and `stop` with no server unasserted | low | patched: end-to-end test |
| 6 | intent alignment (R2) | unknown id checked on one route | low | patched: three routes |
| 7 | intent alignment (E5) | interleaved orders untested; row E5 said "any order", which the immediate redirect does not do | low | patched: two unit tests, row E5 reworded |
| 8 | blind | a click retired by a list still counts as a second folder, so a later press may list | low | patched in README: safe (never a wrong folder); ignoring retired clicks would let a late tab take a later press |
| 9 | blind; edge case | request over 8 KiB is dropped and retried 15 s | false | the folder is canonical, so at most PATH_MAX (4096), under the limit |
| 10 | blind | reopen drops a folder that fails | low | rejected: it failed because it is gone; the message gives the count |
| 11 | blind | a failed `list` during replacement ends in a timeout | low | rejected: needs a hung old server, and it fails loudly |
| 12 | blind | a later spawn hides an earlier error | low | rejected: the failure that ends the attempts is the one shown |
| 13 | blind; edge case | `peek` interrupted drops a live tab | false | the socket is non-blocking and no signal handler is installed |
| 14 | blind | folders are canonicalized under the lock | low | rejected: needs the user's own folder to hang; the fix splits the open-folders API |
| 15 | blind | head is rescanned on every read | low | rejected: bounded by 8 KiB, 5 s and 32 connections |
| 16 | blind | symlink swap while reading the key, lock and log | false | the folder is 0700 and ours, so only the same user can swap, which is not protected against |
| 17 | blind | bad `BRANCHPEEK_PORT` exits 1, bad `--port` exits 2 | low | rejected: both name the variable or option |
| 18 | blind | a lost reply records a click twice | false | a reply is lost only if the server dies, and its clicks die with it |
| 19 | blind | page shows "not open" for every error | low | rejected: placeholder; the advice is right when the server is gone too |
| 20 | edge case | a ninth tab restarts the quiet time | low | rejected: it is a press too, and waiting longer is the safe side |
| 21 | edge case | `+7420` accepted as a port | false | it is the number asked for |
| 22 | edge case | unreadable socket ends in a timeout | low | rejected: needs files made by root in the user's own folder |
| 23 | verification gap; intent alignment; edge case | macOS tests use a 500 ms sleep and are not run | low | rejected: CI is Linux; macOS has no equal way to see a waiting thread. Reported as not tried |
| 24 | intent alignment | E2's 1.5 s is tested at its real value only in unit tests | false | that test asserts the default; end-to-end tests shorten the times on purpose |
| 25 | intent alignment | R4 is tested only with an injected id | false | a real collision cannot be made |
| 26 | intent alignment | any port is accepted in `Host` | false | decided in Design Notes: forwarding may change the port; the name stops rebinding |

## Verification

**Commands:**
- `npm run check` -- expected: passes
- `cargo test --locked` -- expected: passes, no `branchpeek` process left

**Manual checks:** idle server memory from `/proc/<pid>/status` (`VmRSS`).
