---
title: 'Read-only git reader for Uncommitted and Branch to target'
type: feature
ticket: ''
created: '2026-12-30'
status: done
baseline_revision: '9406f8db17b0ab5fefc743433ae6ec80fa71535c'
route: full
route_source: pinned
risk: medium
review: thorough
review_source: pinned
lenses_ran: [blind-hunter, edge-case-hunter, verification-gap, intent-alignment]
review_loop_iteration: 0
context: []
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** Branchpeek cannot read a repository yet. The server and page need repository facts, a full file list with change marks, and both versions of a file.

**Approach:** A library module `src/git/` that runs the installed `git`, using only the standard library. Success: tests on made-up repositories cover every row below, `npm run check` passes, and the file list of a 50,000-file repository is timed.

## Boundaries & Constraints

**Always:** Nothing under the repository or its git folder changes, not even timestamps. Settings in a repository do not make git run a program. A request never reads outside the repository, or an ignored file. Paths are bytes, not text. Comparisons are against HEAD (Uncommitted) or the merge base of HEAD and the target (Branch), with working files on the other side. Made-up test data only.

**Never:** No server, page or command-line work (part 3 and 4). No line-diff engine. No PR comparison (part 6). No git library. No changes to git settings.

## I/O & Edge-Case Matrix

| Scenario | Input / State | Expected | Error Handling |
|---|---|---|---|
| Facts | folder in a repository or linked worktree | root, branch or detached commit, operation in progress, default target, branch list | not a repository, or bare: clear error |
| Default target | remote HEAD known / not / no remote | remote's branch / `main` or `master` / none | |
| Listing | unchanged, new, untracked, modified (incl. mode only), moved, deleted, ignored | each state; untracked flagged; moved has old path; ignored absent | |
| Stat-only change | touched file, same content | unchanged | |
| Conflicts | merge or rebase stopped | listed once, flagged conflicted | |
| No commits | unborn HEAD | Uncommitted: all new | Branch: NoCommits |
| Unrelated | no merge base | | UnrelatedHistories |
| Versions | missing, binary, over limit, symlink, submodule, not UTF-8 | a distinct answer for each, per side | |
| Hostile path | `..`, absolute, `.git`, through a symlink, ignored file | never read | BadPath or NotFound |

</frozen-after-approval>

## Code Map

- `src/lib.rs` -- add one line `pub mod git;`; nothing else (part 3 shares this file).
- `src/main.rs`, `src/server/` -- part 3 owns them; do not touch.
- `Cargo.toml` -- no change expected (no dependencies). Edition 2024, toolchain 1.95.
- `tests/embedded_page.rs` -- existing test style. New tests go in `tests/git/main.rs` plus modules.
- `docs/plan.md` -- at most a short note.

## Design Notes

**Running git** (`run.rs`): every call is `git --no-pager --literal-pathspecs -C <root>` with inherited `GIT_*` variables removed, then `GIT_OPTIONAL_LOCKS=0`, `GIT_NO_LAZY_FETCH=1`, `GIT_ALLOW_PROTOCOL=`, `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`, and `core.fsmonitor=false`, `core.hooksPath=/dev/null`, `core.splitIndex=false`, `core.untrackedCache=false`, `core.safecrlf=false`. Every `filter.<name>.clean|smudge|process` found in any config is set empty and `.required=false`, through `GIT_CONFIG_KEY_n`/`VALUE_n`. Plumbing only: porcelain `git diff` and `status` refresh the index.

**Root check:** git dir found from the reported root must equal the one found from the given folder, so `core.worktree` cannot redirect the reader.

**File list:** base tree (`ls-tree -r`), index (`ls-files -s -v`), untracked (`ls-files -o --exclude-standard`). Candidates are the paths `diff-index <base>` names plus paths not in base. For each candidate compare the working file with base: mode (ignored if `core.filemode=false`) and object id, from `hash-object` without `-w` (applies line-ending rules, writes nothing). Symlinks hash their target, never follow. Submodules compare commits with `--ignore-submodules=dirty`, because looking inside would use the submodule's own settings.

**Moves:** git does not see a plain `mv` of an untracked file. Pair deleted paths with new ones: first equal object ids, then git's own similarity (`diff-tree -M`) in a throwaway repository in a temporary folder, on small files only. Never use the real object store for this.

**Paths:** `RepoPath` holds bytes; rejects empty, absolute, `.`/`..`, NUL and `.git` components. A file is served only if it is in base, the index, or untracked-and-not-ignored. Each parent folder must not be a symlink.

**Versions:** limit 2 MiB per side: both whole versions go to the browser, which diffs and highlights them. Blobs are read with `cat-file --filters` (line endings as in the working folder, filters disabled), so CRLF settings do not mark every line.

**API:** `Repository::open(dir)`, `facts()`, `resolve(&Comparison) -> Base`, `files(&Base) -> Vec<Entry>`, `read(&Base, &RepoPath, old: Option<&RepoPath>) -> Versions`. The caller can keep one `Base` so list and files agree.

## Tasks & Acceptance

**Execution:**
- [x] `src/git/{mod,run,path}.rs`, `src/lib.rs`, `tests/git/` -- safe git calls, `RepoPath`, open, facts, default target, `resolve`
- [x] `src/git/list.rs` -- file list with new, untracked, modified, deleted, unchanged, conflicted, submodules
- [x] `src/git/moves.rs` -- moved files
- [x] `src/git/read.rs` -- both versions of one file
- [x] `tests/git/safety.rs` -- nothing changes, no program runs, no outside reads, odd paths
- [x] `tests/git/large.rs` -- ignored-by-default timing on about 50,000 files

**Acceptance Criteria:**
- WHEN every public call has run on a repository with stale index times, THE SYSTEM SHALL leave every file and folder under it byte and time identical.
- WHEN a repository configures fsmonitor, hooks, external diff, textconv, filters, a pager or a promisor remote that would write a marker file, THE SYSTEM SHALL create no marker.

## Implementation Notes

The plan was not approved separately: the part's brief asks for a report only when blocked or finished.

Changed from the Design Notes during review: a split index is read through a joined copy (`scratch.rs`), because git sets the time of a shared index whenever it reads one.

Cannot be avoided, or left as is:

- Changes inside a submodule's working folder are not shown: looking would use the submodule's own settings.
- With filters off, a touched but unchanged file under a filter such as Git LFS shows as modified.
- Reading moves access times.
- A process that swaps files for links or pipes during a listing can make a state wrong or stall the listing; content outside the repository is still not returned.
- On a case-insensitive disk, a path removed from the index under one case could match an ignored file under another. Not tested.

## Plan Change Log

## Review Triage Log

### Round 1 (Gemini Helium, four lenses)

Verdicts: 0 high, 1 medium, 6 low patched; the rest rejected. B = blind, E = edge case, G = verification gap, I = intent alignment.

| Finding | Verdict | Route | Evidence or action |
|---|---|---|---|
| G1 no test reads a file against a merge base other than HEAD | medium | patch | Test added. |
| G2 sparse files that differ from base untested in `files` | low | patch | Test added. |
| G3 `git am` exclusion untested | low | patch | Test added. |
| B2 `cat-file` exit codes ignored in moves | low | patch | Checked; moves then stay unpaired. |
| E4 new files read after the similarity limit is full | low | patch | Stops reading. |
| B3, E1 file removed between check and open gives an I/O error | low | patch | Now reads as missing. The `O_NOFOLLOW` part: rejected, see next row. |
| B3, E1 a link swapped in is opened before it is rejected | low | reject | The device and inode check discards it; no content is returned. |
| B6 `hash-object` takes a path after it was checked | low | reject | Needs a writer racing inside the repository. Only an object id results, never content. Closing it means reading every file here. |
| B7, E2 a symlinked `.git` in a submodule is followed | low | reject | Git follows it too, and only a commit id comes back. A guard would break real linked setups. |
| B1, E5 ids can shift if `hash-object` output is odd | false | reject | On success git prints one hex id per file, in order. |
| B5, E3 index flags overwritten per conflict stage | false | reject | Unmerged entries cannot be skip-worktree or assume-unchanged. |
| B7 `GIT_WORK_TREE` stays set for the submodule call | false | reject | `rev-parse HEAD` with `--git-dir` does not read the working folder. |
| B8 invalid `core.filemode` taken as true | false | reject | Git dies on a bad boolean in the earlier calls. |
| B9 CRLF lowers similarity in moves | false | reject | Git's similarity count skips CR before LF in text files. |
| B10 files hashed twice in exact matching | low | reject | Only when something was deleted; duplicates are harmless. |
| B11 converted output can exceed the limit in memory | low | reject | Bounded by a small multiple of 2 MiB; then TooLarge. |
| B12 `GitDirs::hold` skips the path itself | false | reject | A folder is never opened as file content. |
| B13 shared index entry that is a folder, or temp folder inside the repository | low | reject | Git makes no such entry. Failing is meant: it never writes instead. |
| B14 `resolve` calls every failure UnknownTarget | low | reject | Exit status does not tell an unknown name apart; other calls report real faults. |
| B4 `O_NONBLOCK` value wrong on rare platforms | low | reject | Linux on x86 and Arm, and macOS, are right. |
| B15 missing tests: sparse, CRLF similarity, encoding growth | low | patch, reject | Sparse added (G2). The other two rest on rejected claims. |
| I1 unborn HEAD with a missing target gives UnknownTarget | false | reject | Matrix asks NoCommits for an unborn Branch comparison; a missing name is wrong first. |
| I2 a path under a swapped symlink still returns the base side | false | reject | Meant: nothing is read through the link, and git shows it deleted. |
| I3 access times are not compared | false | reject | Reading a file is what sets them. |
| I4 temp folder inside the repository changes behaviour | low | reject | As B13. |
| I5 split index looked for in the worktree's git folder | false | reject | Shared index files are per worktree; the worktree test covers it. |
| I6, I7, I9 added limits and variants, ignored timing test, shared test fixture | false | reject | Describes the design; no bad outcome. |
| I, default target order | false | reject | Matches the matrix: remote branch, then local, then none. |

### Round 2 (a fresh Sonnet that did not build the code; all four methods, with probes)

| Finding | Verdict | Route | Evidence or action |
|---|---|---|---|
| The temporary git folder for a split index changed which settings applied, and a filter ran | high | patch | Reproduced. Replaced by a joined copy of the index, passed as `GIT_INDEX_FILE`. |
| The same folder lost includes and `gitdir:` settings, and ignored files were returned | high | patch | Reproduced. Same fix. |
| A file removed from the index and then ignored was still read | high | patch | Reproduced. Its working side is now absent, so it lists as deleted. |
| A rename/rename conflict path was missing from the list | medium | patch | Listed once, flagged. |
| A staged mode change showed as unchanged with `core.filemode=false` | low | patch | Mode now from the index. |
| A target starting with `:` read the index and moved the shared index's time | medium | patch | `:` and `^` are UnknownTarget without running git. |
| The temporary folder could be inside another worktree | low | patch | Refused. |
| The `core.filemode` rule and similarity limits were untested | low | patch | Tests added. |
| An unchanged symlink shows as modified with `core.symlinks=false` | low | reject | A setting for file systems without links; the fix needs another path through list and read. |
| A nested repository with a `.git` file gives an outside commit id | low | reject | As the symlinked `.git` case in round 1. |
| The temporary folder's mode is not asserted | low | reject | One constant; a test would restate it. |
| Removing one of the two no-fetch settings fails no test | false | reject | Each covers the other on purpose. |
| `Entry` has no old mode or kind; no sign that move pairing was cut off; no timeout on git; no minimum git version | low | defer | Listed in deferred work. |

### Round 3 (another fresh Sonnet, on the round 2 fixes only)

| Finding | Verdict | Route | Evidence or action |
|---|---|---|---|
| With `safe.bareRepository=explicit`, a split index failed to read | medium | patch | The throwaway repository is named. |
| With a separate git folder, the temporary folder could be inside the main worktree | low | patch | Each folder above with a `.git` is asked for its common folder. |
| A shared index written during a listing could be missed | low | patch | The index is copied before the shared ones are listed. Expiry during the copy stays possible and gives an error. |
| A left-over shared index with no index, or a read-only one, gave an error | low | patch | Both read normally. |

The last fixes are small and each has a test that fails without it, so they had no further review.

## Verification

**Commands:**
- `npm run check` -- expected: passes
- `cargo test --locked --test git -- --ignored --nocapture` -- expected: prints the large-repository timings
