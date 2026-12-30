---
title: 'Project setup: skeleton, one check command, CI, secret and private-detail scan'
type: chore
ticket: ''
created: '2026-12-30'
status: built
baseline_revision: 'f687b706846ed81a88a9fd8e5ed9c9dd17f400af'
route: 'full'
route_source: 'pinned'
risk: 'medium'
review: 'thorough'
review_source: 'pinned'
lenses_ran: ['blind-hunter', 'edge-case-hunter', 'verification-gap', 'intent-alignment']
review_loop_iteration: 0
context: ['docs/plan.md']
---

<frozen-after-approval reason="human-owned intent — do not modify unless human renegotiates">

## Intent

**Problem:** The repository holds only a plan. It is public, and nothing yet checks code or stops a secret or private detail from being pushed.

**Approach:** Add an empty skeleton: one Rust package (library and `branchpeek` binary) for the git reader and server, and a TypeScript page that is built first and embedded in the program, so a user installs one file and needs no Node. Add one local check command that CI also runs, a secret and private-detail scan, and a short `AGENTS.md`. Success: checks pass on the empty app, a test shows the built page is inside the program, and tests show planted invented secrets and private details are caught in a file and in a commit message.

## Boundaries & Constraints

**Always:** One Rust package and one page folder. The git reader and server stay usable as a library, for a later Tauri app. Toolchain pinned in `rust-toolchain.toml`. Node is a build tool only. Exact dependency versions and both lockfiles committed. CI has `contents: read` only, actions pinned to full commit SHAs, no secrets. BMad's folders are left out of lint and formatting, not out of the scan. The scan works without `docs/private/`. Scan rules name no real machine, address, user or email. Findings never print the matched value.

**Never:** Git reading, server, tree or diff code (parts 2 to 4); `branchpeek` prints its version and nothing more. A bundler or UI library. Skipping a whole scan category to silence vendored files. Pushing.

## I/O & Edge-Case Matrix

| ID | Scenario | Input / State | Expected Output / Behavior | Error Handling |
|----|----------|--------------|---------------------------|----------------|
| S1 | Clean repository | no findings | scan exits 0 | — |
| S2 | Secret in file or commit message | invented token | exit 1, names rule and location | value not printed |
| S3 | Private detail in file or commit message | invented home path, private address, personal email, tailnet name | exit 1, names rule and location | value not printed |
| S4 | Added then removed | secret only in an older commit | exit 1 | — |
| S5 | Author or committer email | personal address on a commit | exit 1 | — |
| S6 | Allowed addresses | GitHub noreply, `noreply@anthropic.com`, example domains, the vendored BMad contact in vendored folders | exit 0 | — |
| S7 | Personal word list | `docs/private/words.txt` present / absent | words caught / scan still runs | — |
| S8 | Scanner unavailable | download or checksum fails, shallow clone | exit non-zero, says why | never passes silently |

</frozen-after-approval>

## Code Map

- `docs/plan.md`, `README.md`, `LICENSE`, `.gitignore` and BMad (`.agents`, `.claude` symlinks into it, `_bmad`, `skills-lock.json`).
- `package.json`, `tsconfig.json`, `biome.json`, `.node-version` -- from the first TypeScript skeleton; keep and adapt.
- `src/git`, `src/server`, `src/page`, `tsconfig.build.json` -- TypeScript placeholders the new shape replaces.
- `.github/workflows/ci.yml` -- written, needs the Rust toolchain step.
- Vendored BMad files hold one public contact address, BMad's own, in `.agents/skills/bmod-core-tools/bmod.toml`.
- Biome formats Markdown, so Markdown is excluded.

## Tasks & Acceptance

**Execution:**
- [x] `page/index.html`, `page/src/main.ts`, `page/tsconfig.json` -- placeholder page, built to `page/dist/`
- [x] `package.json`, `tsconfig.json`, `biome.json`, `test/page.test.ts` -- page build, types, tests, `check`
- [x] `Cargo.toml`, `Cargo.lock`, `rust-toolchain.toml`, `src/lib.rs`, `src/main.rs` -- library and binary, `--version`
- [x] `tests/embedded_page.rs` -- the built page is inside the program
- [x] `scripts/private-check.ts`, `test/private-check.test.ts` -- private-detail rules
- [x] `scripts/gitleaks.ts`, `scripts/scan.ts`, `test/scan.test.ts` -- pinned scanner, scan of files and history
- [x] `.github/workflows/ci.yml`, `.gitignore` -- toolchain, `npm run check`, ignore `target/`
- [x] `docs/plan.md`, `README.md` -- record choices and commands
- [x] `AGENTS.md` -- via `bmad-project-context`

**Acceptance Criteria:**
- WHEN `npm run check` runs on the skeleton, the system shall run the page build, Rust format, clippy with warnings as errors, Rust tests, page types, lint, formatting and tests, the release build and the scan, and exit 0.
- WHEN any of those steps fails, the system shall exit non-zero.
- WHEN the Rust tests run, the system shall show the built page files are inside the `branchpeek` binary.
- WHEN `branchpeek` runs, the system shall print its version.
- WHEN CI runs on a pull request or on main, the system shall run `npm run check` with full history.

## Implementation Notes

- The hub thread agreed the intent and asked for a report only when blocked or finished, so checkpoint 1 was not held.
- The owner allowed Sonnet subagents for a limited time, so building was split into small tasks given to fresh Sonnet subagents. Only the first, replaced TypeScript skeleton was built by a local model.
- The scan compares a merge commit with its first parent, ignores `gitleaks:allow` comments and repository gitleaks config, and gives gitleaks numbered copies. No finding needed an allowance.
- Not scanned: tag messages, tag and branch names, git notes, signature headers, staged content that differs from the working file, submodule contents, UTF-16 and compressed content.

## Plan Change Log

- 2026-12-30: the owner changed the language: Rust for the git reader, server and command; TypeScript for the page only. Intent, constraints, tasks and design notes were rewritten. Kept from the TypeScript skeleton: Biome config, page placeholder, Node pin, CI workflow, scanner choice and matrix S1 to S8.

## Review Triage Log

### Pass 1: Helium (B adversarial, E edge cases, V verification gaps, I intent alignment)

Verdicts: high 0, medium 5, low 8, false 19, maybe-false 0.

| Finding | Claim | Verdict | Route | Evidence or action |
|---|---|---|---|---|
| B1/E1 | Octal escapes in quoted paths decoded byte by byte | false | reject | With `core.quotePath=false` git writes non-ASCII raw; only ASCII control characters are escaped. |
| B2 | Very large history breaks `git` output or the temp folder | false | reject | It stops with exit 2 and a reason; nothing near that size exists. |
| B3 | Unguarded file reads; binary read as UTF-8 | false | reject | A vanished or unreadable file gives exit 2; ASCII secrets survive UTF-8 decoding; UTF-16 is a recorded limit. |
| B4/E5 | NUL byte in a commit message shifts records | false | reject | Tried: git refuses to create such a commit, from `commit` and from `hash-object`. |
| B5 | Windows path after an escaped newline is missed | low | patch | The lookbehind rejected the `n`. Fixed, with a test. |
| B6/E8 | Every fetch failure reported as no connection | low | patch | One message changed to 'could not fetch'. |
| B7a | No Windows scanner download | false | reject | Only Linux CI is in scope; the message names the missing platform. |
| B7b/E7 | A damaged cached binary is not downloaded again | low | reject | Extraction is renamed into place only after the checksum; a damaged copy fails loudly. |
| B8 | No test for `SCAN_REV`, quoted paths or `ALLOWED` | medium | patch | `SCAN_REV` test added (see V4); quoted paths see V2; `ALLOWED` is empty. |
| B9 | No CI concurrency group | low | reject | Only costs runner time. |
| B10 | `package-lock.json` missing | false | reject | Committed; it was left out of the review diff on purpose. |
| B11 | `cp` is not portable to Windows | false | reject | Linux only for now. |
| E2 | Address at a numeric subdomain skips the email rule | low | patch | Version exemption narrowed to `N.N.N-`, with a test. |
| E3 | gitleaks may write `null` | false | reject | It writes `[]`: the clean-repository test passes through `found.map`. |
| E4 | File changes between `lstat` and read | false | reject | Same as B3: exit 2. |
| E6 | Hunk header without a line number | false | reject | git always writes `+<line>`. |
| E9 | Empty checksum argument | false | reject | Only tests pass it, and it still fails. |
| V1 | History file names never asserted | medium | patch | Test added. |
| V2 | Quoted paths and control characters untested | low | reject | Such names are unlikely here; code unchanged. |
| V3 | Kept extensions never exercised | medium | patch | `.p12` test added; it also showed `.p12` paths printing as hidden, fixed by keeping extensions for contents only. |
| V4 | `SCAN_REV` not tested from the command line | medium | patch | Test added; tests now set or remove the variable. |
| V5 | HTTP error branch untested | low | reject | Fails loudly either way. |
| I1 | Lockfile not in diff | false | reject | Same as B10. |
| I2 | Embed test reads the debug binary, not release | false | reject | The acceptance criterion names the Rust tests; `black_box` applies to both. |
| I3 | Tests call `scan()`, not the command | medium | patch | Covered by V4; `npm run check` runs the command with the default folder. |
| I4 | No test of `npm run check` failing fast | false | reject | The steps are chained with `&&`. |
| I5 | `_bmad-output` not in the vendored list | false | reject | It is this project's writing, not vendored, so no allowance is wanted. |
| I6 | No test that vendored folders are still scanned | low | patch | One assertion per vendored folder. |
| I7 | Identity finding has no line | false | reject | It names the commit and the role. |
| I8 | `docs/private/` ignore rule not in diff | false | reject | Already in `.gitignore` at the baseline. |
| I9 | Binary files read as UTF-8 | false | reject | Same as B3. |
| I10 | Scanner errors exit 2 | false | reject | Non-zero, as S8 asks. |

### Pass 2: fresh Sonnet on the fixed branch (A adversarial, E edge cases, V verification gaps, I intent alignment)

Verdicts: high 0, medium 9, low 13, false 2, maybe-false 0.

| Finding | Claim | Verdict | Route | Evidence or action |
|---|---|---|---|---|
| A1 | Nothing runs before a push | medium | defer | True. The brief asks for a local command and CI, not a hook. Raised with the owner as an open choice. |
| A2 | Earlier steps can print source into CI logs before the scan | medium | patch | Scan is now the first step of `check`. |
| A3 | Only the scanned revision: no other refs, tags or branch names | low | reject | The intent asks for the PR's range; recorded as a limit. |
| A4 | Personal word list missing in worktrees, silently | medium | patch | Also read from the main checkout; the summary counts the words. |
| A5a | `/var/home`, WSL and dash-encoded home paths missed | medium | patch | Rules and tests added. |
| A5b | `-I/home`, `%2F`, `~name`, `/root`, relative `home/` missed | low | reject | Unlikely here; each needs its own guard. |
| A6 | Some IPv6, `ip-n-n-n-n`, `%40`, `.lan` forms missed | low | reject | Outside the patterns asked for. |
| A7 | UTF-16 files pass | medium | patch | NUL characters removed before scanning. |
| A8 | Some gitleaks path-only rules never fire | low | reject | Numbered copies are needed so gitleaks skips nothing. |
| A9 | Staged content not scanned | low | reject | Found in history once committed; recorded as a limit. |
| A10 | AGENTS.md overstates history coverage | low | reject | It describes the scanned history. |
| E1 | `diff.interHunkContext` shifts line numbers | low | patch | Flag added. |
| E2 | A Kubernetes value added to an old file, then removed, is missed | low | reject | Would need every version of every file. |
| E3 | A left-over `SCAN_REV` hides newer commits | low | patch | The summary names the revision. |
| E4 | A private path printed next to another finding | false | reject | A path matching a rule or a listed word is hidden; an unknown name cannot be matched. |
| E5 | Old Node: the script exits 0 without scanning | low | patch | Runs unless `import.meta.main === false`. |
| E6 | Cached binary not rechecked | low | reject | carried: B7b/E7. |
| E7 | UTF-16 (claim) | medium | patch | Same as A7. |
| V1 | A failing gitleaks run is never tested | medium | patch | Test added. |
| V2 | Binary-marked content in history untested | medium | patch | Test added. |
| V3 | Quoted paths untested | low | reject | carried: V2 of pass 1. |
| V4 | YAML extension not pinned by a test | low | reject | Unlikely to be met here. |
| V5 | Embed test reads the debug binary | false | reject | carried: I2. |
| I1 | The scan detects after a push rather than preventing it | medium | defer | Same as A1. |

## Design Notes

- **Rust and a TypeScript page.** One program file to install, light in the background, fits a Tauri app. The tree and diff components run in a browser.
- **Rust dependencies:** none. `include_str!` embeds the two page files.
- **No bundler yet.** `tsc` output embeds as it is. Part 4 picks a bundler for the `@pierre` components and any asset-embedding crate it then needs.
- **Node dev dependencies:** `typescript` (page and script types, page build), `@biomejs/biome` (lint and format in one), `@types/node` (scripts and tests run on Node).
- **Scanner:** gitleaks 8.30.1, downloaded from its release into `node_modules/.cache/` and checked against SHA-256 values in the repository. The gitleaks GitHub Action is not used: it wants a token.
- **Scope of the scan:** tracked and untracked-unignored files, plus every commit reachable from the scanned revision (message, author, committer, added lines, paths). That covers any PR range without passing ranges around. CI sets the revision to the PR head, so GitHub's temporary merge commit is not judged.
- gitleaks does not read commit messages, so history text is written to a temporary directory and scanned with `gitleaks dir`.
- **Release builds (nothing is released in part 1):** Rust puts source paths, including the home folder, into panic messages. A release must remap them (`--remap-path-prefix` for the home, Cargo and project folders) or be built only on CI runners, strip symbols, and have the built file scanned with the private-detail rules before publishing.

## Verification

**Commands:**
- `npm ci --ignore-scripts && npm run check` -- expected: exit 0
