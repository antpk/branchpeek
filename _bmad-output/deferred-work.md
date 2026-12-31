- source_plan: `_bmad-output/plan-project-setup.md`
  summary: A git pre-push hook now runs the scan (done for pre-push). Remaining: no commit-msg hook; the hook is opt-in per clone, `--no-verify` skips it, and a worktree on a branch without `.githooks` pushes unscanned.
  evidence: `.githooks/pre-push` and `test/pre-push.test.ts`. GitHub secret scanning and push protection are already on.
- source_plan: `_bmad-output/plan-git-reader.md`
  summary: A file list entry does not give the old mode or kind, so the page cannot say "mode changed".
  evidence: A mode-only change has identical versions on both sides.
- source_plan: `_bmad-output/plan-git-reader.md`
  summary: Calls to git have no timeout or cancellation; the server may want both.
  evidence: A listing waits for every git process it starts.
- source_plan: `_bmad-output/plan-git-reader.md`
  summary: The oldest supported git version is neither stated nor checked.
  evidence: The no-fetch setting `GIT_NO_LAZY_FETCH` exists only in recent git; only 2.98 and the CI image's git are used.
- source_plan: `_bmad-output/plan-git-reader.md`
  summary: Nothing tells the caller that move pairing by similarity was cut off or failed.
  evidence: Past the limits, or on a failure, the entries stay deleted and new.
- source_plan: `_bmad-output/plan-local-server.md`
  summary: Part 4, when it reads files of an open folder, must check the folder is still the one opened (deleted, or replaced by a symlink since).
  evidence: `Folders::open` canonicalizes once and nothing rechecks. Today only the path is served, so nothing is exposed yet.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: Known limit, kept on purpose. A tab that arrives more than 1 s before its own command opens the folder of the last used click, if that click was within 10 s. Possible remedy, not built: a folder page opened by following a used click could keep listening briefly and move if a newer click arrives.
  evidence: Rule 2 in `src/server/entrance.rs`. The command is written before the page is opened, so this should be rare, and the header names the branch.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: Known limit, kept on purpose. A click that no tab took (its page never loaded) is taken at once, with no settle, by a later tab that arrives before its own command. Same possible remedy.
  evidence: Rule 1 in `src/server/entrance.rs`.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: Known limit, kept on purpose. With a tab already waiting, the first click goes to it at once, even if it belongs to another button's tab, instead of listing both folders. Same possible remedy.
  evidence: Rule 1 in `src/server/entrance.rs`; the oldest entering tab claims.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: No test runs the page itself (tree, diff pane, reload, markup, bundled differ).
  evidence: Only pure modules and the two small scripts are tested; a DOM library or headless browser in the checks would be needed.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: A submodule or a sparse checkout entry can be read at a later moment than the list without `stale`.
  evidence: The stamp covers the working file only; reproduced with a submodule `update-ref` and `update-index --cacheinfo`.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: A file of millions of short lines freezes the page for seconds.
  evidence: 2,000,000 newlines: one 5.5 s task.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: A sparse checkout builds every list twice.
  evidence: A skip-worktree file counts as doubtful in `may_have_changed`.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: Requests the page gave up on still take git turns for up to 30 s.
  evidence: On a slow repository, held `j` could answer `busy`.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: Git started for a request can outlive a stopped server.
  evidence: It runs in its own process group, and the server that would kill it is gone.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: The single-letter keys cannot be turned off or changed.
  evidence: WCAG 2.1.4.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: An entrance list tab that was hidden can miss a click that opened no tab of its own.
  evidence: It drops its `listen` while hidden, and the click is forgotten after 10 s.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: Removing and re-creating `.git` under an open folder (submodule deinit, `worktree repair --relative-paths`) needs `branchpeek` run there again.
  evidence: The folder is refused as replaced.
- source_plan: `_bmad-output/plan-tree-and-diff.md`
  summary: Someone who can write inside a repository's `.git` can still point the folder at another history.
  evidence: Through `commondir` or `objects/info/alternates`, or by replacing what a `.git` link points to.
- source_plan: `_bmad-output/plan-rendered-documents.md`
  summary: A hostile SVG picture (nested `use`, `pattern`, `mask` or `marker`) can freeze the tab that draws it. Possible remedy for part 6, not built: draw SVG in a sandboxed frame.
  evidence: 1.8 KB held the page for over 15 s. Reloading then shows Code for that file (the reload guard). A check of the SVG's markup was built and removed: it could be got around, stalled the server and refused ordinary pictures. Diagram frames had their own process in one Chromium measured, not in the headless one.
- source_plan: `_bmad-output/plan-rendered-documents.md`
  summary: `server::state::tests::only_one_holds_the_lock` fails now and then.
  evidence: Seen twice in `npm run check` while building part 5; it passed on the next run. The test and its code are unchanged by part 5.
- source_plan: `_bmad-output/plan-rendered-pages.md`
  summary: HTML and PDF sides scroll each on its own, while Markdown and notebooks scroll together. Left for the owner to decide after trying it.
  evidence: Each frame scrolls inside itself; the page does not link the two.
- source_plan: `_bmad-output/plan-rendered-pages.md`
  summary: A hostile SVG picture can still freeze the tab; drawing SVG in a sandboxed frame was measured in part 6 and not built.
  evidence: A 1.1 KB nested `use` drawing stalled the page about 10 s both as `img` and inside the `/html` frame, in headless Chromium and in headless Firefox. Only Chromium with process isolation for sandboxed frames turned on kept the page responsive (0.02 s). Whether a desktop Chrome or T3 Code's browser does that by default was not checked. The same holds for a hostile HTML file in its frame; after a reload it shows as Code.
- source_plan: `_bmad-output/plan-rendered-pages.md`
  summary: The diagram frame has no visible edge, unlike the HTML, PDF and notebook frames.
  evidence: Part 5's behaviour, and its browser test asserts the frame's height. Mermaid's text labels could be written to look like a message of the page.
- source_plan: `_bmad-output/plan-rendered-pages.md`
  summary: Text in a PDF that needs character maps or a missing standard font may not be drawn.
  evidence: Left out to save 1.5 MB; the page says so above the pages where pdf.js reports it.
- source_plan: `_bmad-output/plan-t3-button.md`
  summary: Listen-and-move for a tab that arrives before its command was not built. The known limit stays (a gap over 1 s opens the folder of the last used click).
  evidence: In the T3 Code desktop app, connected remotely, three warm presses had the tab arrive 29 to 72 ms before the command started. That is far below the 1 s settle, but it is only three presses on one connection.
- source_plan: `_bmad-output/plan-t3-button.md`
  summary: The cause of the flaky `only_one_holds_the_lock` test is now known. Not fixed here.
  evidence: Other library tests start processes. Between fork and exec such a child still holds the lock test's descriptor, so the next `try_lock` sees it held. About 2 in 12 full library runs, none in 20 runs alone.
