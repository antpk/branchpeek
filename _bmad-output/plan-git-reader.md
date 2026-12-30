---
title: 'Read-only git reader for Uncommitted and Branch to target'
type: feature
ticket: ''
created: '2026-12-30'
status: in-progress
baseline_revision: '9406f8db17b0ab5fefc743433ae6ec80fa71535c'
route: full
route_source: pinned
risk: medium
review: ''
review_source: ''
lenses_ran: []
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
- [ ] `src/git/{mod,run,path}.rs`, `src/lib.rs`, `tests/git/` -- safe git calls, `RepoPath`, open, facts, default target, `resolve`
- [ ] `src/git/list.rs` -- file list with new, untracked, modified, deleted, unchanged, conflicted, submodules
- [ ] `src/git/moves.rs` -- moved files
- [ ] `src/git/read.rs` -- both versions of one file
- [ ] `tests/git/safety.rs` -- nothing changes, no program runs, no outside reads, odd paths
- [ ] `tests/git/large.rs` -- ignored-by-default timing on about 50,000 files

**Acceptance Criteria:**
- WHEN every public call has run on a repository with stale index times, THE SYSTEM SHALL leave every file and folder under it byte and time identical.
- WHEN a repository configures fsmonitor, hooks, external diff, textconv, filters, a pager or a promisor remote that would write a marker file, THE SYSTEM SHALL create no marker.

## Implementation Notes

The plan was not approved separately: the part's brief asks for a report only when blocked or finished.

## Plan Change Log

## Review Triage Log

## Verification

**Commands:**
- `npm run check` -- expected: passes
- `cargo test --locked --test git -- --ignored --nocapture` -- expected: prints the large-repository timings
