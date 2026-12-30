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
