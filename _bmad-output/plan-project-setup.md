---
title: 'Project setup: skeleton, one check command, CI, secret and private-detail scan'
type: chore
ticket: ''
created: '2026-12-30'
status: in-review
baseline_revision: 'f687b706846ed81a88a9fd8e5ed9c9dd17f400af'
route: 'full'
route_source: 'pinned'
risk: 'medium'
review: ''
review_source: ''
lenses_ran: []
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
