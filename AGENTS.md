<!-- Verified 2026-12-30 against e8957c4. -->

# Branchpeek

A read-only page that shows what a branch changes. Rust for the git reader, server and `branchpeek` command; TypeScript for the browser page only. Early days: the command and local server work; the page is a placeholder.

## Rules for every part

- It never changes the repository it shows.
- It listens on this machine only (127.0.0.1), refuses requests from other sites, and only serves repositories it was asked to open.
- Public repository: made-up sample code only. No real names of machines, addresses, home folders or private projects in code, tests, screenshots or commit messages.
- One branch and one PR per part. The owner says yes to every merge.

## Public repository

- Never write real names of machines, addresses, home folders, personal emails or private projects in code, tests, plans, reviews or commit messages.
- Invent test values and build them from pieces at run time, so the test file passes its own scan (see `test/private-check.test.ts`).
- Put personal words to be caught in `docs/private/words.txt`, one per line. Git ignores it; never commit it.
- The scan covers commit messages, authors and history too: deleting a value in a later commit does not clear it.

## Pre-push hook

`.githooks/pre-push` runs the scan on what a push publishes: the history of each pushed object, remote ref names and annotated tags. Uncommitted files are not scanned.

- On: `git config --local core.hooksPath .githooks`. Off: `git config --local --unset core.hooksPath`.
- It needs `npm ci --ignore-scripts` run in the worktree you push from.
- Not covered: a worktree on a branch without `.githooks` pushes unscanned (the relative path resolves per worktree), `git push --no-verify` skips the hook, a push run from inside `.git` or with `--git-dir` from another folder does not find the relative hooks path and is unscanned, and text you write on GitHub (PR titles, descriptions, comments) is never scanned.

## Where things are

- What each part does, its branch and when it is done: `docs/plan.md`.

## Running and verifying

Use the versions in `rust-toolchain.toml` and `.node-version`.

```sh
npm ci --ignore-scripts  # install; keep install scripts off
npm run check            # everything CI runs; starts with node scripts/scan.ts
npm run build:page       # build the page; needed before cargo and npm test
npm test                 # Node tests in test/
npm run test:browser     # real-browser tests in test/browser/; needs a release build
cargo test --locked      # Rust tests in tests/
npm run types            # TypeScript type check
npm run lint             # Biome, check only
npm run format           # Biome, rewrites files
```

- On a fresh checkout, run `npm run build:page` before any cargo build, clippy or test: `src/lib.rs` embeds `page/dist/` at compile time.
- Rebuild the page after editing `page/`, or cargo embeds the old one.
- The first scan downloads gitleaks, so it needs the network.
- The browser tests run `target/release/branchpeek` as it was last built: after a change, `npm run build:page && cargo build --release --locked` first. Their first run downloads the pinned `chrome-headless-shell` (`scripts/browser.ts`); `BRANCHPEEK_BROWSER=<path>` uses another. `test/browser/devtools.ts` can also set width and colour scheme and take screenshots.

## The server and command

- When running the program yourself, set `BRANCHPEEK_STATE_DIR` to a temporary folder and `BRANCHPEEK_PORT=0`, then `branchpeek stop`. Otherwise it replaces the user's running server.
- Tests of the program do the same, with a temporary `HOME` and a cleared environment. They must never reach the real state folder.
- Every address the program prints holds the secret key: never commit or log one. Renew it by deleting `key` in the state folder and restarting.

## Conventions that differ from defaults

- `scripts/build-page.ts` bundles the page with esbuild (one binary, no install script, and it can leave out parts of the components) into `page/dist/main.js`, and the entrance's own script `page/src/open.ts` into `open.js`; `tsc` only checks types. A new page file that neither script imports must be built or copied by the build script and embedded in `src/lib.rs`, with a route in `src/server/pages.rs`.
- Grammars are the list in `page/src/highlight.ts`; only two themes are bundled. The build writes `notices.txt` from what is in the bundle and fails on a package or grammar with no licence text.
- `tm-grammars` is only there for its NOTICE: keep it at the version whose grammars match `@shikijs/langs`.
- Node runs `scripts/` and `test/` TypeScript directly: use erasable syntax only and import with the `.ts` extension.
- Pin exact dependency versions and commit `package-lock.json` and `Cargo.lock`.
- In CI, keep `contents: read`, no secrets, and pin actions to full commit SHAs; the one exception is the release job that creates the draft release, which has `contents: write` and runs no project code.
