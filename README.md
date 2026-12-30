# Branchpeek

See what a branch changes: the project's files on the left, a side-by-side diff on the right.

**Status:** just started. There is nothing to install yet. See the [plan](docs/plan.md).

## What it will do

- Show the whole project tree, with new, modified, moved and deleted files marked
- Compare uncommitted work, a whole branch, or a pull request with where it will merge
- Open from a [T3 Code](https://github.com/pingdotgg/t3code) button or a browser, also when the code is on another machine
- Only ever read your repository, never change it

## Working on it

You need Rust (the version in `rust-toolchain.toml`) and Node (the version in `.node-version`). Node only builds the page and runs the checks.

```sh
npm ci --ignore-scripts
npm run check
```

`npm run check` runs everything CI runs. Its first step scans for secrets and private details; on first use it downloads [gitleaks](https://github.com/gitleaks/gitleaks). To run the same scan on everything you push, turn on the git hook once per clone:

```sh
git config --local core.hooksPath .githooks
```

To also catch words of your own, list them one per line in `docs/private/words.txt`, which git ignores.

## Licence

[MIT](LICENSE)
