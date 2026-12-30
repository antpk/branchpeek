//! The one way this library runs git.

use std::ffi::{OsStr, OsString};
use std::io::{self, ErrorKind, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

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
    /// The folder whose `index` is used instead of the repository's.
    index: Option<Arc<Scratch>>,
    /// When every process started from here has to be gone.
    deadline: Option<Instant>,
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
            index: None,
            deadline: None,
        }
    }

    /// Git for another folder, with the same deadline and nothing else.
    pub fn at(&self, dir: impl Into<PathBuf>) -> Git {
        let mut git = Git::new(dir);
        git.deadline = self.deadline;
        git
    }

    pub fn set_deadline(&mut self, deadline: Option<Instant>) {
        self.deadline = deadline;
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
        if let Some(folder) = &self.index {
            command.env("GIT_INDEX_FILE", folder.0.join("index"));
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

        if let Some(deadline) = self.deadline {
            if Instant::now() >= deadline {
                return Err(Error::Timeout);
            }
            // Its own group, so that what git starts can be killed with it.
            command.process_group(0);
        }

        let mut child = command.spawn()?;
        let output = communicate(&mut child, stdin.unwrap_or_default(), self.deadline);
        if output.is_err() {
            // The child is not reaped yet, so its id still names its group.
            if self.deadline.is_some() {
                // SAFETY: kill takes no pointers.
                unsafe { libc::kill(-(child.id() as libc::pid_t), libc::SIGKILL) };
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        let (status, stdout, stderr) = output?;
        let Some(code) = status.code() else {
            return Err(Error::Git(format!("stopped by {status}")));
        };
        Ok(Output {
            code,
            stdout,
            stderr,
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

    /// Makes later calls use the `index` in `folder`.
    pub fn use_index(&mut self, folder: Arc<Scratch>) {
        self.index = Some(folder);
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

/// Feeds `input` to the child and collects its output until it exits, or
/// fails with [`Error::Timeout`] at the deadline. All three pipes are served at
/// once: git may fill its output before it has read all of its input. On an
/// error the child is left running and unreaped.
fn communicate(
    child: &mut Child,
    mut input: &[u8],
    deadline: Option<Instant>,
) -> Result<(ExitStatus, Vec<u8>, Vec<u8>), Error> {
    // Time left in milliseconds, rounded up; -1 is for ever.
    let left = || match deadline {
        None => Ok(-1),
        Some(deadline) => match deadline.saturating_duration_since(Instant::now()) {
            Duration::ZERO => Err(Error::Timeout),
            time => Ok(i32::try_from(time.as_millis() + 1).unwrap_or(i32::MAX)),
        },
    };
    let mut stdin = child.stdin.take();
    let mut stdout = child.stdout.take();
    let mut stderr = child.stderr.take();
    let (mut out, mut err) = (Vec::new(), Vec::new());
    while stdin.is_some() || stdout.is_some() || stderr.is_some() {
        // A closed pipe is -1, which poll passes over.
        let mut fds = [
            (stdin.as_ref().map(AsRawFd::as_raw_fd), libc::POLLOUT),
            (stdout.as_ref().map(AsRawFd::as_raw_fd), libc::POLLIN),
            (stderr.as_ref().map(AsRawFd::as_raw_fd), libc::POLLIN),
        ]
        .map(|(fd, events)| libc::pollfd {
            fd: fd.unwrap_or(-1),
            events,
            revents: 0,
        });
        // SAFETY: `fds` is a live array of the length given.
        if unsafe { libc::poll(fds.as_mut_ptr(), fds.len() as libc::nfds_t, left()?) } < 0 {
            let error = io::Error::last_os_error();
            if error.kind() != ErrorKind::Interrupted {
                return Err(error.into());
            }
            continue;
        }
        if let Some(pipe) = stdin.as_mut().filter(|_| fds[0].revents != 0) {
            // A pipe that is ready takes this much without blocking.
            match pipe.write(&input[..input.len().min(libc::PIPE_BUF)]) {
                Ok(written) => input = &input[written..],
                // Git may exit without reading everything; its status tells why.
                Err(error) if error.kind() == ErrorKind::BrokenPipe => input = &[],
                Err(error) => return Err(error.into()),
            }
            if input.is_empty() {
                stdin = None;
            }
        }
        if fds[1].revents != 0 {
            read_some(&mut stdout, &mut out)?;
        }
        if fds[2].revents != 0 {
            read_some(&mut stderr, &mut err)?;
        }
    }
    if deadline.is_none() {
        return Ok((child.wait()?, out, err));
    }
    // The pipes are closed, so the exit is at most moments away.
    let mut pause = Duration::from_micros(10);
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok((status, out, err));
        }
        left()?;
        std::thread::sleep(pause);
        pause = (pause * 2).min(Duration::from_millis(5));
    }
}

/// One read of a pipe that is ready; closes it at its end.
fn read_some(pipe: &mut Option<impl Read>, into: &mut Vec<u8>) -> io::Result<()> {
    let mut buffer = [0; 64 * 1024];
    if let Some(reader) = pipe {
        match reader.read(&mut buffer)? {
            0 => *pipe = None,
            count => into.extend_from_slice(&buffer[..count]),
        }
    }
    Ok(())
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

    /// An alias makes real git start a shell that starts a `sleep`: a hang two
    /// processes deep, with more input waiting than a pipe holds.
    #[test]
    fn a_hung_git_is_killed_with_what_it_started() {
        let fixture = fixture::Fixture::new();
        let pid = fixture.path().join("pid");
        let alias = format!("alias.hang=!sleep 60 & echo $! > '{}'; wait", pid.display());
        let mut git = Git::new(fixture.path());
        let started = Instant::now();
        git.set_deadline(Some(started + Duration::from_secs(1)));
        let input = vec![0; 1 << 20];
        let result = git.output(&["-c", &alias, "hang"], Some(&input), &[]);
        assert!(matches!(result, Err(Error::Timeout)), "{result:?}");
        assert!(started.elapsed() < Duration::from_secs(10));

        let sleeper: libc::pid_t = std::fs::read_to_string(&pid)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        // It is not our child, so whoever adopted it reaps it in its own time.
        let gone = (0..500).any(|_| {
            std::thread::sleep(Duration::from_millis(10));
            // SAFETY: signal 0 only asks whether the process is there.
            unsafe { libc::kill(sleeper, 0) != 0 }
        });
        assert!(gone);
    }

    #[test]
    fn nothing_starts_after_the_deadline() {
        let fixture = fixture::Fixture::new();
        let marker = fixture.path().join("marker");
        let alias = format!("alias.mark=!touch '{}'", marker.display());
        let mut git = Git::new(fixture.path());
        git.set_deadline(Some(Instant::now()));
        let result = git.output(&["-c", &alias, "mark"], None, &[]);
        assert!(matches!(result, Err(Error::Timeout)), "{result:?}");
        assert!(!marker.exists());
    }
}
