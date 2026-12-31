---
title: 'Part 7: T3 Code button, downloads and install guides'
type: feature
created: '2026-12-31'
status: built, waiting for round 2 presses, push and proof
baseline_revision_note: review diff is a2ea193..HEAD
review: thorough
review_source: pinned
lenses_ran: ['blind-hunter', 'edge-case-hunter', 'verification-gap', 'intent-alignment']
baseline_revision: 'a2ea193'
---

# Part 7 plan

Done when: from a second machine, one click opens the right branch, never an error page and never the previous branch.

## 1. No start at login

Decided by the owner: no service, no autostart entry, no lingering, in any form. The button's command starts the server when needed, as now.

Measured on the development machine, with a separate state folder: from `--click` with no server to an open port took 22 ms (five of five). An interactive shell starts in about 25 ms (fish) or 310 ms (zsh). The idle server uses about 10 MB.

Not measured: whether T3 Code's page arrives before the server is up on the first press after a restart. See section 4.

## 2. The button

A T3 Code project action holds a name, a command, a preview address and "open the preview". The address is the same for every project on one code machine (one key and port per state folder). The command is the same too.

- New command `branchpeek button` prints the action's values. The command is the program's own full path in quotes, then `--port N` if a port other than the default was asked for, then `--click`.
- The person pastes them into each project, or lets an agent add them through T3 Code's project tools after asking. The action is stored in T3 Code's own data, not in the repository.
- The address then passes through that agent's transcript. The guide says so, and offers pasting by hand instead.
- Leave "stop on settle" off.
- A new key or port means updating every project's button.
- Never write a T3 settings file into a repository.

## 3. Two presses within about 10 seconds

A known limit, kept: a tab that arrives more than 1 s before its own command opens the folder of the last used click. Listen-and-move was not built, because nothing measured comes near 1 s (see section 4 and `deferred-work.md`).

## 4. Measurements, before building what depends on them

All use a test state folder and port, and a throwaway T3 Code project, action and thread. Never the owner's actions or running copy.

- (a) First press with no server, at least 10 times: how often an error page. If ever, report the numbers and options that need no service; the guides then say to reload once after a restart.
- (b) The gap between the tab's request and the command, over the same presses. Listen-and-move is built only if the gap is real, after the numbers are shown.
- (c) Does the server survive a settled thread, and if not, does the next press recover cleanly?
- (d) Later, with the owner: the web app on a second machine. If the host is rewritten to a network address, the server refuses it and stays that way; try `localhost`, else the guides name the desktop app or `ssh -L`.

### Results so far

(c), measured on Linux with a T3 Code terminal started by a worktree-create script, not a pressed action:

- Each T3 terminal is its own systemd scope. The server stays in the scope of the terminal that started it; its own session does not take it out.
- After settling the thread the server was still running, both with "stop on settle" off and on (the script had finished; only the idle shell was left). Also still running after archiving.
- Stopping the scope ended the server. The next `--click` started a new one, three of three, 34 ms. Open folders are forgotten, and the click reopens its own.
- Not tried: closing the terminal in the app, restarting T3 Code.

(a) and (b), measured with the desktop app connected to the code machine remotely, 12 presses:

- Nine presses started with no server (presses 3 to 5 came while press 2's server still ran). Two of the nine showed the error page (`ERR_SOCKS_CONNECTION_FAILED`, with a Reload button).
- The seven that worked: the tab's request came 30 to 82 ms after the command started. The server listens about 22 ms after it.
- Warm presses 3 to 5: the request came 29 to 72 ms before the command.
- Presses 3 to 6 show two page requests each. Cause not yet known.

Decided: no listen-and-move. The starting command takes the lock, binds and listens first, and hands both to the server it starts, so an early connection waits instead of being refused. This cannot help a tab that arrives before the command runs.

Built: the starting command listens first. Time from command start to listening, same method, 30 runs: median 21.3 ms before (20.4 to 22.2), 1.7 ms after (1.2 to 2.0). Second press round with this build: not yet run.

## Done when

From a second machine, one click opens the right branch, never the previous branch. Only the first click after a restart may show an error page, and Reload then works. The guides say so.

## 5. Releases

- Build static musl programs, so one file runs on any current Linux whatever its C library. x86_64 only for now. Tests also run on the musl target in CI.
- git is still needed. The oldest git that works is not known (already deferred). Test with the git of an older distribution in the proof container; set a minimum or refuse older ones from the result.
- Version: a change to `Cargo.toml`, then a tag `vX.Y.Z` pushed by the owner. The workflow fails unless the tag is `v<version>` or `v<version>-rc<n>`; the archive is named after the tag.
- `.github/workflows/release.yml`: top level `contents: read`. One job runs the checks, builds and packs `branchpeek-<version>-<target>.tar.gz` (program, `LICENSE`, notices) and `SHA256SUMS`. A second job, the only one with `contents: write`, runs no project code and makes a **draft** release with `gh`. The owner presses Publish.
- Only GitHub's own actions, pinned by commit: checkout, setup-node, upload-artifact, download-artifact.
- `AGENTS.md` says CI keeps `contents: read`. It needs one line for this publishing job.
- Optional: build attestations (needs `id-token: write` and `attestations: write`). Not planned unless wanted.
- x86_64 Linux only for now. macOS builds are added only after Linux works and a try on a real Mac.

## 6. Licence texts

`scripts/notices.ts` already covers the page's packages, grammars, crates (`libc`) and the Rust standard library, and `branchpeek licenses` prints them.

- To add: musl's `COPYRIGHT` and LLVM's libunwind licence, both linked into a static build. Check against the toolchain's `COPYRIGHT-library.html` that nothing else is missing.
- The archive also carries `LICENSE` and the notices as files.

## 7. The clean-Linux proof

- A new Incus system container (a real systemd, unlike a plain Docker container), Ubuntu 24.04, so git is older. One ordinary user with a login session, git and curl. Removed afterwards.
- A fresh agent (Qwen) gets only the guide's text and a made-up repository. It may only run commands inside the container. Every failed or unclear step is fixed in the guide and the run repeated on a new container.
- It downloads a real release. So the branch is tagged `v0.1.0-rc1` before the merge and published by the owner as a pre-release.
- The container has no T3 Code: the proof ends at the printed button fields and a `curl` of the entrance. The one-click test from a second machine is separate, on the owner's machines, with the desktop app.

## 8. Building tasks

One at a time, in this order. Sizes include tests.

| # | Task | Files | Lines |
|---|---|---|---|
| 0 | The starting command listens first and hands the socket and lock to the server (alone) | `src/server/client.rs`, `src/server/mod.rs`, `tests/server.rs` | 190 |
| 1 | `branchpeek button` prints the action's fields | `src/main.rs`, `tests/server.rs` | 70 |
| 2 | Pack the archive and checksums, check tag against version | `scripts/package.ts`, `test/package.test.ts` | 140 |
| 3 | Notices for the static build | `scripts/notices.ts`, `test/notices.test.ts` | 60 |
| 4 | CI builds and tests the musl target; version 0.1.0 | `.github/workflows/ci.yml`, `Cargo.toml`, `Cargo.lock` | 25 |
| 5 | Release workflow (alone, security boundary) | `.github/workflows/release.yml` | 90 |
| 6 | Old git: only if the proof shows it is needed | `src/git/run.rs`, `tests/` | 80 |

Docs (README install section, `docs/install-for-agents.md`) are written by the driver. Review: `bmad-build` step 4, Helium first, then Qwen.

## 9. Decided by the owner

- Yes: `branchpeek button`; x86_64 Linux only for now; macOS after Linux works; one release job with `contents: write` that makes drafts only; version 0.1.0; a throwaway T3 project, action and thread; one Incus container for the proof, removed afterwards by exact name.
- Public pre-release `v0.1.0-rc1`: ask the hub again right before pushing the tag; the owner confirms before it is published.
- Needs the owner when ready: (d) and the final click test from the second machine.
- No push before the hub agrees. The merge is the owner's.

## Review Triage Log

### Round 1: Gemini Helium, four lenses, on a2ea193..7816ef7

| # | Lens | Finding | Verdict | Route and evidence |
|---|------|---------|---------|--------------------|
| 1 | verification gap | the built notices are not checked for musl and libunwind | medium | patched: two headings in `test/page.test.ts` |
| 2 | verification gap; blind | no refusal of a wrong handover is tested | medium | patched: tests in `tests/server.rs` |
| 3 | blind | new `/proc` tests have no platform guard | low | patched: Linux only, as the older ones are |
| 4 | blind; edge case | a `tar` that cannot start throws a TypeError | low | patched |
| 5 | blind | the package test leaves its temporary folder | low | patched |
| 6 | blind; edge case | `adopt_lock` comment says the descriptor must already hold the lock | low | patched: comment |
| 7 | blind; edge case | a path with a newline or `!` prints a command read differently | low | patched: refused, unit test |
| 8 | blind | README runs bare `branchpeek` though it may not be on `PATH` | low | patched |
| 9 | intent alignment | some guide steps have no check failure line | low | patched: install, update and uninstall |
| 10 | driver | the guide's `curl` check put the key on the command line | low | patched: the address goes in on standard input |
| 11 | blind; edge case | a descriptor below 3 would leave the command holding the lock | false | Rust opens `/dev/null` on closed standard streams at startup, so new descriptors are 3 or higher |
| 12 | blind | `fcntl` result ignored between fork and exec | false | clearing a flag on a descriptor the process holds cannot fail |
| 13 | blind | the licence files are not in the diff | false | they were left out of the review file on purpose and are committed |
| 14 | blind; edge case | a refused handover leaks a descriptor | false | `serve` returns the error and the process ends |
| 15 | blind | the guide lists a switch that `button` does not print | false | it is off by default; `button` prints what to set |
| 16 | edge case | a folder given as the program passes the first check | low | rejected: copying it then fails loudly |
| 17 | blind | `button` reads the port back out of the address | low | rejected: the address is made a few lines away, and a wrong one fails loudly |
| 18 | blind | GNU `tar` options | false | the script runs on Linux, in CI and the release job |
| 19 | intent alignment | no run with T3 Code, a real release or a clean container yet | false | not a defect of the diff: the plan has them as later steps |

### Round 2: Qwen, three passes (adversarial, edge cases, verification gaps), on ee29021

| # | Lens | Finding | Verdict | Route and evidence |
|---|------|---------|---------|--------------------|
| 1 | adversarial | the `ssh -L` line keeps port 7420 after the guide offers another port | low | patched: guide and README |
| 2 | adversarial | `V=0.1.0` does not exist while only the pre-release does | low | rejected: the guide is for the release; the `404` line already says to set `V`, and the proof exercises it |

Edge cases and verification gaps: no findings.

After this round: `only_one_holds_the_lock` moved to `tests/lock.rs`. Its cause (a child between fork and exec holds the descriptor) can happen in the server too, where it costs at most one start about 100 ms and listening late; see `deferred-work.md`.

