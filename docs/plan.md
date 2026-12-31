# Branchpeek plan

A read-only page that shows what a branch changes: file tree on the left, side-by-side diff on the right.

Status: agreed on 30 December 2026.

## Decided

- All files in the tree by default, with a "Changes only" switch.
- New, modified, moved and deleted files are marked in the tree.
- Three comparisons: Uncommitted, Branch → target (committed and uncommitted work), and PR.
- Runs on the machine that holds the code. Opens from a T3 Code project action, or in a browser.
- A desktop app comes last: a thin window around the same page.
- Licence: MIT.
- Rust for the git reader, the local server and the `branchpeek` command. TypeScript for the page only: the tree and diff components run in a browser.
- The page is built first and embedded in the program. A user installs one file and needs no Node, it is light while running in the background, and it fits Tauri for the desktop app.
- Uses the ready-made `@pierre/trees` and `@pierre/diffs` components (Apache 2.0).
- Planning and reviews use the BMad Method.
- Not included: comments, AI, committing, an inbox.

## Rules for every part

- It never changes the repository it shows.
- It listens on this machine only (127.0.0.1), refuses requests from other sites, and only serves repositories it was asked to open.
- Public repository: made-up sample code only. No real names of machines, addresses, home folders or private projects in code, tests, screenshots or commit messages.
- One branch and one PR per part. The owner says yes to every merge.

## Parts

| # | Branch | What it does | Done when |
|---|---|---|---|
| 1 | `project-setup` | Project skeleton, checks on every PR, a scan for secrets and private details | Checks pass on an empty app, and a planted fake secret is caught |
| 2 | `git-reader` | Reads the file list, changes and both versions of a file for Uncommitted and Branch → target | Tests cover new, modified, moved, deleted, untracked, binary and very large files |
| 3 | `local-server` | The `branchpeek` command and the local page server, with the safety rules above | A second launch reuses the running server, two branches can be open at once without mixing, and requests from other sites are refused |
| 4 | `tree-and-diff` | The page: tree, "Changes only" switch, side-by-side diff, comparison buttons | The owner can review a real branch with it |
| 5 | `rendered-documents` | A Code / Rendered switch (Code is the default), old and new side by side, for Markdown (with project pictures and Mermaid diagrams), SVG and images, and CSV as a table | The owner can read a changed document, picture and table as they will look |
| 6 | `rendered-pages` | The same switch for HTML, PDF and Jupyter notebooks. Scripts from the reviewed files never run, and nothing loads from the internet | Each shows old and new, and a test file with a script and an outside link runs and loads nothing |
| 6b | `rendered-extras` | In the Rendered view, a small safe set of HTML inside Markdown is drawn, and the old and new side of an HTML page or PDF scroll together | A README with a logo and a centred heading looks as meant, anything outside the set stays visible as text, and moving one side moves the other |
| 7 | `t3-button` | The T3 Code action, including when the code is on another machine; ready-built downloads and install guides (below) | From a second machine, one click opens the right branch: never an error page, never the previous branch |
| 8 | `pr-view` | Finds the branch's PR through `gh` and compares it with its target | A PR shows the same files as GitHub |
| 9 | `desktop-app` | The same page in its own window, connecting over SSH when the code is elsewhere | It opens a branch from a second machine |

Rendered view (parts 5 and 6) does not highlight changes for now.

Part 7 also delivers:

- Ready-built downloads: GitHub builds them for each release. Linux first; macOS once it has been tried on a real Mac.
- An install section in the README for people: install, add the T3 Code button, start at login, update, uninstall, and use when the code is on another machine.
- `docs/install-for-agents.md`: exact commands, a check after each step, and what to do when one fails. The agent asks before changing T3 Code settings or what starts at login, and never publishes the button's address, because it holds the private key.
- Proof: a fresh agent installs it on a clean Linux setup using only that guide.

Parts 2 and 3 can run side by side after part 1. Part 4 needs both.

## Proven so far

A throwaway test showed that a T3 Code action on one machine opens its page on another, inside T3 Code's own browser.

It also showed two timing problems, because T3 Code opens the page as soon as the command starts:

1. **First click: error page.** The server was not ready yet. A reload fixed it.
2. **Second click: old information.** The page loaded before the running server was told about the new click, so it could show the wrong branch.

What part 3 built for them, tested with made-up clicks and not yet with T3 Code: the server stays in the background, and the fixed address is an entrance that sends a new tab to the folder of its press, or lists the open folders when unsure. Since part 4 the entrance is a small page whose script asks where to go, so only a tab that runs it counts.

## Notes for later parts

- Part 4: repository and branch go on the page and in the tab title, beside the folder. The page's content security policy may need widening for the tree and diff components.
- Part 7: the action runs `branchpeek --click` and opens the address from `branchpeek url`, which is private and must not be committed.
- Part 7: a first press with no server running still gets an error page; starting at login fixes it.
- Part 7: T3 Code may stop a terminal's child processes when a thread settles, and the server's own session may not be enough to survive that. Starting at login avoids it.
- Part 7: from reading T3 Code's source (not run): the desktop app reaches `127.0.0.1` on the code machine with the address unchanged, and opens a new tab on every run without retrying. The web app on a second machine may use the machine's network address instead, which the server refuses.
