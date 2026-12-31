# Installing Branchpeek: instructions for an agent

Follow the steps in order, on the machine that holds the code. Run each check before the next step. If a check fails and the fix below does not work, stop and tell the person.

## Rules

- Ask the person before you change anything in T3 Code.
- Every address Branchpeek prints holds a secret key. Never put one in a file that is committed, in an issue, a pull request, a message to others or a log you share.
- Install for the person's own user. Nothing here needs `sudo`.
- Nothing starts at login. Do not add a service or an autostart entry.

## 0. What is needed

```sh
uname -sm
git --version
curl --version | head -n 1
```

Check: the first line is `Linux x86_64`. Other systems have no download yet. If `git` or `curl` is missing, ask the person to install it.

## 1. Download and verify

```sh
V=0.1.0
N="branchpeek-$V-x86_64-unknown-linux-musl"
cd "$(mktemp -d)"
curl -fsSLO "https://github.com/antpk/branchpeek/releases/download/v$V/$N.tar.gz"
curl -fsSLO "https://github.com/antpk/branchpeek/releases/download/v$V/SHA256SUMS"
sha256sum -c --ignore-missing SHA256SUMS
```

Check: the output is `<file name>: OK`.

- `404`: the version does not exist. Look at <https://github.com/antpk/branchpeek/releases> and set `V`.
- `FAILED`: do not install. Download once more. If it fails again, stop.

## 2. Install

Run this in the same shell as step 1.

```sh
tar -xzf "$N.tar.gz"
mkdir -p "$HOME/.local/bin"
install -m 755 "$N/branchpeek" "$HOME/.local/bin/branchpeek"
"$HOME/.local/bin/branchpeek" --version
```

Check: it prints `branchpeek` and a version number.

- `tar` or `install` fails: show the person the message. Do not use `sudo`.

## 3. Try it

In the folder of any git repository:

```sh
"$HOME/.local/bin/branchpeek" . >/dev/null
"$HOME/.local/bin/branchpeek" status
printf 'url = "%s"\n' "$("$HOME/.local/bin/branchpeek" url)" | curl -s -o /dev/null -w '%{http_code}\n' -K -
```

Check: `branchpeek is running on port 7420`, then `200`.

- `cannot listen on 127.0.0.1:7420`: another program has the port. Choose another, such as 7430, and add `--port 7430` to every `branchpeek` command here, including `button`. A server that is already running keeps its port until `branchpeek stop`.
- Any other error: show the person the message.

## 4. Add the button in T3 Code

Ask the person first, and ask which projects.

```sh
"$HOME/.local/bin/branchpeek" button
```

It prints the values of one T3 Code action. They are the same for every project on this machine. The preview address is private: see the rules.

Either the person adds it (**Add Action** in the project), or you add it with T3 Code's project tools, after they agree that the address will be in this conversation. Those tools replace the whole list of actions: read the project first and keep every action it has.

| Field | Value |
|---|---|
| Name | `Branchpeek` |
| Command | the printed command |
| Preview URL | the printed address |
| Open preview automatically when this action runs | on |
| Run automatically on worktree creation | off |
| Stop this action when the thread settles | off |

Never write these into a settings file inside a repository.

Check: ask the person to press the button in a thread of that project. The preview shows the folder and branch of that thread.

- Error page on the first press after a restart: press **Reload** in the preview.
- A list of folders instead of one: choose the folder. This happens when two buttons were pressed close together.
- `command not found`: the command must hold the full path to `branchpeek`.

## Code on another machine

Install on the machine that holds the code, not on the one you look from. The T3 Code desktop app, connected to that machine, opens the address over its own connection; nothing else is needed.

Without T3 Code, forward the port and open the address that `branchpeek url` prints in a browser:

```sh
ssh -L 7420:127.0.0.1:7420 you@code-machine
```

If you chose another port in step 3, use it in place of both numbers.

Never make Branchpeek listen on the network. It only listens on `127.0.0.1`.

## Update

Repeat steps 1 and 2 with the new version. The next `branchpeek` command replaces the running server.

Check: after step 3, `status` does not say `another build`. The button stays as it is.

- It still says `another build`: run `"$HOME/.local/bin/branchpeek" stop`, then step 3 again.

## Uninstall

Ask the person, then remove the action from each T3 Code project it was added to. Then:

```sh
"$HOME/.local/bin/branchpeek" stop
rm "$HOME/.local/bin/branchpeek"
rm -r "${XDG_STATE_HOME:-$HOME/.local/state}/branchpeek"
```

Check: `ls "$HOME/.local/bin/branchpeek"` reports that there is no such file.

- `No such file or directory` from `rm`: it is already gone; carry on.
- A server still runs after the program is removed (for example `pgrep -af 'branchpeek serve'` lists one): ask the person before ending that process.
