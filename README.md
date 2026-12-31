# Branchpeek

See what a branch changes: the project's files on the left, a side-by-side diff on the right.

**Status:** early. You can review a branch: the file tree and side-by-side diff work, for uncommitted work and for a branch against its target. Pull requests and a desktop app are still to come. Ready-built downloads are for Linux x86_64. See the [plan](docs/plan.md).

## What it will do

- Show the whole project tree, with new, modified, moved and deleted files marked
- Compare uncommitted work, a whole branch, or a pull request with where it will merge
- Open from a [T3 Code](https://github.com/pingdotgg/t3code) button or a browser, also when the code is on another machine
- Only ever read your repository, never change it

## Install

Linux x86_64, with git installed. Elsewhere, build from source (see [Working on it](#working-on-it)). An agent can follow [docs/install-for-agents.md](docs/install-for-agents.md) instead.

**Install.** From the [releases](https://github.com/antpk/branchpeek/releases), download the `.tar.gz` and `SHA256SUMS`, then:

```sh
sha256sum -c --ignore-missing SHA256SUMS
tar -xzf branchpeek-*.tar.gz
install -Dm 755 branchpeek-*/branchpeek "$HOME/.local/bin/branchpeek"
```

**Add the T3 Code button.** Run `~/.local/bin/branchpeek button`. It prints the values for **Add Action** in a T3 Code project: the command, the Preview URL and two switches. They are the same for every project. The address is private, so keep it out of repositories. Press the button and the preview shows the thread's folder and branch.

**First click after a restart.** Nothing starts at login: the button starts the server when needed. On the first click after a restart, the preview can open before the server is up and show an error page. Press **Reload**.

**Code on another machine.** Install on the machine that holds the code. The T3 Code desktop app connected to it needs nothing more. In a plain browser, forward the port with `ssh -L 7420:127.0.0.1:7420 you@code-machine` and open the address that `~/.local/bin/branchpeek url` prints there. If you changed the port, forward that one.

**Update.** Install the new version the same way. The next command replaces the running server.

**Uninstall.** Remove the action from your projects, run `~/.local/bin/branchpeek stop`, then delete `~/.local/bin/branchpeek` and the state folder (below).

## Running it

Linux and macOS (only Linux is tested so far).

```sh
branchpeek [folder]          # open a folder and print its address
branchpeek --click [folder]  # the same, and count it as a button press
branchpeek url               # print the entrance address
branchpeek button            # print the values of the T3 Code action
branchpeek status
branchpeek stop
branchpeek serve             # run in the foreground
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

To build the program itself:

```sh
npm run build:page
cargo build --release --locked   # makes target/release/branchpeek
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
