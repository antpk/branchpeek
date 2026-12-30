# Branchpeek

See what a branch changes: the project's files on the left, a side-by-side diff on the right.

**Status:** early. The command and its local server work; the page only names the folder it shows. See the [plan](docs/plan.md).

## What it will do

- Show the whole project tree, with new, modified, moved and deleted files marked
- Compare uncommitted work, a whole branch, or a pull request with where it will merge
- Open from a [T3 Code](https://github.com/pingdotgg/t3code) button or a browser, also when the code is on another machine
- Only ever read your repository, never change it

## Running it

Linux and macOS (only Linux is tested so far).

```sh
branchpeek [folder]          # open a folder and print its address
branchpeek --click [folder]  # the same, and count it as a button press
branchpeek url               # print the entrance address
branchpeek status
branchpeek stop
branchpeek serve             # run in the foreground, for a service manager
branchpeek licenses          # print the licence notices of what it is made of
```

The first command starts a small server in the background, on `127.0.0.1:7420` (`--port` or `BRANCHPEEK_PORT` to change it). `--click` with no folder takes `T3CODE_WORKTREE_PATH`, else `T3CODE_PROJECT_ROOT`, else the current folder. Each folder has its own address. The entrance address is one fixed address for a button: it moves a new tab to the folder of the press that opened it, and lists the open folders when it cannot be sure. The list marks the folders just pressed, and follows a press that arrives in the next minute.

**Every address it prints is private.** The entrance address and each folder's address hold the same secret key, which lets whoever has it list and read every open folder. Do not commit it or put it in a file that is committed. To renew it, delete the `key` file in the state folder (`$BRANCHPEEK_STATE_DIR`, else `$XDG_STATE_HOME/branchpeek`, else `~/.local/state/branchpeek`), then run `branchpeek stop`.

What the key does not protect against: root and programs running as you, another user of the machine who takes the port first and imitates the page, and another user tying up connections.

Limits of the entrance, because a browser tab carries nothing that ties it to a command. A tab goes to a press it can see at once, so two presses in quick succession can send a tab to the other button's folder. For 10 seconds after a press, a new tab whose own press has not arrived goes to the earlier one: at once if no tab took it, else after a second without a newer one. The page always names the folder it shows.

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

A development build replaces a running server of another build. Give it its own state folder and port, so that it leaves your installed one alone:

```sh
export BRANCHPEEK_STATE_DIR="$(mktemp -d)" BRANCHPEEK_PORT=0
cargo run -- .
cargo run -- stop
```

## Licence

[MIT](LICENSE). The built program also holds others' code; `branchpeek licenses` prints their notices.
