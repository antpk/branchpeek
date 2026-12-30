- source_plan: `_bmad-output/plan-project-setup.md`
  summary: Nothing checks for secrets or private details before a push; decide on a git pre-push and commit-msg hook, and GitHub push protection.
  evidence: The scan runs only in `npm run check` and in CI, and CI on a public repository sees content after it is published.
