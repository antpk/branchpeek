//! The one way this library runs git.

use std::ffi::{OsStr, OsString};
use std::io::{ErrorKind, Write};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;

use super::Error;
use super::scratch::Scratch;

/// No index refresh, no fetch, no transport, no prompt.
const ENV: [(&str, &str); 5] = [
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_ALLOW_PROTOCOL", ""),
    ("GIT_TERMINAL_PROMPT", "0"),
    ("LC_ALL", "C"),
];

const CONFIG: [(&str, &str); 5] = [
    ("core.fsmonitor", "false"),
    ("core.hooksPath", "/dev/null"),
    ("core.splitIndex", "false"),
    ("core.untrackedCache", "false"),
    ("core.safecrlf", "false"),
];

#[derive(Debug, Clone)]
pub(super) struct Git {
    dir: PathBuf,
    /// Settings that switch off the filters found by [`Git::disable_filters`].
    filters: Vec<(OsString, &'static str)>,
    /// A git folder to use instead, and the working folder that goes with it.
    git_dir: Option<(Arc<Scratch>, PathBuf)>,
}

#[derive(Debug)]
pub(super) struct Output {
    pub code: i32,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

impl Output {
    pub fn error(&self) -> Error {
        let message = String::from_utf8_lossy(&self.stderr);
        Error::Git(format!("exit {}: {}", self.code, message.trim_end()))
    }

    /// Standard output without its one final newline. Nothing else is
    /// trimmed: a path may end in spaces or newlines.
    pub fn line(mut self) -> Vec<u8> {
        if self.stdout.last() == Some(&b'\n') {
            self.stdout.pop();
        }
        self.stdout
    }
}

impl Git {
    pub fn new(dir: impl Into<PathBuf>) -> Git {
        Git {
            dir: dir.into(),
            filters: Vec::new(),
            git_dir: None,
        }
    }

    /// Runs git and returns its output, whatever the exit status.
    pub fn output<A: AsRef<OsStr>>(
        &self,
        args: &[A],
        stdin: Option<&[u8]>,
        env: &[(&str, &OsStr)],
    ) -> Result<Output, Error> {
        let mut command = Command::new("git");
        command
            .args(["--no-pager", "--literal-pathspecs", "-C"])
            .arg(&self.dir)
            .args(args);
        // The library may live in a server started from anywhere, so no
        // inherited setting says which repository, index or config to use.
        for (name, _) in std::env::vars_os() {
            if name.as_bytes().starts_with(b"GIT_") && name != "GIT_EXEC_PATH" {
                command.env_remove(name);
            }
        }
        command.env_remove("SSH_ASKPASS");
        command.envs(ENV);
        if let Some((git_dir, root)) = &self.git_dir {
            command.env("GIT_DIR", &git_dir.0);
            command.env("GIT_WORK_TREE", root);
        }
        let config = CONFIG
            .iter()
            .map(|&(key, value)| (OsStr::new(key), value))
            .chain(
                self.filters
                    .iter()
                    .map(|(key, value)| (key.as_os_str(), *value)),
            );
        let mut count = 0;
        for (key, value) in config {
            command.env(format!("GIT_CONFIG_KEY_{count}"), key);
            command.env(format!("GIT_CONFIG_VALUE_{count}"), value);
            count += 1;
        }
        command.env("GIT_CONFIG_COUNT", count.to_string());
        command.envs(env.iter().copied());
        command
            .stdin(if stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = command.spawn()?;
        let pipe = child.stdin.take();
        // Written from a thread: git may fill its output before it has read
        // all of its input.
        let (output, written) = std::thread::scope(|scope| {
            let writer = stdin
                .zip(pipe)
                .map(|(bytes, mut pipe)| scope.spawn(move || pipe.write_all(bytes)));
            let output = child.wait_with_output();
            let written = writer.map(|thread| thread.join().expect("writing does not panic"));
            (output, written)
        });
        let output = output?;
        // Git may exit without reading everything; its status tells why.
        if let Some(Err(error)) = written
            && error.kind() != ErrorKind::BrokenPipe
        {
            return Err(error.into());
        }
        let Some(code) = output.status.code() else {
            return Err(Error::Git(format!("stopped by {}", output.status)));
        };
        Ok(Output {
            code,
            stdout: output.stdout,
            stderr: output.stderr,
        })
    }

    /// Runs git where only exit status 0 is an answer.
    pub fn run<A: AsRef<OsStr>>(&self, args: &[A]) -> Result<Output, Error> {
        let output = self.output(args, None, &[])?;
        if output.code == 0 {
            Ok(output)
        } else {
            Err(output.error())
        }
    }

    /// Makes later calls use `git_dir` for the working folder `root`.
    pub fn use_git_dir(&mut self, git_dir: Arc<Scratch>, root: &Path) {
        self.git_dir = Some((git_dir, root.to_owned()));
    }

    /// Finds every filter in any config and switches it off for later calls,
    /// so that no setting makes git run a program.
    pub fn disable_filters(&mut self) -> Result<(), Error> {
        let names = self.run(&["config", "--list", "--name-only", "-z"])?.stdout;
        let mut filters: Vec<&[u8]> = names
            .split(|&byte| byte == 0)
            .filter_map(|key| {
                let rest = key.strip_prefix(b"filter.")?;
                // The name may hold dots; the variable after it cannot.
                let dot = rest.iter().rposition(|&byte| byte == b'.')?;
                let variable = &rest[dot + 1..];
                [&b"clean"[..], b"smudge", b"process", b"required"]
                    .contains(&variable)
                    .then_some(&rest[..dot])
            })
            .collect();
        filters.sort_unstable();
        filters.dedup();
        self.filters = filters
            .into_iter()
            .flat_map(|name| {
                [
                    ("clean", ""),
                    ("smudge", ""),
                    ("process", ""),
                    ("required", "false"),
                ]
                .map(|(variable, value)| {
                    let key = [b"filter.", name, b".", variable.as_bytes()].concat();
                    (OsString::from_vec(key), value)
                })
            })
            .collect();
        Ok(())
    }
}

#[cfg(test)]
#[path = "../../tests/git/fixture.rs"]
mod fixture;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filters_are_off_and_large_input_does_not_block() {
        let fixture = fixture::Fixture::new();
        let marker = fixture.path().join("marker");
        let command = format!("touch '{}'; cat", marker.display());
        let names: [&[u8]; 3] = [b"plain", b"a.b=c", b"\xff x"];
        let mut attributes = Vec::new();
        for (index, name) in names.iter().enumerate() {
            let key = [b"filter.", *name, b".clean"].concat();
            fixture.git(&[
                OsStr::new("config"),
                OsStr::from_bytes(&key),
                OsStr::new(&command),
            ]);
            // Attribute values cannot hold spaces.
            if !name.contains(&b' ') {
                attributes.extend([format!("f{index} filter=").as_bytes(), name, b"\n"].concat());
            }
        }
        fixture.write(".gitattributes", &attributes);
        fixture.git(&["config", "filter.plain.required", "true"]);

        let mut git = Git::new(fixture.path());
        git.disable_filters().unwrap();
        // The settings of whoever runs the tests may add filters of their own.
        for name in names {
            let key = [b"filter.", name, b".clean"].concat();
            assert!(git.filters.iter().any(|(k, _)| k.as_bytes() == key));
        }

        // `cat-file --batch-check` answers each line, so both pipes fill.
        let input = b"missing\n".repeat(100_000);
        let output = git
            .output(&["cat-file", "--batch-check"], Some(&input), &[])
            .unwrap();
        assert_eq!(output.code, 0);
        assert!(output.stdout.len() > input.len());

        for index in 0..2 {
            let path = format!("--path=f{index}");
            let output = git
                .output(&["hash-object", &path, "--stdin"], Some(b"x\n"), &[])
                .unwrap();
            assert_eq!(output.code, 0);
        }
        assert!(!marker.exists());
    }
}
