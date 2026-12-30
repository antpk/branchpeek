- source_plan: `_bmad-output/plan-project-setup.md`
  summary: A git pre-push hook now runs the scan (done for pre-push). Remaining: no commit-msg hook; the hook is opt-in per clone, `--no-verify` skips it, and a worktree on a branch without `.githooks` pushes unscanned.
  evidence: `.githooks/pre-push` and `test/pre-push.test.ts`. GitHub secret scanning and push protection are already on.
- source_plan: `_bmad-output/plan-local-server.md`
  summary: Part 4, when it reads files of an open folder, must check the folder is still the one opened (deleted, or replaced by a symlink since).
  evidence: `Folders::open` canonicalizes once and nothing rechecks. Today only the path is served, so nothing is exposed yet.
