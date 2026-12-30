- source_plan: `_bmad-output/plan-project-setup.md`
  summary: A git pre-push hook now runs the scan (done for pre-push). Remaining: no commit-msg hook; the hook is opt-in per clone, `--no-verify` skips it, and a worktree on a branch without `.githooks` pushes unscanned.
  evidence: `.githooks/pre-push` and `test/pre-push.test.ts`. GitHub secret scanning and push protection are already on.
