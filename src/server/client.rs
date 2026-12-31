//! The command's side of the control protocol: finds the server, starts one in
//! the background, replaces one of another build. Unix only.

use std::collections::BTreeSet;
use std::fs::{self, OpenOptions};
use std::io::{self, ErrorKind, Read, Seek, SeekFrom, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::OpenOptionsExt;
use std::os::unix::io::AsRawFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use super::state::{self, StateDir};

/// The port of a server when none is asked for.
pub const DEFAULT_PORT: u16 = 7420;

/// How long anything here may take in all.
const DEADLINE: Duration = Duration::from_secs(15);
/// The time for one control request to be sent, and for each read of its reply.
const REPLY_TIME: Duration = Duration::from_secs(5);
const POLL: Duration = Duration::from_millis(10);
/// The pause before another server is started, after one has ended.
const RESTART_PAUSE: Duration = Duration::from_millis(100);
/// How many failed starts are too many: a stopping server can hold the port for
/// a moment, but not for this long.
const MAX_FAILURES: u32 = 5;
/// How many servers of other builds are stopped before giving up.
const MAX_REPLACED: u32 = 3;

/// The running server, as `hello` describes it.
pub struct Server {
    identity: String,
    pub port: u16,
    key: String,
}

/// The fields after `ok`, or the message after `err`.
type Reply = Result<Vec<Vec<u8>>, String>;

pub struct Client {
    state: StateDir,
    identity: String,
    /// The port that was asked for, if one was.
    port: Option<u16>,
}

/// What is left to do after stopping servers of other builds.
#[derive(Default)]
struct Replacement {
    stopped: u32,
    /// The port of the last one stopped, so that open tabs keep working.
    port: Option<u16>,
    folders: BTreeSet<Vec<u8>>,
    reopened: usize,
    reported: bool,
}

impl Client {
    /// `port` is the one asked for; 0 picks a free one.
    pub fn new(port: Option<u16>) -> io::Result<Self> {
        Ok(Self {
            state: StateDir::prepare(state::locate(|name| std::env::var_os(name))?)?,
            identity: state::program_identity()?,
            port,
        })
    }

    /// Opens a folder, given by its canonical path, and returns its address.
    pub fn open(&self, folder: &Path, click: bool) -> io::Result<String> {
        let verb: &[u8] = if click { b"click" } else { b"open" };
        self.with_server(|_| {
            match self.send(&[verb, folder.as_os_str().as_bytes()]) {
                Ok(reply) => Some(reply?.and_then(one_text).map_err(io::Error::other)),
                // The server may have done it, so asking again could count one
                // click twice.
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                    Some(Err(io::Error::new(
                        ErrorKind::TimedOut,
                        "the server did not answer in time",
                    )))
                }
                Err(_) => None,
            }
        })
    }

    /// The entrance address.
    pub fn url(&self) -> io::Result<String> {
        self.with_server(|server| {
            Some(Ok(format!(
                "http://127.0.0.1:{}/{}/open",
                server.port, server.key
            )))
        })
    }

    /// The running server of any build. Starts nothing.
    pub fn running(&self) -> io::Result<Option<Server>> {
        let deadline = Instant::now() + DEADLINE;
        loop {
            match self.send(&[b"hello"]) {
                Err(e) if not_listening(&e) => return Ok(None),
                Ok(Some(Ok(fields))) => {
                    if let Some(server) = server(fields) {
                        return Ok(Some(server));
                    }
                }
                _ => {}
            }
            pause(deadline)?;
        }
    }

    /// Whether the server is this very build.
    pub fn same_build(&self, server: &Server) -> bool {
        server.identity == self.identity
    }

    /// Says so if the server is not on the port that was asked for.
    pub fn check_port(&self, server: &Server) {
        if let Some(port) = self.port.filter(|&port| port != 0 && port != server.port) {
            eprintln!(
                "branchpeek: the server is already running on port {}, not {port}; \
                 `branchpeek stop` first to change it",
                server.port
            );
        }
    }

    /// Stops the server, if one runs, and waits until it is gone.
    pub fn stop(&self) -> io::Result<bool> {
        let deadline = Instant::now() + DEADLINE;
        loop {
            match self.send(&[b"stop", b""]) {
                Err(e) if not_listening(&e) => return Ok(false),
                Ok(Some(Ok(_))) => break,
                Ok(Some(Err(message))) => return Err(io::Error::other(message)),
                _ => {}
            }
            pause(deadline)?;
        }
        // Its lock is free once the process has ended.
        while self.state.try_lock()?.is_none() {
            pause(deadline)?;
        }
        Ok(true)
    }

    /// Asks a server of this build, starting or replacing one as needed. `ask`
    /// returns `None` if the server went away, to have it all tried again.
    fn with_server<T>(
        &self,
        mut ask: impl FnMut(&Server) -> Option<io::Result<T>>,
    ) -> io::Result<T> {
        let deadline = Instant::now() + DEADLINE;
        let mut starter = Starter::default();
        let mut replacement = Replacement::default();
        loop {
            match self.send(&[b"hello"]) {
                Ok(Some(Ok(fields))) => match server(fields) {
                    Some(server) if !self.same_build(&server) => {
                        self.replace(&server, &mut replacement)?;
                    }
                    Some(server) => {
                        if self.reopen(&mut replacement)
                            && let Some(answer) = ask(&server)
                        {
                            self.check_port(&server);
                            return answer;
                        }
                    }
                    None => {}
                },
                _ => starter.step(self, self.port.or(replacement.port))?,
            }
            pause(deadline).map_err(|e| starter.explain(self, e))?;
        }
    }

    /// Stops a server of another build, keeping the list of its folders.
    fn replace(&self, server: &Server, replacement: &mut Replacement) -> io::Result<()> {
        if replacement.stopped >= MAX_REPLACED {
            return Err(io::Error::other(
                "a server of another build keeps coming back; \
                 is another copy of branchpeek in use?",
            ));
        }
        let Ok(Some(Ok(folders))) = self.send(&[b"list"]) else {
            return Ok(());
        };
        replacement.folders.extend(folders);
        let stop = self.send(&[b"stop", server.identity.as_bytes()]);
        if let Ok(Some(Ok(_))) = stop {
            replacement.stopped += 1;
            replacement.port = Some(server.port);
        }
        Ok(())
    }

    /// Opens the folders of a replaced server again. False if the server went
    /// away before all were.
    fn reopen(&self, replacement: &mut Replacement) -> bool {
        while let Some(folder) = replacement.folders.first() {
            match self.send(&[b"open", folder]) {
                Ok(Some(reply)) => replacement.reopened += usize::from(reply.is_ok()),
                _ => return false,
            }
            replacement.folders.pop_first();
        }
        if replacement.stopped > 0 && !replacement.reported {
            replacement.reported = true;
            eprintln!(
                "branchpeek: replaced the server of another build (folders reopened: {})",
                replacement.reopened
            );
        }
        true
    }

    /// One request. `Ok(None)` if the server closed without a whole reply.
    fn send(&self, fields: &[&[u8]]) -> io::Result<Option<Reply>> {
        let mut stream = UnixStream::connect(self.state.socket_path())?;
        stream.set_read_timeout(Some(REPLY_TIME))?;
        stream.set_write_timeout(Some(REPLY_TIME))?;
        stream.write_all(&fields.join(&0))?;
        stream.shutdown(Shutdown::Write)?;
        let mut reply = Vec::new();
        stream.read_to_end(&mut reply)?;
        let mut fields = reply.split(|&b| b == 0).map(<[u8]>::to_vec);
        Ok(match fields.next().as_deref() {
            Some(b"ok") => Some(Ok(fields.collect())),
            Some(b"err") => Some(Err(String::from_utf8_lossy(
                &fields.next().unwrap_or_default(),
            )
            .into_owned())),
            _ => None,
        })
    }
}

/// Starts `serve` in the background, again if it has to.
#[derive(Default)]
struct Starter {
    child: Option<Child>,
    not_before: Option<Instant>,
    failures: u32,
    /// The length of the log when the last server was started, if one was.
    logged: Option<u64>,
}

impl Starter {
    /// Called while no server answers.
    fn step(&mut self, client: &Client, port: Option<u16>) -> io::Result<()> {
        if let Some(child) = &mut self.child {
            let Some(status) = child.try_wait()? else {
                return Ok(());
            };
            self.child = None;
            self.not_before = Some(Instant::now() + RESTART_PAUSE);
            // 3: another holds the lock, so it is the one to wait for. 0:
            // someone stopped ours.
            if !matches!(status.code(), Some(0 | 3)) {
                self.failures += 1;
                if self.failures >= MAX_FAILURES {
                    let error = io::Error::other(format!("it ended with {status}"));
                    return Err(self.explain(client, error));
                }
            }
        } else if self.not_before.is_none_or(|time| Instant::now() >= time) {
            self.spawn(client, port.unwrap_or(DEFAULT_PORT))?;
        }
        Ok(())
    }

    fn spawn(&mut self, client: &Client, port: u16) -> io::Result<()> {
        let log = OpenOptions::new()
            .append(true)
            .create(true)
            .mode(0o600)
            .open(client.state.log_path())?;
        self.logged = Some(log.metadata()?.len());
        // Takes the lock and binds the port before the server starts, so
        // that a connection arriving first waits in the queue instead of
        // being refused. When either is not possible, starts as before.
        let handed = match client.state.try_lock()? {
            Some(lock) => match TcpListener::bind((Ipv4Addr::LOCALHOST, port)) {
                Ok(web) => Some((lock, web)),
                // The port is taken: the server says so, as it always has.
                Err(_) => None,
            },
            None => None,
        };
        let mut command = Command::new(std::env::current_exe()?);
        command
            .args(["serve", "--port", &port.to_string()])
            .current_dir("/")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(log);
        for (name, _) in std::env::vars_os() {
            if name.as_bytes().starts_with(b"GIT_") {
                command.env_remove(name);
            }
        }
        // The two descriptors to hand over, when both are high enough: the
        // server's own three belong to it.
        let handover = handed
            .as_ref()
            .map(|(lock, web)| (lock.as_raw_fd(), web.as_raw_fd()))
            .filter(|(lock, web)| *lock >= 3 && *web >= 3);
        match handover {
            Some((lock, web)) => {
                command.env("BRANCHPEEK_HANDOVER", format!("{lock},{web}"));
            }
            None => {
                command.env_remove("BRANCHPEEK_HANDOVER");
            }
        }
        let limit = descriptor_limit();
        // SAFETY: `setsid` and `fcntl` are safe to call between fork and exec,
        // and reading the error number allocates nothing.
        unsafe {
            command.pre_exec(move || {
                if libc::setsid() == -1 {
                    return Err(io::Error::last_os_error());
                }
                // Nothing of the starter's stays open in the server, or a pipe
                // of its would never end. Marked rather than closed, so that
                // std can still report a failed exec. Most are not open.
                for descriptor in 3..limit {
                    libc::fcntl(descriptor, libc::F_SETFD, libc::FD_CLOEXEC);
                }
                // The two handed over stay open; nothing else may keep them.
                if let Some((lock, web)) = handover {
                    for descriptor in [lock, web] {
                        libc::fcntl(descriptor, libc::F_SETFD, 0);
                    }
                }
                Ok(())
            });
        }
        self.child = Some(command.spawn()?);
        // Only the server holds them now. If it fails, the kernel closes
        // the socket and any queued connection is reset; nobody hangs.
        drop(handed);
        Ok(())
    }

    /// Adds what the server wrote since it was started to why it failed.
    fn explain(&self, client: &Client, error: io::Error) -> io::Error {
        let Some(logged) = self.logged else {
            return error;
        };
        let mut said = Vec::new();
        if let Ok(mut log) = fs::File::open(client.state.log_path())
            && log.seek(SeekFrom::Start(logged)).is_ok()
        {
            // What was read before an error is still worth showing.
            let _ = log.take(4096).read_to_end(&mut said);
        }
        let said = String::from_utf8_lossy(&said);
        // The command adds its own name to the message.
        let said = said.trim().trim_start_matches("branchpeek: ");
        let why = if said.is_empty() {
            error.to_string()
        } else {
            said.to_owned()
        };
        io::Error::new(error.kind(), format!("the server did not start: {why}"))
    }
}

/// One past the highest descriptor to expect, at most 65536.
fn descriptor_limit() -> libc::c_int {
    const CAP: libc::c_int = 65536;
    let mut limit = libc::rlimit {
        rlim_cur: 0,
        rlim_max: 0,
    };
    // SAFETY: the pointer is to a whole `rlimit` that lives through the call.
    if unsafe { libc::getrlimit(libc::RLIMIT_NOFILE, &mut limit) } != 0 {
        return CAP;
    }
    libc::c_int::try_from(limit.rlim_cur).map_or(CAP, |limit| limit.min(CAP))
}

/// The reply to `hello`.
fn server(fields: Vec<Vec<u8>>) -> Option<Server> {
    let [identity, port, key] = <[Vec<u8>; 3]>::try_from(fields).ok()?;
    Some(Server {
        identity: String::from_utf8(identity).ok()?,
        port: String::from_utf8(port).ok()?.parse().ok()?,
        key: String::from_utf8(key).ok()?,
    })
}

fn one_text(fields: Vec<Vec<u8>>) -> Result<String, String> {
    fields
        .into_iter()
        .next()
        .and_then(|field| String::from_utf8(field).ok())
        .ok_or_else(|| "the server's reply was not understood".to_owned())
}

/// Whether a failure to connect means that no server is there.
fn not_listening(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        ErrorKind::NotFound | ErrorKind::ConnectionRefused
    )
}

fn pause(deadline: Instant) -> io::Result<()> {
    if Instant::now() >= deadline {
        return Err(io::Error::new(
            ErrorKind::TimedOut,
            "the server did not answer in time",
        ));
    }
    thread::sleep(POLL);
    Ok(())
}
