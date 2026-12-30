---
title: 'Part 3: the branchpeek command and local page server'
type: feature
ticket: ''
created: '2026-12-30'
status: draft
baseline_revision: ''
route: full
route_source: pinned
risk: high
review: ''
review_source: ''
lenses_ran: []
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
| E1 | Page before click | tab waiting, then click X | tab goes to X | — |
| E2 | Click before page | click X, then tab | tab goes to X | — |
| E3 | No click | tab, nothing for the wait time | list of open folders | — |
| E4 | Earlier folder open | X already claimed by a tab; new tab, then click Y | new tab goes to Y, never X | — |
| E5 | Two clicks close, two folders | clicks X and Y, two tabs, any order overlapping | each tab lists, X and Y on top | — |
| E6 | Two tabs, one click | click X, tabs A and B | both list | — |
| E7 | Tab closed while waiting | closed tab, live tab, click X | live tab goes to X | closed tab dropped |
| S1 | Second launch | server running | reused; same port | — |
| S2 | Two launches at once | no server | one server, both succeed | loser exits quietly |
| S3 | Other version or build running | folders open | old one stopped, new one started, folders reopened | message on stderr |
| S4 | Port taken by another program | — | non-zero exit | message names the port and how to change it |
| R1 | Foreign `Host`, cross-site `Sec-Fetch-Site`, foreign `Origin`, not GET | — | 403 or 405 | no content |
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
- [ ] `src/server/entrance.rs` -- pure decision over (waiting tabs, clicks, now); unit tests E1–E6 with made-up times
- [ ] `src/server/http.rs` -- request parsing (GET only, 8 KiB, read timeout), checks R1, fixed security headers; unit tests
- [ ] `src/server/state.rs` -- private state folder, key, lock, program identity, folder ids
- [ ] `src/server/mod.rs` -- server: TCP and control socket loops, routes, shared state, E7
- [ ] `src/server/client.rs` -- connect, start in background (`Cargo.toml`: `libc` for `setsid`), replace another build
- [ ] `src/main.rs`, `src/lib.rs`, `tests/embedded_page.rs` -- commands
- [ ] `page/src/main.ts` -- show the folder
- [ ] `tests/server.rs` -- S1–S4, R1, R2, two folders, E1–E4 end to end; temp state folder, port 0, no process left
- [ ] `README.md`, `AGENTS.md`, `docs/plan.md` -- only the lines this part makes wrong or proves

**Acceptance Criteria:**
- WHEN two folders are open, each address shall serve only its own path.
- WHEN the server has been stopped and a folder is opened again, its address shall be the same as before.
- `npm run check` shall pass, and the tests shall finish well under a minute without fixed sleeps.

## Design Notes

**Commands.** `branchpeek [folder]` opens and prints the folder's address. `branchpeek --click [folder]` also counts as a click for the entrance; with no folder it uses `T3CODE_WORKTREE_PATH`, else `T3CODE_PROJECT_ROOT`, else the current folder (no shell syntax needed). `serve` (foreground; exit 3 if already running), `stop`, `status`, `url` (entrance address), `--version`. `--port` or `BRANCHPEEK_PORT`; default 7420; 0 picks a free one.

**Addresses.** `/<key>/open` entrance, `/<key>/` list, `/<key>/f/<id>/` one folder, `/<key>/f/<id>/facts` its JSON `{"path":…}`; `/main.js` needs no key (public code). `<id>` is a 64-bit FNV-1a of the canonical path, so it survives restarts.

**State** in `$BRANCHPEEK_STATE_DIR`, else `$XDG_STATE_HOME/branchpeek`, else `~/.local/state/branchpeek`: mode 0700, refused if it cannot be set; holds `key`, `server.lock`, `server.sock`, `server.log`. Not the runtime folder: a service and a terminal may see different ones.

**Start.** The client tries the socket; if silent it spawns `serve` in a new session and retries until it answers or the child fails. The server holds `server.lock` (`File::try_lock`) for life, so only its holder touches the socket. It binds TCP before the socket, so an answering socket means the page is ready. Open folders are kept in memory only.

**Versions.** The server reports version + size + modification time of its program. A different client lists its folders, sends `stop <that identity>` (ignored if it no longer matches, so a fresh server is not stopped), starts its own and reopens them.

**Entrance.** The server holds the `/open` request itself (no script) and answers `303` to the folder, or an escaped HTML list. A click is unclaimed until a tab takes it. For a tab that arrived at `a`, candidates are unclaimed clicks at or after `a − 10 s`:
- two or more folders among them: list now;
- one folder: once nothing new has arrived for 1.5 s (click or tab) and waiting tabs do not outnumber candidate clicks, claim one and redirect;
- at `a + 15 s`: list. Listing claims nothing.

The redirect puts the folder's address in the tab, so a reload stays on it. Times are overridable for tests. Cost: every click waits about 1.5 s. **Limit that remains:** if a click's tab never loads and, within 10 s, another tab arrives whose own click is more than 1.5 s behind it, that tab gets the earlier folder (the page shows its path). Tabs carry nothing that ties them to a command, so this cannot be closed, only narrowed. A first click with no server still gets T3 Code's error page; part 5's start at login fixes it.

**Safety.** `Host` must name `127.0.0.1`, `localhost` or `[::1]`, any port (forwarding may change it); this stops DNS rebinding. `Sec-Fetch-Site`, if sent, must be `none` or `same-origin`; `Origin`, if sent, must match `Host`. Headers: CSP `default-src 'none'; script-src, style-src, connect-src, img-src 'self'; base-uri, form-action, frame-ancestors 'none'`, `nosniff`, `no-store`, `no-referrer`, `X-Frame-Options: DENY`, same-origin resource and opener policies. Part 4 may need to widen the CSP.

**Other users of the machine** can reach the port, so every private address carries a 128-bit random key (mode 0600, stable until the file is deleted). A key in the path, not a cookie: cookies are sent to every port on 127.0.0.1. Protected: folder paths and, later, file content; opening folders (socket in the 0700 folder). Not protected: against root or anything running as the same user; the key in browser history, T3 Code's action settings and screenshots; another user who takes the port first and imitates the page to collect the key; another user using up connections (capped at 32).

**HTTP library: none.** Only GET, no bodies, one request per connection: about a hundred lines on `std`, against four crates for `tiny_http`. The only new dependency is `libc`. No `serde`: the control messages are NUL-separated and the only JSON is one string.

**Seen in T3 Code's source** (not run): the desktop app tunnels `127.0.0.1` to the code machine with the address unchanged; each run opens a new tab, with no wait and no retry; the web app on a second machine may rewrite the host to the machine's network address, which a loopback-only server refuses. That last one is for part 5.

## Implementation Notes

## Plan Change Log

## Review Triage Log

## Verification

**Commands:**
- `npm run check` -- expected: passes
- `cargo test --locked` -- expected: passes, no `branchpeek` process left

**Manual checks:** idle server memory from `/proc/<pid>/status` (`VmRSS`).
