//! End-to-end tests of the program: the command, the server it starts and the
//! pages it serves. Each test has its own `HOME` and state folder, so none can
//! reach the user's server, and stops whatever it started. Names such as E1, S1
//! and R1 are the scenarios of the plan. The E tests print how long each took.

#![cfg(unix)]

#[path = "git/fixture.rs"]
mod fixture;

use branchpeek::server::state::{ServerLock, StateDir};

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::net::{Ipv4Addr, Shutdown, TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::io::AsRawFd;
use std::os::unix::net::UnixStream;
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const BINARY: &str = env!("CARGO_BIN_EXE_branchpeek");
/// The longest any one step may take before the test fails.
const PATIENCE: Duration = Duration::from_secs(20);
const POLL: Duration = Duration::from_millis(5);

/// A temporary home and state folder, removed, with its servers, when dropped.
struct Sandbox {
    root: PathBuf,
    /// `BRANCHPEEK_ENTRANCE_MS`: settle, lookback, wait.
    timing: String,
}

impl Sandbox {
    fn new() -> Self {
        static COUNT: AtomicUsize = AtomicUsize::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .subsec_nanos();
        // Short, because the control socket's path has a small limit.
        let root = std::env::temp_dir().join(format!(
            "bpt-{}-{}-{nanos:x}",
            std::process::id(),
            COUNT.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        fs::create_dir(root.join("home")).unwrap();
        Self {
            root,
            timing: "300,10000,5000".into(),
        }
    }

    fn with_timing(settle: u64, wait: u64) -> Self {
        let mut sandbox = Self::new();
        sandbox.timing = format!("{settle},10000,{wait}");
        sandbox
    }

    fn state(&self) -> PathBuf {
        self.root.join("s")
    }

    /// A made-up folder to open, holding a new repository.
    fn folder(&self, name: &str) -> PathBuf {
        let path = self.root.join(name);
        fs::create_dir_all(&path).unwrap();
        fixture::init(&path);
        path
    }

    fn command_of(&self, program: &Path) -> Command {
        let mut command = Command::new(program);
        command
            .env_clear()
            // Where the server finds git.
            .env("PATH", std::env::var_os("PATH").unwrap_or_default())
            .env("HOME", self.root.join("home"))
            .env("BRANCHPEEK_STATE_DIR", self.state())
            .env("BRANCHPEEK_PORT", "0")
            .env("BRANCHPEEK_ENTRANCE_MS", &self.timing)
            .current_dir(&self.root)
            .stdin(Stdio::null());
        command
    }

    fn command(&self) -> Command {
        self.command_of(Path::new(BINARY))
    }

    fn run(&self, args: &[&str]) -> Ran {
        let mut command = self.command();
        command.args(args);
        finish(command)
    }

    /// Opens a folder and returns its address.
    fn open(&self, folder: &Path) -> Address {
        let mut command = self.command();
        command.arg(folder);
        Address::parse(&finish(command).success())
    }

    fn click(&self, folder: &Path) -> Address {
        let mut command = self.command();
        command.arg("--click").arg(folder);
        Address::parse(&finish(command).success())
    }

    fn entrance(&self) -> Address {
        Address::parse(&self.run(&["url"]).success())
    }

    /// What the entrance's script asks; only these requests are tabs to it.
    fn enter(&self) -> Address {
        let entrance = self.entrance();
        Address {
            path: format!("{}/enter", entrance.path.strip_suffix("/open").unwrap()),
            ..entrance
        }
    }

    /// A copy with another modification time: another build. Copied by other
    /// programs, as a file this process had open for writing may refuse to run.
    fn other_build(&self) -> PathBuf {
        let copy = self.root.join("branchpeek-copy");
        let did = |command: &mut Command| assert!(command.status().unwrap().success());
        did(Command::new("cp").arg(BINARY).arg(&copy));
        did(Command::new("touch")
            .args(["-t", "200001010000"])
            .arg(&copy));
        copy
    }

    /// Sends a control request and returns the reply. An unfinished one keeps
    /// its write side open.
    fn control(&self, request: &[u8], finished: bool) -> Vec<u8> {
        let mut stream = UnixStream::connect(self.state().join("server.sock")).unwrap();
        stream.set_read_timeout(Some(PATIENCE)).unwrap();
        stream.set_write_timeout(Some(PATIENCE)).unwrap();
        // The server may refuse and close before it has read everything.
        let _ = stream.write_all(request);
        if finished {
            let _ = stream.shutdown(Shutdown::Write);
        }
        let mut reply = Vec::new();
        match stream.read_to_end(&mut reply) {
            Err(e) if e.kind() != ErrorKind::ConnectionReset => panic!("reading a reply: {e}"),
            _ => reply,
        }
    }

    /// The processes serving this state folder, found without asking them.
    fn servers(&self) -> Vec<u32> {
        if cfg!(target_os = "linux") {
            let wanted = format!("BRANCHPEEK_STATE_DIR={}", self.state().display());
            let serves = |pid: u32| {
                let read = |file| fs::read(format!("/proc/{pid}/{file}")).unwrap_or_default();
                read("cmdline").split(|&b| b == 0).nth(1) == Some(b"serve")
                    && read("environ")
                        .split(|&b| b == 0)
                        .any(|entry| entry == wanted.as_bytes())
            };
            fs::read_dir("/proc")
                .unwrap()
                .filter_map(|entry| entry.ok()?.file_name().to_str()?.parse().ok())
                .filter(|&pid| serves(pid))
                .collect()
        } else {
            // The server holds the lock file open for as long as it lives.
            let output = Command::new("lsof")
                .arg("-t")
                .arg(self.state().join("server.lock"))
                .output();
            output.map_or_else(
                |_| Vec::new(),
                |output| {
                    String::from_utf8_lossy(&output.stdout)
                        .split_whitespace()
                        .filter_map(|pid| pid.parse().ok())
                        .collect()
                },
            )
        }
    }

    fn server(&self) -> u32 {
        let servers = self.servers();
        assert_eq!(servers.len(), 1, "servers: {servers:?}");
        servers[0]
    }

    /// Opens this many tabs. The first is held before the others are sent, as
    /// the server's threads may take up later ones in any order.
    fn held(&self, count: usize, open: impl Fn() -> TcpStream) -> Vec<TcpStream> {
        let mut tabs = vec![open()];
        self.wait_for_waiting(1);
        tabs.extend((1..count).map(|_| open()));
        self.wait_for_waiting(count);
        tabs
    }

    /// Waits until this many tabs are held by the entrance.
    ///
    /// On Linux a connection's thread sleeps on a futex only once the entrance
    /// holds it (the two threads that accept connections sleep in `accept`),
    /// so those threads are counted. Elsewhere there is nothing to look at, and
    /// this can only allow some time.
    fn wait_for_waiting(&self, tabs: usize) {
        if !cfg!(target_os = "linux") {
            thread::sleep(Duration::from_millis(500));
            return;
        }
        let tasks = format!("/proc/{}/task", self.server());
        wait_until(&format!("{tabs} waiting tabs"), || {
            let waiting = fs::read_dir(&tasks)
                .unwrap()
                .filter_map(|task| fs::read_to_string(task.ok()?.path().join("wchan")).ok())
                .filter(|wchan| wchan.contains("futex"))
                .count();
            waiting == tabs
        });
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        // Asked first, then killed: a server may be hung or still starting.
        if let Ok(mut child) = self
            .command()
            .arg("stop")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            let deadline = Instant::now() + Duration::from_secs(5);
            while matches!(child.try_wait(), Ok(None)) && Instant::now() < deadline {
                thread::sleep(POLL);
            }
            let _ = child.kill();
            let _ = child.wait();
        }
        for pid in self.servers() {
            kill(pid);
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

/// A child that is killed if the test ends before it does.
struct Guarded(Child);

impl Drop for Guarded {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Ran {
    status: ExitStatus,
    out: String,
    err: String,
}

impl Ran {
    fn success(self) -> String {
        assert!(self.status.success(), "{}: {}", self.status, self.err);
        self.out
    }
}

/// Runs a command to its end, reading its output through pipes until they
/// close. A server that kept one open would make this fail.
fn finish(mut command: Command) -> Ran {
    let mut child = Guarded(
        command
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("run the program"),
    );
    let out = read_apart(child.0.stdout.take().unwrap());
    let err = read_apart(child.0.stderr.take().unwrap());
    let out = out.recv_timeout(PATIENCE).expect("stdout was not closed");
    let err = err.recv_timeout(PATIENCE).expect("stderr was not closed");
    let status = exit_of(&mut child.0);
    Ran { status, out, err }
}

fn read_apart(mut from: impl Read + Send + 'static) -> mpsc::Receiver<String> {
    let (send, receive) = mpsc::channel();
    thread::spawn(move || {
        let mut text = Vec::new();
        let _ = from.read_to_end(&mut text);
        let _ = send.send(String::from_utf8_lossy(&text).into_owned());
    });
    receive
}

fn exit_of(child: &mut Child) -> ExitStatus {
    let mut status = None;
    wait_until("a command to end", || {
        status = child.try_wait().unwrap();
        status.is_some()
    });
    status.unwrap()
}

fn wait_until(what: &str, mut done: impl FnMut() -> bool) {
    let deadline = Instant::now() + PATIENCE;
    while !done() {
        assert!(Instant::now() < deadline, "gave up waiting for {what}");
        thread::sleep(POLL);
    }
}

fn kill(pid: u32) {
    let _ = Command::new("kill")
        .args(["-9", &pid.to_string()])
        .stderr(Stdio::null())
        .status();
}

/// An address the command printed.
#[derive(Debug, PartialEq, Eq)]
struct Address {
    port: u16,
    path: String,
}

impl Address {
    fn parse(printed: &str) -> Self {
        let rest = printed
            .trim_end()
            .strip_prefix("http://127.0.0.1:")
            .unwrap_or_else(|| panic!("not an address: {printed:?}"));
        let (port, path) = rest.split_at(rest.find('/').unwrap());
        Self {
            port: port.parse().unwrap(),
            path: path.to_owned(),
        }
    }

    fn key(&self) -> &str {
        self.path.split('/').nth(1).unwrap()
    }

    fn get(&self) -> Reply {
        get(self.port, &self.path)
    }

    /// The start of the facts: the folder they are of.
    fn facts(&self) -> String {
        let reply = self.data("facts");
        assert_eq!(reply.status, 200, "{}", reply.body);
        reply.body.split_once(",\"root\"").unwrap().0.to_owned()
    }

    /// The folder's data of this name.
    fn data(&self, name: &str) -> Reply {
        let reply = get(self.port, &format!("{}{name}", self.path));
        assert!(
            reply
                .head
                .lines()
                .any(|line| line == "Content-Type: application/json"),
            "{}",
            reply.head
        );
        reply
    }
}

fn facts_of(folder: &Path) -> String {
    format!("{{\"folder\":\"{}\"", folder.display())
}

struct Reply {
    status: u16,
    head: String,
    body: String,
}

impl Reply {
    fn location(&self) -> &str {
        assert_eq!(self.status, 303, "{}", self.body);
        self.head
            .lines()
            .find_map(|line| line.strip_prefix("Location: "))
            .expect("a location")
    }

    /// The folders of the entrance's list that are marked as just clicked.
    fn listed(&self) -> Vec<&str> {
        assert_eq!(self.status, 200, "{}", self.head);
        assert!(self.body.starts_with("{\"list\":["), "{}", self.body);
        self.body
            .split("},{")
            .filter(|entry| entry.contains("\"clicked\":true"))
            .collect()
    }

    /// The number to listen from, after a list.
    fn since(&self) -> u64 {
        let (_, since) = self.body.rsplit_once("\"since\":").expect("a mark");
        since.trim_end_matches('}').parse().unwrap()
    }
}

/// Reads until the server closes. `None` if it closed without a response.
fn receive(mut stream: &TcpStream) -> Option<Reply> {
    let mut bytes = Vec::new();
    match stream.read_to_end(&mut bytes) {
        Ok(_) => {}
        // Closing with unread input resets the connection.
        Err(e) if e.kind() == ErrorKind::ConnectionReset => {}
        Err(e) => panic!("reading a response: {e}"),
    }
    if bytes.is_empty() {
        return None;
    }
    let text = String::from_utf8(bytes).unwrap();
    let (head, body) = text.split_once("\r\n\r\n").expect("a whole head");
    Some(Reply {
        status: head.split(' ').nth(1).unwrap().parse().unwrap(),
        head: head.to_owned(),
        body: body.to_owned(),
    })
}

fn connect(port: u16) -> TcpStream {
    let stream = TcpStream::connect(("127.0.0.1", port)).expect("connect to the server");
    stream.set_read_timeout(Some(PATIENCE)).unwrap();
    stream.set_write_timeout(Some(PATIENCE)).unwrap();
    stream
}

fn send(port: u16, bytes: &[u8]) -> Option<Reply> {
    let mut stream = connect(port);
    // The server may refuse and close before it has read everything.
    let _ = stream.write_all(bytes);
    receive(&stream)
}

/// Sends a request and does not wait for the response: a tab that is loading.
fn tab(address: &Address) -> TcpStream {
    let mut stream = connect(address.port);
    write!(
        stream,
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\n\r\n",
        address.path, address.port
    )
    .unwrap();
    stream
}

fn get(port: u16, path: &str) -> Reply {
    let address = Address {
        port,
        path: path.to_owned(),
    };
    receive(&tab(&address)).expect("a response")
}

fn went_to(stream: &TcpStream, folder: &Address) {
    let reply = receive(stream).expect("a response");
    went(&reply, folder);
}

fn went(reply: &Reply, folder: &Address) {
    assert_eq!(reply.status, 200, "{}", reply.head);
    assert_eq!(reply.body, format!("{{\"go\":\"{}\"}}", folder.path));
}

/// Listens from the mark of a list: a tab that shows it.
fn listen(enter: &Address, list: &Reply) -> TcpStream {
    tab(&Address {
        port: enter.port,
        path: enter
            .path
            .replace("/enter", &format!("/listen/{}", list.since())),
    })
}

/// Prints how long something took, for `--nocapture`.
fn took(what: &str, start: Instant) -> Duration {
    let taken = start.elapsed();
    println!("{what}: {} ms", taken.as_millis());
    taken
}

#[test]
fn a_second_launch_reuses_the_server_and_two_folders_never_mix() {
    let sandbox = Sandbox::new();
    let (first, second) = (sandbox.folder("first"), sandbox.folder("second"));

    let a = sandbox.open(&first);
    let server = sandbox.server();
    let b = sandbox.open(&second);
    // S1.
    assert_eq!(sandbox.server(), server);
    assert_eq!(a.port, b.port);
    assert_eq!(sandbox.open(&first), a);
    let status = sandbox.run(&["status"]).success();
    assert_eq!(
        status,
        format!("branchpeek is running on port {}\n", a.port)
    );

    assert_ne!(a.path, b.path);
    for _ in 0..3 {
        assert_eq!(a.facts(), facts_of(&first));
        assert_eq!(b.facts(), facts_of(&second));
    }
    let page = a.get();
    assert_eq!(page.status, 200);
    assert!(page.head.contains("Content-Type: text/html"));
    for header in [
        "Content-Security-Policy: default-src 'none'",
        "script-src 'self'",
        "style-src 'self'; style-src-attr 'unsafe-inline';",
        "connect-src 'self'",
        "frame-src 'self'",
        "frame-ancestors 'none'",
        "X-Content-Type-Options: nosniff",
        "Cache-Control: no-store",
        "Referrer-Policy: no-referrer",
        "X-Frame-Options: DENY",
    ] {
        assert!(page.head.contains(header), "{header}");
    }
    let script = get(a.port, "/main.js");
    assert_eq!(script.status, 200);
    assert!(
        script
            .head
            .contains("Content-Type: text/javascript; charset=utf-8"),
        "{}",
        script.head
    );
    for (path, content_type) in [
        ("/style.css", "text/css; charset=utf-8"),
        ("/licenses.txt", "text/plain; charset=utf-8"),
    ] {
        let reply = get(a.port, path);
        assert_eq!(reply.status, 200, "{path}");
        assert!(reply.head.contains(content_type), "{}", reply.head);
        assert!(!reply.body.is_empty(), "{path}");
    }
    let bare = get(a.port, a.path.trim_end_matches('/'));
    assert_eq!(bare.location(), a.path);

    // Nothing was written into an opened folder.
    for folder in [&first, &second] {
        let names: Vec<_> = fs::read_dir(folder)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(names, [".git"]);
    }

    sandbox.run(&["stop"]).success();
    assert!(!sandbox.run(&["status"]).status.success());
    wait_until("the server to end", || sandbox.servers().is_empty());
}

#[test]
fn a_click_without_a_folder_takes_t3_codes_and_a_plain_launch_does_not() {
    let sandbox = Sandbox::new();
    let [worktree, project, current] =
        ["worktree", "project", "current"].map(|name| sandbox.folder(name));
    let shown = |args: &[&str], set: [Option<&Path>; 2]| {
        let mut command = sandbox.command();
        command.args(args).current_dir(&current);
        for (name, value) in ["T3CODE_WORKTREE_PATH", "T3CODE_PROJECT_ROOT"]
            .into_iter()
            .zip(set)
        {
            if let Some(value) = value {
                command.env(name, value);
            }
        }
        Address::parse(&finish(command).success()).facts()
    };
    let (w, p, empty) = (worktree.as_path(), project.as_path(), Path::new(""));
    for (set, folder) in [
        ([Some(w), Some(p)], &worktree),
        ([Some(empty), Some(p)], &project),
        ([None, Some(p)], &project),
        ([Some(empty), Some(empty)], &current),
        ([None, None], &current),
    ] {
        assert_eq!(shown(&["--click"], set), facts_of(folder), "{set:?}");
    }
    assert_eq!(shown(&[], [Some(w), Some(p)]), facts_of(&current));
}

#[test]
fn only_the_named_server_is_stopped_and_other_requests_leave_it() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("stays");

    // Nothing to stop is not a failure.
    sandbox.run(&["stop"]).success();
    let address = sandbox.open(&folder);
    let server = sandbox.server();

    let reply = sandbox.control(b"stop\0other", true);
    assert!(reply.starts_with(b"err\0"), "{reply:?}");

    assert_eq!(sandbox.run(&["serve"]).status.code(), Some(3));

    let other = if address.port == 1 { 2 } else { 1 };
    let other = other.to_string();
    for last in ["status", folder.to_str().unwrap()] {
        let ran = sandbox.run(&["--port", &other, last]);
        for part in [
            format!("on port {}, not {other};", address.port),
            "`branchpeek stop`".to_owned(),
        ] {
            assert!(ran.err.contains(&part), "{last}, {part}: {}", ran.err);
        }
        ran.success();
    }

    assert_eq!(sandbox.server(), server);
    assert_eq!(address.facts(), facts_of(&folder));
}

#[test]
fn the_address_is_the_same_after_a_restart() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("kept");
    let other = sandbox.folder("other");

    let before = sandbox.open(&folder);
    let entrance = sandbox.entrance();
    sandbox.run(&["stop"]).success();

    let port = before.port.to_string();
    let open = |folder: &Path| {
        let mut command = sandbox.command();
        command.args(["--port", &port]).arg(folder);
        Address::parse(&finish(command).success())
    };
    open(&other);
    // Known by its address, but not open in the new server.
    let closed = before.get();
    assert_eq!(closed.status, 404);
    assert!(closed.body.contains("Run `branchpeek`"), "{}", closed.body);

    assert_eq!(open(&folder), before);
    assert_eq!(sandbox.entrance(), entrance);
    assert_eq!(before.facts(), facts_of(&folder));
}

#[cfg(target_os = "linux")]
#[test]
fn the_started_server_is_detached_and_private() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("detached");
    let inside = sandbox.folder("caller");
    // Looser than allowed, to see it tightened.
    fs::create_dir(sandbox.state()).unwrap();
    fs::set_permissions(sandbox.state(), fs::Permissions::from_mode(0o755)).unwrap();

    let mut command = sandbox.command();
    command
        .arg(&folder)
        .current_dir(&inside)
        .env("GIT_DIR", "made-up")
        .env("GIT_WORK_TREE", "made-up")
        .env("GIT_INDEX_FILE", "made-up");
    // Returns only once both pipes are closed, with the server still running.
    finish(command).success();

    let process = PathBuf::from(format!("/proc/{}", sandbox.server()));
    assert_eq!(fs::read_link(process.join("cwd")).unwrap(), Path::new("/"));
    let environment = fs::read(process.join("environ")).unwrap();
    assert!(
        !environment
            .split(|&b| b == 0)
            .any(|entry| entry.starts_with(b"GIT_"))
    );
    let stream = |fd: u8| fs::read_link(process.join(format!("fd/{fd}"))).unwrap();
    assert_eq!(stream(0), Path::new("/dev/null"));
    assert_eq!(stream(1), Path::new("/dev/null"));
    assert_eq!(stream(2), sandbox.state().join("server.log"));
    // Its own session, so closing the caller's terminal leaves it running.
    let stat = fs::read_to_string(process.join("stat")).unwrap();
    let session = stat.rsplit_once(')').unwrap().1.split_whitespace().nth(3);
    assert_eq!(session, Some(sandbox.server().to_string().as_str()));

    let mode = |name: &str| {
        let metadata = fs::metadata(sandbox.state().join(name)).unwrap();
        metadata.permissions().mode() & 0o777
    };
    assert_eq!(mode(""), 0o700);
    assert_eq!(mode("key"), 0o600);
}

#[test]
fn the_started_server_keeps_none_of_its_starters_descriptors() {
    let sandbox = Sandbox::new();
    // Descriptor 3 is a second end of the captured stdout pipe.
    let mut command = sandbox.command_of(Path::new("sh"));
    command.args(["-c", "exec \"$0\" url 3>&1", BINARY]);
    // Returns only at end-of-file.
    finish(command).success();
    sandbox.server();
}

#[test]
fn launches_at_once_make_one_server() {
    let sandbox = Sandbox::new();
    let folders: Vec<PathBuf> = (0..4).map(|n| sandbox.folder(&format!("n{n}"))).collect();
    for _round in 0..3 {
        let runs: Vec<Ran> = thread::scope(|scope| {
            let runs: Vec<_> = folders
                .iter()
                .map(|folder| scope.spawn(|| sandbox.run(&[folder.to_str().unwrap()])))
                .collect();
            runs.into_iter().map(|run| run.join().unwrap()).collect()
        });
        let addresses: Vec<Address> = runs
            .into_iter()
            .map(|run| {
                assert_eq!(run.err, "");
                Address::parse(&run.success())
            })
            .collect();
        for (address, folder) in addresses.iter().zip(&folders) {
            assert_eq!(address.port, addresses[0].port);
            assert_eq!(address.facts(), facts_of(folder));
        }
        // The losers end by themselves.
        wait_until("one server", || sandbox.servers().len() == 1);
        // The one that stays holds the lock and listens on the port the
        // addresses name: a starting command handed it both before it ran.
        // Read from `/proc`, so on Linux only.
        if cfg!(target_os = "linux") {
            let server = sandbox.server();
            let inodes = listening_inodes(addresses[0].port);
            assert!(
                !inodes.is_empty(),
                "nothing listens on {}",
                addresses[0].port
            );
            let targets: Vec<PathBuf> = descriptors_of(server)
                .into_iter()
                .map(|(_, target)| target)
                .collect();
            assert!(
                targets.contains(&sandbox.state().join("server.lock")),
                "the server holds no lock: {targets:?}"
            );
            assert!(
                targets.iter().any(|target| listens_on(target, &inodes)),
                "the server holds no listener on {}: {targets:?}",
                addresses[0].port
            );
        }
        sandbox.run(&["stop"]).success();
        wait_until("no server", || sandbox.servers().is_empty());
    }
}

/// The inodes of the sockets listening on this port, from `/proc/net/tcp`.
fn listening_inodes(port: u16) -> Vec<u64> {
    let local = format!("0100007F:{port:04X}");
    fs::read_to_string("/proc/net/tcp")
        .unwrap()
        .lines()
        .skip(1)
        .filter(|line| {
            let fields: Vec<&str> = line.split_whitespace().collect();
            fields.len() > 9 && fields[1] == local && fields[3] == "0A"
        })
        .filter_map(|line| line.split_whitespace().nth(9).unwrap().parse().ok())
        .collect()
}

/// The descriptors of a process: its number and what it points at.
fn descriptors_of(pid: u32) -> Vec<(OsString, PathBuf)> {
    let folder = PathBuf::from(format!("/proc/{pid}/fd"));
    fs::read_dir(&folder)
        .unwrap()
        .filter_map(|entry| {
            let entry = entry.ok()?;
            Some((entry.file_name(), fs::read_link(entry.path()).ok()?))
        })
        .collect()
}

/// Whether a descriptor points at a socket listening on one of these inodes.
fn listens_on(target: &Path, inodes: &[u64]) -> bool {
    target
        .to_str()
        .and_then(|target| target.strip_prefix("socket:["))
        .and_then(|rest| rest.strip_suffix(']'))
        .and_then(|rest| rest.parse::<u64>().ok())
        .is_some_and(|inode| inodes.contains(&inode))
}

/// Whether a descriptor is close-on-exec, from its fdinfo flags.
#[cfg(target_os = "linux")]
fn close_on_exec(pid: u32, fd: &OsStr) -> bool {
    let flags = fs::read_to_string(format!("/proc/{pid}/fdinfo/{}", fd.display())).unwrap();
    flags
        .lines()
        .find_map(|line| line.strip_prefix("flags:").map(str::trim))
        .and_then(|value| u32::from_str_radix(value, 8).ok())
        .is_some_and(|flags| flags & 0o2000000 != 0)
}

#[test]
fn a_connection_made_before_the_server_starts_gets_an_answer() {
    let sandbox = Sandbox::new();
    // The test does what the starting command does: takes the lock, binds
    // the port, then hands both to the server it starts.
    let state = StateDir::prepare(sandbox.state()).unwrap();
    let lock = state.try_lock().unwrap().expect("the lock is free");
    let web = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = web.local_addr().unwrap().port();
    // A connection that arrives before any server runs waits in the queue.
    let mut early = connect(port);
    early
        .write_all(b"GET /style.css HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n")
        .unwrap();
    early.shutdown(Shutdown::Write).unwrap();

    let descriptors = [lock.as_raw_fd(), web.as_raw_fd()];
    assert!(descriptors.iter().all(|&fd| fd >= 3), "{descriptors:?}");
    let mut command = sandbox.command();
    command
        .args(["serve", "--port", &port.to_string()])
        .stderr(Stdio::null())
        .env(
            "BRANCHPEEK_HANDOVER",
            format!("{},{}", descriptors[0], descriptors[1]),
        );
    // SAFETY: the descriptors are this process's, and `fcntl` is safe to
    // call between fork and exec.
    unsafe {
        command.pre_exec(move || {
            for fd in descriptors {
                if libc::fcntl(fd, libc::F_SETFD, 0) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let mut server = Guarded(command.spawn().unwrap());
    // Only the server holds them now.
    drop(lock);
    drop(web);

    // The waiting connection is answered, not refused.
    let reply = receive(&early).expect("an answer to the waiting connection");
    assert_eq!(reply.status, 200, "{}", reply.head);
    assert_eq!(sandbox.servers().len(), 1);
    sandbox.run(&["stop"]).success();
    wait_until("no server", || sandbox.servers().is_empty());
    server.0.wait().unwrap();
}

#[cfg(target_os = "linux")]
#[test]
fn the_handed_over_descriptors_reach_no_child_of_the_server() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("handed");

    // A `git` first on the path that writes out what it can see, then runs
    // the real one.
    let real = std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
        .map(|dir| dir.join("git"))
        .find(|git| git.is_file())
        .expect("git on the path");
    let bin = sandbox.root.join("bin");
    fs::create_dir(&bin).unwrap();
    let stand_in = bin.join("git");
    fs::write(
        &stand_in,
        "#!/bin/sh\n{\n  for link in /proc/self/fd/*; do readlink \"$link\"; done\n  tr '\\0' '\\n' < /proc/self/environ\n} > \"$BRANCHPEEK_TEST_DUMP\"\nexec \"$BRANCHPEEK_TEST_REAL\" \"$@\"\n",
    )
    .unwrap();
    fs::set_permissions(&stand_in, fs::Permissions::from_mode(0o755)).unwrap();
    let dump = sandbox.root.join("git-saw");
    // The server this starts is the one that runs the stand-in.
    let mut command = sandbox.command();
    command
        .env(
            "PATH",
            format!(
                "{}:{}",
                bin.display(),
                std::env::var_os("PATH")
                    .unwrap_or_default()
                    .to_string_lossy()
            ),
        )
        .env("BRANCHPEEK_TEST_DUMP", &dump)
        .env("BRANCHPEEK_TEST_REAL", &real)
        .arg(&folder);
    let address = Address::parse(&finish(command).success());
    let server = sandbox.server();

    // The command did hand them over: the server was started with the
    // variable (this file keeps what a process was started with).
    let started_with = fs::read(format!("/proc/{server}/environ")).unwrap();
    assert!(
        String::from_utf8_lossy(&started_with).contains("BRANCHPEEK_HANDOVER="),
        "the command handed nothing over"
    );

    // The lock and the listening socket are close-on-exec in the server.
    let lock = sandbox.state().join("server.lock");
    let inodes = listening_inodes(address.port);
    assert!(!inodes.is_empty(), "nothing listens on {}", address.port);
    let mut held = [None, None];
    for (fd, target) in descriptors_of(server) {
        if target == lock {
            held[0] = Some(fd);
        } else if listens_on(&target, &inodes) {
            held[1] = Some(fd);
        }
    }
    for (what, fd) in ["the lock", "the listening socket"].into_iter().zip(held) {
        let fd = fd.unwrap_or_else(|| panic!("{what} is not among the server's descriptors"));
        assert!(
            close_on_exec(server, &fd),
            "{what} ({}) is not close-on-exec",
            fd.display()
        );
    }

    // A request makes the server run git: the stand-in sees neither the
    // lock, nor a socket, nor the handover.
    address.facts();
    let saw = fs::read_to_string(&dump).expect("the stand-in git ran");
    assert!(!saw.contains("server.lock"), "{saw}");
    assert!(!saw.contains("socket:["), "{saw}");
    assert!(!saw.contains("BRANCHPEEK_HANDOVER"), "{saw}");
    sandbox.run(&["stop"]).success();
}

/// Runs `serve` with a handover that must be refused, keeping `fds` open.
fn a_handover_is_refused(
    sandbox: &Sandbox,
    value: &str,
    port: &str,
    fds: &[libc::c_int],
    reason: &str,
) {
    assert!(fds.iter().all(|&fd| fd >= 3), "{fds:?}");
    let fds = fds.to_vec();
    let mut command = sandbox.command();
    command
        .args(["serve", "--port", port])
        .env("BRANCHPEEK_HANDOVER", value);
    // SAFETY: the descriptors are this process's; `fcntl` is safe here.
    unsafe {
        command.pre_exec(move || {
            for fd in &fds {
                if libc::fcntl(*fd, libc::F_SETFD, 0) == -1 {
                    return Err(std::io::Error::last_os_error());
                }
            }
            Ok(())
        });
    }
    let ran = finish(command);
    assert!(!ran.status.success(), "serve ran on: {}", ran.err);
    assert!(ran.err.contains(reason), "{reason}: {}", ran.err);
    wait_until("no server", || sandbox.servers().is_empty());
}

/// The state folder's free lock, held until dropped, and its descriptor.
fn a_free_lock(sandbox: &Sandbox) -> (ServerLock, libc::c_int) {
    let state = StateDir::prepare(sandbox.state()).unwrap();
    let lock = state.try_lock().unwrap().expect("the lock is free");
    let fd = lock.as_raw_fd();
    (lock, fd)
}

#[test]
fn a_handover_with_wrong_descriptor_numbers_is_refused() {
    let sandbox = Sandbox::new();
    // Not two numbers, then a number below three, then the same number
    // twice. Nothing is handed over, so no descriptors need to be kept.
    for (value, reason) in [
        ("x,y", "two descriptor numbers"),
        ("2,3", "two descriptors of its own"),
        ("5,5", "two descriptors of its own"),
    ] {
        a_handover_is_refused(&sandbox, value, "0", &[], reason);
    }
}

#[test]
fn a_handover_lock_that_is_not_the_folders_free_lock_is_refused() {
    let sandbox = Sandbox::new();
    // The folder's lock file exists.
    let state = StateDir::prepare(sandbox.state()).unwrap();
    drop(state.try_lock().unwrap().expect("the lock is free"));
    let web = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    // Another free port, so a start that went past the lock would refuse it.
    let other = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let asked = other.local_addr().unwrap().port();
    // The first descriptor is of another file than the lock.
    let not_the_lock = File::create(sandbox.root.join("not-the-lock")).unwrap();
    let fds = [not_the_lock.as_raw_fd(), web.as_raw_fd()];
    a_handover_is_refused(
        &sandbox,
        &format!("{},{}", fds[0], fds[1]),
        &asked.to_string(),
        &fds,
        "the handed-over lock is not",
    );
    // Then the lock file held by another open of it; the descriptor handed
    // over is a second open, which holds no lock.
    let holder = File::open(state.path().join("server.lock")).unwrap();
    holder.try_lock().unwrap();
    let handed = File::open(state.path().join("server.lock")).unwrap();
    let fds = [handed.as_raw_fd(), web.as_raw_fd()];
    a_handover_is_refused(
        &sandbox,
        &format!("{},{}", fds[0], fds[1]),
        "0",
        &fds,
        "another process holds",
    );
}

/// A listener that is not the one asked for: on another port, or not on
/// 127.0.0.1. Binding 127.0.0.2 works on Linux, all of 127.0.0.0/8 being
/// loopback there.
#[cfg(target_os = "linux")]
#[test]
fn a_handover_socket_that_is_not_the_asked_one_is_refused() {
    let sandbox = Sandbox::new();
    let (_lock, lock_fd) = a_free_lock(&sandbox);
    // On another port than the one asked for.
    let web = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = web.local_addr().unwrap().port();
    let other = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
    let asked = other.local_addr().unwrap().port();
    assert_ne!(port, asked);
    let fds = [lock_fd, web.as_raw_fd()];
    a_handover_is_refused(
        &sandbox,
        &format!("{},{}", fds[0], fds[1]),
        &asked.to_string(),
        &fds,
        &format!("the handed-over socket is on port {port}, not {asked}"),
    );
    // Not on 127.0.0.1.
    let web = TcpListener::bind((Ipv4Addr::new(127, 0, 0, 2), 0)).unwrap();
    let fds = [lock_fd, web.as_raw_fd()];
    a_handover_is_refused(
        &sandbox,
        &format!("{},{}", fds[0], fds[1]),
        "0",
        &fds,
        "the handed-over socket is not on 127.0.0.1 but 127.0.0.2",
    );
}

#[test]
fn a_handover_socket_that_is_bound_but_not_listening_is_refused() {
    let sandbox = Sandbox::new();
    let (_lock, lock_fd) = a_free_lock(&sandbox);
    // A socket that is bound but never listens on, made with libc. The port
    // asked for is 0, so only the listening check can refuse it.
    // SAFETY: the descriptor is this process's, the address lives through.
    let fd = unsafe {
        let fd = libc::socket(libc::AF_INET, libc::SOCK_STREAM, 0);
        assert!(fd >= 0, "socket: {}", std::io::Error::last_os_error());
        let mut address: libc::sockaddr_in = std::mem::zeroed();
        address.sin_family = libc::AF_INET as libc::sa_family_t;
        address.sin_addr.s_addr = u32::from_be(0x7F00_0001);
        let bound = libc::bind(
            fd,
            &address as *const libc::sockaddr_in as *const libc::sockaddr,
            std::mem::size_of::<libc::sockaddr_in>() as libc::socklen_t,
        );
        assert_eq!(bound, 0, "bind: {}", std::io::Error::last_os_error());
        fd
    };
    let fds = [lock_fd, fd];
    a_handover_is_refused(
        &sandbox,
        &format!("{},{}", fds[0], fds[1]),
        "0",
        &fds,
        "the handed-over socket is not listening",
    );
    // SAFETY: the descriptor is this process's, and the child is gone.
    unsafe { libc::close(fd) };
}

#[test]
fn another_build_replaces_the_server_and_reopens_its_folders() {
    let sandbox = Sandbox::new();
    let folders = ["one", "two", "three"].map(|name| sandbox.folder(name));
    // No port asked for after the first start, so that the old one is kept.
    let run = |program: &Path, args: &[&str], folder: &Path| {
        let mut command = sandbox.command_of(program);
        command.env_remove("BRANCHPEEK_PORT").args(args).arg(folder);
        finish(command)
    };
    let binary = Path::new(BINARY);
    let first = Address::parse(&run(binary, &["--port", "0"], &folders[0]).success());
    let second = Address::parse(&run(binary, &[], &folders[1]).success());
    let old = sandbox.server();

    let copy = sandbox.other_build();
    let ran = run(&copy, &[], &folders[2]);
    assert!(
        ran.err
            .contains("replaced the server of another build (folders reopened: 2)"),
        "{}",
        ran.err
    );
    let third = Address::parse(&ran.success());
    assert_eq!(third.port, first.port);
    assert_ne!(sandbox.server(), old);
    for (address, folder) in [first, second, third].iter().zip(&folders) {
        assert_eq!(address.facts(), facts_of(folder));
    }
}

#[test]
fn another_build_reopens_only_the_folders_that_are_still_there() {
    let sandbox = Sandbox::new();
    let (kept, gone) = (sandbox.folder("kept"), sandbox.folder("gone"));
    sandbox.open(&kept);
    sandbox.open(&gone);
    fs::remove_dir_all(&gone).unwrap();

    let mut command = sandbox.command_of(&sandbox.other_build());
    command.arg("url");
    let ran = finish(command);
    assert!(ran.err.contains("folders reopened: 1)"), "{}", ran.err);
    ran.success();
}

#[test]
fn another_builds_status_leaves_the_server_and_its_stop_ends_it() {
    let sandbox = Sandbox::new();
    let address = sandbox.open(&sandbox.folder("seen"));
    let server = sandbox.server();
    let copy = sandbox.other_build();
    let run = |word: &str| {
        let mut command = sandbox.command_of(&copy);
        command.arg(word);
        finish(command).success()
    };

    assert_eq!(
        run("status"),
        format!(
            "branchpeek is running on port {} (another build than this command)\n",
            address.port
        )
    );
    assert_eq!(sandbox.server(), server);
    run("stop");
    wait_until("the server to end", || sandbox.servers().is_empty());
}

#[test]
fn a_link_into_the_entrance_from_elsewhere_is_followed() {
    let sandbox = Sandbox::new();
    let folder = sandbox.click(&sandbox.folder("linked"));
    let entrance = sandbox.entrance();
    let visit = |path: &str| {
        let request = format!(
            "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nSec-Fetch-Site: cross-site\r\n\
             Sec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n\r\n",
            entrance.port
        );
        send(entrance.port, request.as_bytes()).expect("a response")
    };
    let page = visit(&entrance.path);
    assert_eq!(page.status, 200);
    assert!(page.body.contains("Opening\u{2026}"), "{}", page.body);
    assert!(page.body.contains("src=\"/open.js\""), "{}", page.body);
    assert!(page.body.contains("href=\"/style.css\""), "{}", page.body);
    assert!(!page.body.contains(entrance.key()), "{}", page.body);
    let script = get(entrance.port, "/open.js");
    assert_eq!(script.status, 200);
    assert!(script.head.contains("text/javascript"), "{}", script.head);

    // What the script asks is for our own page only.
    let enter = sandbox.enter();
    for path in [&enter.path, &enter.path.replace("/enter", "/listen/0")] {
        assert_eq!(visit(path).status, 403, "{path}");
    }
    went(&enter.get(), &folder);
}

#[test]
fn the_pages_worker_gets_its_script() {
    let sandbox = Sandbox::new();
    let port = sandbox.open(&sandbox.folder("worker")).port;
    let asked = |site: &str| {
        let request = format!(
            "GET /lex-worker.js HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\
             Origin: http://127.0.0.1:{port}\r\nSec-Fetch-Site: {site}\r\n\
             Sec-Fetch-Mode: same-origin\r\nSec-Fetch-Dest: worker\r\n\r\n"
        );
        send(port, request.as_bytes()).expect("a response")
    };
    let script = asked("same-origin");
    assert_eq!(script.status, 200);
    assert!(script.head.contains("text/javascript"), "{}", script.head);
    assert_eq!(asked("cross-site").status, 403);
}

#[test]
fn web_connections_over_the_cap_are_closed_at_once() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("busy");
    let address = sandbox.open(&folder);
    let held: Vec<TcpStream> = (0..32).map(|_| connect(address.port)).collect();

    let start = Instant::now();
    assert!(receive(&connect(address.port)).is_none());
    // The held ones are dropped only after the 5 s given to send a request.
    assert!(start.elapsed() < Duration::from_secs(3));
    for mut stream in &held {
        stream.set_nonblocking(true).unwrap();
        let read = stream.read(&mut [0]);
        assert!(matches!(&read, Err(e) if e.kind() == ErrorKind::WouldBlock));
    }

    drop(held);
    let request = format!("GET {} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n", address.path);
    wait_until("a page again", || {
        send(address.port, request.as_bytes()).is_some_and(|reply| reply.status == 200)
    });
}

#[test]
fn control_requests_that_are_wrong_long_or_unfinished_are_refused() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("steady");
    let address = sandbox.open(&folder);

    for request in [&b"open\0relative"[..], b"unknown"] {
        let reply = sandbox.control(request, true);
        assert!(reply.starts_with(b"err\0"), "{reply:?}");
    }
    assert_eq!(sandbox.control(&[b'a'; 9000], true), b"");
    let start = Instant::now();
    assert_eq!(sandbox.control(b"hello", false), b"");
    // Given its 2 s to finish first.
    assert!(start.elapsed() >= Duration::from_millis(1500));
    assert_eq!(address.facts(), facts_of(&folder));
}

#[test]
fn a_taken_port_is_named_with_the_way_to_change_it() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("unserved");
    let other = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let port = other.local_addr().unwrap().port().to_string();

    let start = Instant::now();
    let ran = sandbox.run(&["--port", &port, folder.to_str().unwrap()]);
    // Given up after a few starts, not at the deadline of 15 s.
    assert!(start.elapsed() < Duration::from_secs(8));
    assert!(!ran.status.success());
    assert_eq!(ran.out, "");
    for part in [port.as_str(), "--port", "BRANCHPEEK_PORT"] {
        assert!(ran.err.contains(part), "{part}: {}", ran.err);
    }
    wait_until("no server", || sandbox.servers().is_empty());
}

#[test]
fn a_server_killed_hard_does_not_block_the_next_start() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("again");
    let before = sandbox.open(&folder);
    let server = sandbox.server();
    kill(server);
    wait_until("the kill", || sandbox.servers().is_empty());
    for left in ["server.sock", "server.lock"] {
        assert!(sandbox.state().join(left).exists(), "{left}");
    }
    assert!(!sandbox.run(&["status"]).status.success());

    let after = sandbox.open(&folder);
    assert_ne!(sandbox.server(), server);
    assert_eq!(after.path, before.path);
    assert_eq!(after.facts(), facts_of(&folder));
}

#[test]
fn a_kill_during_startup_leaves_nothing_that_blocks() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("early");
    // Killed once each file of the start exists, and after set delays.
    let moments = ["server.lock", "key", "server.sock"]
        .map(Ok)
        .into_iter()
        .chain([0, 500, 1000, 2000, 4000, 8000].map(Err));
    for moment in moments {
        // A first start each time, so that the key is made again.
        let _ = fs::remove_dir_all(sandbox.state());
        let mut command = sandbox.command();
        command.arg("serve").stderr(Stdio::null());
        let mut server = Guarded(command.spawn().unwrap());
        match moment {
            Ok(file) => {
                let path = sandbox.state().join(file);
                let deadline = Instant::now() + PATIENCE;
                // Without pausing: the start lasts very little.
                while !path.exists() {
                    assert!(Instant::now() < deadline, "no {file}");
                    thread::yield_now();
                }
            }
            Err(micros) => thread::sleep(Duration::from_micros(micros)),
        }
        server.0.kill().unwrap();
        server.0.wait().unwrap();

        assert_eq!(sandbox.open(&folder).facts(), facts_of(&folder));
        sandbox.run(&["stop"]).success();
    }
}

#[test]
fn a_linked_worktree_is_named_after_its_repository() {
    let sandbox = Sandbox::new();
    let main = sandbox.folder("sample");
    let linked = sandbox.root.join("part-1a2b");
    for args in [
        &["commit", "-q", "--allow-empty", "-m", "change"][..],
        &["worktree", "add", "-q", "-b", "topic", "../part-1a2b"],
    ] {
        assert!(fixture::git_output(&main, args).status.success());
    }
    let address = sandbox.open(&linked);
    let facts = address.data("facts").body;
    let expected = format!(
        "\"root\":\"{}\",\"name\":\"sample\",\"head\":{{\"kind\":\"branch\",\"name\":\"topic\"}}",
        linked.display()
    );
    assert!(facts.contains(&expected), "{facts}");
    let entrance = sandbox.entrance();
    let list = get(entrance.port, &format!("/{}/", address.key())).body;
    let entry = format!(
        "<span class=\"folder-name\">sample · topic</span><span class=\"folder-path\">{}</span>",
        linked.display()
    );
    assert!(list.contains(&entry), "{list}");
}

#[test]
fn the_button_prints_the_values_of_the_action() {
    let sandbox = Sandbox::new();
    // The address of `url`, to compare the button's against.
    let printed = sandbox.run(&["url"]).success();
    let entrance = Address::parse(&printed);

    let ran = sandbox.run(&["button"]);
    assert!(ran.status.success(), "{}", ran.err);
    // Port 0 picked a port of its own, so the command carries `--port`.
    let expected = format!(
        "Name:        Branchpeek\n\
         Command:     \"{BINARY}\" --port {} --click\n\
         Preview URL: {}\n\
         Open preview automatically when this action runs: on\n\
         Stop this action when the thread settles: off\n",
        entrance.port,
        printed.trim_end()
    );
    assert_eq!(ran.out, expected);
    // The warning is on standard error only.
    assert_eq!(
        ran.err,
        "branchpeek: the address is private, do not put it in a repository.\n"
    );
}

#[test]
fn the_printed_command_runs_through_a_shell_and_opens_its_folder() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("pressed");
    let ran = sandbox.run(&["button"]);
    assert!(ran.status.success(), "{}", ran.err);
    let command = ran
        .out
        .lines()
        .find_map(|line| line.strip_prefix("Command:     "))
        .expect("the command line");

    // A shell in a folder of its own runs what the button printed, and the
    // click opens that folder.
    let mut run = sandbox.command_of(Path::new("sh"));
    run.current_dir(&folder).args(["-c", command]);
    let address = Address::parse(&finish(run).success());
    assert_eq!(address.facts(), facts_of(&folder));
}

/// The settle time of most E tests: longer than a real server's, so that a
/// busy machine can answer "at once" well within it.
const SETTLE: Duration = Duration::from_secs(3);

/// Well within the settle time: the answer did not sit it out.
const AT_ONCE: Duration = Duration::from_secs(2);

/// Settle [`SETTLE`], lookback 10 s, and a wait that no tab of these tests may
/// sit out before its click arrives.
fn slow_timing() -> Sandbox {
    Sandbox::with_timing(3000, 10_000)
}

#[test]
fn e1_a_waiting_tab_goes_at_once_on_the_click() {
    let sandbox = slow_timing();
    let folder = sandbox.folder("x");
    sandbox.open(&folder);
    let waiting = tab(&sandbox.enter());
    sandbox.wait_for_waiting(1);

    let start = Instant::now();
    let x = sandbox.click(&folder);
    went_to(&waiting, &x);
    assert!(took("page first, from the click command", start) < AT_ONCE);
}

#[test]
fn e2_a_tab_after_the_click_goes_at_once() {
    let sandbox = slow_timing();
    let x = sandbox.click(&sandbox.folder("x"));
    let enter = sandbox.enter();

    let start = Instant::now();
    went_to(&tab(&enter), &x);
    assert!(took("click first", start) < AT_ONCE);
}

#[test]
fn e3_without_a_click_the_tab_gets_the_list_and_hears_a_late_one() {
    // A short wait: this tab sits it out.
    let sandbox = Sandbox::with_timing(3000, 2000);
    let folder = sandbox.folder("listed");
    let address = sandbox.open(&folder);
    let enter = sandbox.enter();

    let start = Instant::now();
    let reply = enter.get();
    let taken = took("no click, to the list", start);
    assert!(taken >= Duration::from_millis(2000), "{taken:?}");
    assert!(taken < Duration::from_millis(2000) + AT_ONCE, "{taken:?}");
    assert!(reply.listed().is_empty());
    assert!(reply.body.contains(&address.path));
    assert!(reply.body.contains(folder.to_str().unwrap()));

    let listener = listen(&enter, &reply);
    sandbox.wait_for_waiting(1);
    let start = Instant::now();
    let x = sandbox.click(&folder);
    went_to(&listener, &x);
    assert!(took("late click, to the listener", start) < AT_ONCE);
}

#[test]
fn e4_a_new_tab_follows_no_click_but_a_newer_one() {
    let sandbox = slow_timing();
    let (first, second) = (sandbox.folder("x"), sandbox.folder("y"));
    let x = sandbox.click(&first);
    let enter = sandbox.enter();
    went_to(&tab(&enter), &x);

    let waiting = tab(&enter);
    sandbox.wait_for_waiting(1);
    let y = sandbox.click(&second);
    went_to(&waiting, &y);
}

#[test]
fn e5_two_folders_in_quick_succession() {
    let sandbox = slow_timing();
    let (first, second) = (sandbox.folder("x"), sandbox.folder("y"));

    // Both clicks, then tabs: the list, with both on top, also for a later tab.
    let x = sandbox.click(&first);
    let y = sandbox.click(&second);
    let enter = sandbox.enter();
    for _ in 0..2 {
        let start = Instant::now();
        let reply = enter.get();
        assert!(took("click X, click Y, page", start) < AT_ONCE);
        let top = reply.listed();
        assert_eq!(top.len(), 2, "{}", reply.body);
        assert!(top[0].contains(&y.path) && top[1].contains(&x.path));
    }

    // A tab between them: each goes to its own, at once.
    sandbox.run(&["stop"]).success();
    sandbox.open(&first);
    let enter = sandbox.enter();
    let start = Instant::now();
    let tab_x = tab(&enter);
    let x = sandbox.click(&first);
    went_to(&tab_x, &x);
    let tab_y = tab(&enter);
    let y = sandbox.click(&second);
    went_to(&tab_y, &y);
    assert!(took("page X page Y, both", start) < AT_ONCE);
}

#[test]
fn e6_two_tabs_for_one_click_both_go_there() {
    let sandbox = slow_timing();
    let folder = sandbox.folder("x");
    sandbox.open(&folder);
    let enter = sandbox.enter();
    let tabs = sandbox.held(2, || tab(&enter));

    let start = Instant::now();
    let x = sandbox.click(&folder);
    went_to(&tabs[0], &x);
    assert!(took("two tabs one click, first", start) < AT_ONCE);
    went_to(&tabs[1], &x);
    let taken = took("two tabs one click, second", start);
    assert!(taken >= SETTLE, "{taken:?}");
    assert!(taken < SETTLE + AT_ONCE, "{taken:?}");
}

#[test]
fn e7_abandoned_and_closed_connections_never_bring_the_list() {
    let sandbox = slow_timing();
    let folder = sandbox.folder("x");
    sandbox.open(&folder);
    let enter = sandbox.enter();

    // A bare page whose script never ran counts for nothing.
    let bare = tab(&sandbox.entrance());
    let _hung = tab(&enter);
    sandbox.wait_for_waiting(1);
    let live = tab(&enter);
    sandbox.wait_for_waiting(2);
    let start = Instant::now();
    let x = sandbox.click(&folder);
    went_to(&live, &x);
    let taken = took("abandoned /enter, then the real tab", start);
    assert!(taken < SETTLE + AT_ONCE, "{taken:?}");
    assert!(receive(&bare).is_some_and(|reply| reply.body.contains("/open.js")));

    // A closed one takes no click from the next.
    sandbox.run(&["stop"]).success();
    sandbox.open(&folder);
    let enter = sandbox.enter();
    let closed = tab(&enter);
    sandbox.wait_for_waiting(1);
    drop(closed);
    sandbox.wait_for_waiting(0);
    let x = sandbox.click(&folder);
    let start = Instant::now();
    went_to(&tab(&enter), &x);
    assert!(took("after a closed tab", start) < AT_ONCE);

    // Nor does a bare page that was never read.
    let _bare = tab(&sandbox.entrance());
    let y = sandbox.click(&sandbox.folder("y"));
    let start = Instant::now();
    went_to(&tab(&enter), &y);
    assert!(took("abandoned bare /open, then a tab", start) < AT_ONCE);
}

#[test]
fn e8_many_tabs_leave_room_and_other_pages_answering() {
    // A wait longer than the test's patience: only being pushed out can answer
    // the oldest tab with the list.
    let sandbox = Sandbox::with_timing(1000, 30_000);
    let folder = sandbox.folder("x");
    let address = sandbox.open(&folder);
    let enter = sandbox.enter();
    let waiting = sandbox.held(8, || tab(&enter));
    let start = Instant::now();
    assert_eq!(address.get().status, 200);
    assert!(start.elapsed() < Duration::from_secs(3));

    // A ninth pushes out the oldest, which is answered.
    let ninth = tab(&enter);
    assert!(
        receive(&waiting[0])
            .expect("a response")
            .listed()
            .is_empty()
    );
    let x = sandbox.click(&folder);
    went_to(&ninth, &x);
    for stream in &waiting[1..] {
        went_to(stream, &x);
    }
}

#[test]
fn e9_nine_listeners_drop_the_oldest() {
    let sandbox = Sandbox::with_timing(100, 100);
    let folder = sandbox.folder("x");
    sandbox.open(&folder);
    let enter = sandbox.enter();
    let list = enter.get();
    let listeners = sandbox.held(8, || listen(&enter, &list));
    let ninth = listen(&enter, &list);
    let dropped = receive(&listeners[0]).expect("a response");
    assert_eq!(dropped.body, "{\"wait\":false}");
    let x = sandbox.click(&folder);
    went_to(&ninth, &x);
    for stream in &listeners[1..] {
        went_to(stream, &x);
    }
}

#[test]
fn requests_from_elsewhere_and_broken_ones_are_refused() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("guarded");
    let address = sandbox.open(&folder);
    let (port, path, key) = (address.port, &address.path, address.key());
    let host = format!("Host: 127.0.0.1:{port}\r\n");
    let request = |line: &str, headers: &str| format!("{line}\r\n{headers}\r\n").into_bytes();
    let line = format!("GET {path} HTTP/1.1");

    let refused = [
        // R1.
        (403, request(&line, "Host: example.test\r\n")),
        (400, request(&line, "")),
        (400, request(&line, &format!("{host}{host}"))),
        (
            403,
            request(
                &line,
                &format!(
                    "{host}Sec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: cors\r\nSec-Fetch-Dest: empty\r\n"
                ),
            ),
        ),
        (
            403,
            request(
                &line,
                &format!(
                    "{host}Sec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: iframe\r\n"
                ),
            ),
        ),
        (
            403,
            request(&line, &format!("{host}Origin: http://example.test\r\n")),
        ),
        (405, request(&format!("POST {path} HTTP/1.1"), &host)),
        (405, request(&format!("OPTIONS {path} HTTP/1.1"), &host)),
        (400, request(&line, &format!("{host}Content-Length: 0\r\n"))),
        (
            400,
            request(&line, &format!("{host}Transfer-Encoding: chunked\r\n")),
        ),
        (400, [request(&line, &host), b"body".to_vec()].concat()),
        (400, format!("{line}\nHost: 127.0.0.1\n\n").into_bytes()),
        (400, format!("{line}\r\n{host}X: a\rb\r\n\r\n").into_bytes()),
        (
            400,
            request(&line, &format!("{host}X: {}\r\n", "a".repeat(9000))),
        ),
        (
            400,
            request(&line, &format!("{host}{}", "X: a\r\n".repeat(70))),
        ),
        (400, request("not a request", &host)),
        (400, b"\x00\xff\x16\x03\x01\r\n\r\n".to_vec()),
        // R3 without the key.
        (
            403,
            request(
                "GET / HTTP/1.1",
                &format!(
                    "{host}Sec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n"
                ),
            ),
        ),
        // R2.
        (404, request("GET / HTTP/1.1", &host)),
        (
            404,
            request(&format!("GET /{}/ HTTP/1.1", "0".repeat(32)), &host),
        ),
        (
            404,
            request(&format!("GET /{}/open HTTP/1.1", "0".repeat(32)), &host),
        ),
        (
            404,
            request(&format!("GET /f{} HTTP/1.1", &path[key.len() + 3..]), &host),
        ),
    ];
    for (status, bytes) in refused {
        let shown = String::from_utf8_lossy(&bytes[..bytes.len().min(200)]).into_owned();
        let reply = send(port, &bytes).unwrap_or_else(|| panic!("no response: {shown}"));
        assert_eq!(reply.status, status, "{shown}");
        assert_eq!(reply.body, "", "{shown}");
    }
    for rest in ["/facts", "/list", "/file/1/0"] {
        let unknown = get(port, &format!("/{key}/f/{}{rest}", "0".repeat(32)));
        assert_eq!(unknown.status, 410, "{rest}");
        assert!(unknown.body.starts_with(r#"{"error":"folder","#));
    }
    for rest in ["/", ""] {
        let unknown = get(port, &format!("/{key}/f/{}{rest}", "0".repeat(32)));
        assert_eq!(unknown.status, 404, "{rest}");
        assert!(
            unknown.body.contains("Run `branchpeek`"),
            "{}",
            unknown.body
        );
    }

    // R3 with the key, and a forwarded port.
    let served = [
        request(
            &line,
            &format!(
                "{host}Sec-Fetch-Site: cross-site\r\nSec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: document\r\n"
            ),
        ),
        request(&line, "Host: localhost:9\r\n"),
    ];
    for bytes in served {
        assert_eq!(send(port, &bytes).expect("a response").status, 200);
    }

    // Split into pieces that arrive apart, it is still one request.
    let whole = request(&line, &host);
    for size in [1, 7] {
        let mut stream = connect(port);
        stream.set_nodelay(true).unwrap();
        for piece in whole.chunks(size) {
            stream.write_all(piece).unwrap();
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(receive(&stream).expect("a response").status, 200);
    }

    // Given up half way, or never begun.
    for part in [&whole[..0], &whole[..5], &whole[..whole.len() - 1]] {
        let mut stream = connect(port);
        stream.write_all(part).unwrap();
        stream.shutdown(Shutdown::Write).unwrap();
        assert!(receive(&stream).is_none());
    }
    assert_eq!(address.facts(), facts_of(&folder));
}

#[test]
fn the_diagram_frame_has_its_own_policy_and_only_it_may_be_framed() {
    check_frame(
        "/diagram",
        branchpeek::DIAGRAM_HTML_GZ,
        branchpeek::DIAGRAM_CSP,
    );
}

#[test]
fn the_html_frame_has_its_own_policy_and_only_it_may_be_framed() {
    check_frame(
        "/html",
        branchpeek::HTML_FRAME_GZ,
        branchpeek::HTML_FRAME_CSP,
    );
}

#[test]
fn the_pdf_frame_has_its_own_policy_and_only_it_may_be_framed() {
    check_frame("/pdf", branchpeek::PDF_FRAME_GZ, branchpeek::PDF_FRAME_CSP);
}

fn check_frame(route: &str, gzipped: &[u8], policy: &str) {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("drawn");
    let address = sandbox.open(&folder);
    let port = address.port;
    let at = |path: &str| Address {
        port,
        path: path.to_owned(),
    };

    let (status, head, body) = raw(&at(route), "");
    assert_eq!(status, 200, "{head}");
    has(&head, "Content-Type: text/html; charset=utf-8");
    has(&head, "Content-Encoding: gzip");
    has(&head, &format!("Content-Security-Policy: {}", policy));
    has(&head, "X-Content-Type-Options: nosniff");
    has(&head, "Referrer-Policy: no-referrer");
    has(&head, "X-Frame-Options: SAMEORIGIN");
    has(&head, "X-DNS-Prefetch-Control: off");
    assert_eq!(head.matches("Content-Security-Policy").count(), 1, "{head}");
    assert_eq!(head.matches("X-Frame-Options").count(), 1, "{head}");
    assert_eq!(body, gzipped);
    for part in [
        "default-src 'none'; script-src 'sha256-",
        "frame-ancestors 'self'",
        "sandbox allow-scripts",
    ] {
        assert!(policy.contains(part), "{part}: {policy}");
    }
    assert!(!policy.contains("allow-same-origin"), "{policy}");

    // Every other response stays as it was.
    for path in [
        address.path.as_str(),
        "/main.js",
        "/style.css",
        "/licenses.txt",
        "/diagram/",
        "/html/",
        "/pdf/",
    ] {
        let (_, head, _) = raw(&at(path), "");
        has(&head, "X-Frame-Options: DENY");
        assert!(head.contains("frame-ancestors 'none'"), "{path}: {head}");
        assert!(!head.contains("Content-Encoding"), "{path}: {head}");
    }

    // The request checks are those of any address without the key.
    let framed = |site: &str| {
        let request = format!(
            "GET {route} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nSec-Fetch-Site: {site}\r\n\
             Sec-Fetch-Mode: navigate\r\nSec-Fetch-Dest: iframe\r\n\r\n"
        );
        let mut stream = connect(port);
        stream.write_all(request.as_bytes()).unwrap();
        let mut head = [0; 12];
        stream.read_exact(&mut head).unwrap();
        String::from_utf8_lossy(&head).into_owned()
    };
    assert_eq!(framed("same-origin"), "HTTP/1.1 200");
    assert_eq!(framed("cross-site"), "HTTP/1.1 403");
    assert_eq!(framed("same-site"), "HTTP/1.1 403");
}

#[test]
fn a_request_that_is_too_slow_is_dropped() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("slow");
    let address = sandbox.open(&folder);

    let start = Instant::now();
    let mut stream = connect(address.port);
    stream.write_all(b"GET / HTTP/1.1\r\n").unwrap();
    // A trickle must not push the one deadline back.
    let mut trickle = stream.try_clone().unwrap();
    thread::scope(|scope| {
        scope.spawn(move || {
            while start.elapsed() < Duration::from_secs(8) && trickle.write_all(b"a").is_ok() {
                thread::sleep(Duration::from_millis(200));
            }
        });
        assert!(receive(&stream).is_none());
        let taken = start.elapsed();
        assert!(taken >= Duration::from_secs(4), "{taken:?}");
        assert!(taken < Duration::from_secs(8), "{taken:?}");
        // Ends the trickle.
        let _ = stream.shutdown(Shutdown::Both);
    });
    assert_eq!(address.facts(), facts_of(&folder));
}

/// The body of a list, apart from its number.
fn list(address: &Address, name: &str) -> (u64, String) {
    let reply = address.data(name);
    assert_eq!(reply.status, 200, "{}", reply.body);
    let rest = reply.body.strip_prefix("{\"snapshot\":").expect("a list");
    let (number, rest) = rest.split_once(',').unwrap();
    (number.parse().unwrap(), rest.to_owned())
}

fn file(address: &Address, list: u64, at: usize) -> String {
    let reply = address.data(&format!("file/{list}/{at}"));
    assert_eq!(reply.status, 200, "{}", reply.body);
    reply.body
}

#[track_caller]
fn refused(address: &Address, name: &str, status: u16, code: &str) {
    let reply = address.data(name);
    assert_eq!(reply.status, status, "{name}: {}", reply.body);
    let start = format!("{{\"error\":\"{code}\",\"message\":\"");
    assert!(reply.body.starts_with(&start), "{name}: {}", reply.body);
}

fn hex(text: &str) -> String {
    text.bytes().map(|byte| format!("{byte:02x}")).collect()
}

fn text(content: &str) -> String {
    format!("{{\"type\":\"text\",\"text\":\"{content}\"}}")
}

fn versions(old: &str, new: &str) -> String {
    format!("{{\"old\":{old},\"new\":{new}}}")
}

const MISSING: &str = r#"{"type":"missing"}"#;

/// Git in a made-up repository, which must succeed.
fn git(folder: &Path, args: &[&str]) -> String {
    let output = fixture::git_output(folder, args);
    assert!(output.status.success(), "git {args:?}");
    String::from_utf8_lossy(&output.stdout)
        .trim_end()
        .to_owned()
}

fn commit_all(folder: &Path) -> String {
    git(folder, &["add", "-A"]);
    git(folder, &["commit", "-q", "-m", "change"]);
    git(folder, &["rev-parse", "HEAD"])
}

#[test]
fn the_data_shows_every_kind_of_file_and_changes_nothing() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("sample");
    let write = |name: &str, content: &str| fs::write(folder.join(name), content).unwrap();
    write("<i>\"a\"&.txt", "</script>\n");
    write("binary", "a\0b");
    write("both", "one\n");
    write("gone", "gone\n");
    write("kept", "kept\n");
    write("old-name", "moved\n");
    write("edited", "before\n");
    std::os::unix::fs::symlink("kept", folder.join("link")).unwrap();
    commit_all(&folder);
    git(&folder, &["checkout", "-q", "-b", "other"]);
    write("both", "theirs\n");
    commit_all(&folder);
    git(&folder, &["checkout", "-q", "main"]);
    write("both", "ours\n");
    let head = commit_all(&folder);
    assert!(
        !fixture::git_output(&folder, &["merge", "other"])
            .status
            .success()
    );
    write("both", "mine\n");
    write("edited", "after\n");
    write("fresh", "new\n");
    write("binary", "a\0c");
    fs::remove_file(folder.join("gone")).unwrap();
    fs::rename(folder.join("old-name"), folder.join("new-name")).unwrap();

    let index = || {
        let path = folder.join(".git/index");
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        (fs::read(path).unwrap(), modified)
    };
    let before = (index(), git(&folder, &["for-each-ref"]));
    let address = sandbox.open(&folder);

    let facts = address.data("facts").body;
    let root = folder.display();
    let targets = ["main", "other"].map(|name| {
        format!(
            "{{\"name\":\"{name}\",\"ref\":\"{}\",\"remote\":false}}",
            hex(&format!("refs/heads/{name}"))
        )
    });
    assert_eq!(
        facts,
        format!(
            "{{\"folder\":\"{root}\",\"root\":\"{root}\",\"name\":\"sample\",\
             \"head\":{{\"kind\":\"branch\",\"name\":\"main\"}},\"operation\":\"merge\",\
             \"defaultTarget\":\"{}\",\"targets\":[{}]}}",
            hex("refs/heads/main"),
            targets.join(",")
        )
    );

    let (number, files) = list(&address, "list");
    assert_eq!(
        files,
        format!(
            "\"base\":\"{head}\",\"files\":[\"\\u003ci>\\\"a\\\"&.txt\",[\"binary\",\"M\"],\
             [\"both\",\"Mc\"],[\"edited\",\"M\"],[\"fresh\",\"Nu\"],[\"gone\",\"D\"],\
             \"kept\",[\"link\",\".l\"],[\"new-name\",\"Ru\",\"old-name\"]]}}"
        )
    );
    let link = r#"{"type":"symlink","target":"kept"}"#;
    let binary = r#"{"type":"binary","size":3}"#;
    let script = text("\\u003c/script>\\u000a");
    let expected = [
        versions(&script, &script),
        versions(binary, binary),
        versions(&text("ours\\u000a"), &text("mine\\u000a")),
        versions(&text("before\\u000a"), &text("after\\u000a")),
        versions(MISSING, &text("new\\u000a")),
        versions(&text("gone\\u000a"), MISSING),
        versions(&text("kept\\u000a"), &text("kept\\u000a")),
        versions(link, link),
        versions(&text("moved\\u000a"), &text("moved\\u000a")),
    ];
    for (at, expected) in expected.iter().enumerate() {
        assert_eq!(&file(&address, number, at), expected, "{at}");
    }

    let base = git(&folder, &["merge-base", "HEAD", "other"]);
    let (branch, files) = list(&address, &format!("list/{}", hex("refs/heads/other")));
    assert!(
        files.starts_with(&format!("\"base\":\"{base}\",")),
        "{files}"
    );
    assert_eq!(
        file(&address, branch, 2),
        versions(&text("one\\u000a"), &text("mine\\u000a"))
    );
    // The earlier list is still there.
    assert_eq!(file(&address, number, 4), expected[4]);

    for target in [
        "".to_owned(),
        "zz".to_owned(),
        "6".to_owned(),
        hex("other"),
        hex("HEAD"),
        hex("refs/heads/other").to_uppercase(),
        hex("refs/heads/none"),
        hex(&head),
    ] {
        refused(&address, &format!("list/{target}"), 422, "repository");
    }
    for name in [
        format!("file/{number}/9"),
        format!("file/{number}/-1"),
        format!("file/{number}/x"),
        format!("file/{}/0", branch + 1),
        "file/x/0".to_owned(),
        "file/0/0".to_owned(),
    ] {
        refused(&address, &name, 409, "stale");
    }
    // Another folder cannot read this one's list.
    let other = sandbox.open(&sandbox.folder("another"));
    refused(&other, &format!("file/{number}/0"), 409, "stale");

    assert_eq!((index(), git(&folder, &["for-each-ref"])), before);
}

#[test]
fn a_list_is_stale_once_a_file_or_the_base_has_moved() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("moving");
    fs::write(folder.join("a"), "one\n").unwrap();
    fs::write(folder.join("b"), "two\n").unwrap();
    commit_all(&folder);
    let address = sandbox.open(&folder);

    let (number, _) = list(&address, "list");
    fs::write(folder.join("a"), "six\n").unwrap();
    refused(&address, &format!("file/{number}/0"), 409, "stale");
    file(&address, number, 1);

    let (number, _) = list(&address, "list");
    file(&address, number, 0);
    commit_all(&folder);
    refused(&address, &format!("file/{number}/1"), 409, "stale");

    let (number, _) = list(&address, "list");
    fs::remove_file(folder.join("b")).unwrap();
    refused(&address, &format!("file/{number}/1"), 409, "stale");
}

#[test]
fn a_folder_that_is_not_what_was_opened_is_refused() {
    let sandbox = Sandbox::new();
    let outer = sandbox.folder("outer");
    fs::write(outer.join("secret"), "outside\n").unwrap();
    commit_all(&outer);
    let parent = outer.join("parent");
    let folder = parent.join("inner");
    fs::create_dir_all(&folder).unwrap();
    let remake = |folder: &Path| {
        fs::create_dir_all(folder).unwrap();
        fixture::init(folder);
        fs::write(folder.join("a"), "one\n").unwrap();
        commit_all(folder);
    };
    let all_refused = |address: &Address, number: u64| {
        for name in ["facts", "list", &format!("file/{number}/0")] {
            refused(address, name, 410, "folder");
        }
    };
    let opened = || {
        let address = sandbox.open(&folder);
        let (number, _) = list(&address, "list");
        file(&address, number, 0);
        (address, number)
    };

    // Its own `.git` goes, and the repository further up would answer.
    remake(&folder);
    let (address, number) = opened();
    fs::remove_dir_all(folder.join(".git")).unwrap();
    all_refused(&address, number);

    // Opened again, it is what it is now: part of the outer repository.
    let again = sandbox.open(&folder);
    assert_eq!(again.data("facts").status, 200);
    refused(&again, &format!("file/{number}/0"), 409, "stale");

    // Removed, then made again.
    remake(&folder);
    let (address, number) = opened();
    fs::remove_dir_all(&folder).unwrap();
    all_refused(&address, number);
    remake(&folder);
    all_refused(&address, number);

    // A link to another repository stands in its place.
    let (address, number) = opened();
    fs::rename(&folder, parent.join("kept")).unwrap();
    std::os::unix::fs::symlink(&outer, &folder).unwrap();
    all_refused(&address, number);

    // The same folder, reached through a link in place of its parent.
    fs::remove_file(&folder).unwrap();
    fs::rename(parent.join("kept"), &folder).unwrap();
    let (address, number) = opened();
    let moved = outer.join("moved");
    fs::rename(&parent, &moved).unwrap();
    std::os::unix::fs::symlink(&moved, &parent).unwrap();
    all_refused(&address, number);
}

#[test]
fn a_git_that_leads_elsewhere_is_refused_and_ordinary_git_use_is_not() {
    let sandbox = Sandbox::new();
    let other = sandbox.folder("other");
    fs::write(other.join("secret"), "outside\n").unwrap();
    commit_all(&other);
    let victim = sandbox.folder("victim");
    fs::write(victim.join("a"), "one\n").unwrap();
    commit_all(&victim);
    let all_refused = |address: &Address| {
        for name in ["facts", "list"] {
            refused(address, name, 410, "folder");
        }
    };
    let served = |address: &Address| {
        address.facts();
        list(address, "list");
    };

    let address = sandbox.open(&victim);
    served(&address);
    git(&victim, &["checkout", "-q", "-b", "next"]);
    served(&address);
    fs::write(victim.join("a"), "two\n").unwrap();
    commit_all(&victim);
    served(&address);
    git(&victim, &["gc", "-q"]);
    served(&address);
    let from = other.to_str().unwrap();
    git(&victim, &["fetch", "-q", from, "main"]);
    served(&address);
    git(&victim, &["checkout", "-q", "main"]);
    served(&address);

    // A `.git` file that names another repository takes the folder's place.
    let dot_git = victim.join(".git");
    let away = sandbox.root.join("away");
    fs::rename(&dot_git, &away).unwrap();
    let naming = |git_dir: &Path| format!("gitdir: {}\n", git_dir.display());
    fs::write(&dot_git, naming(&other.join(".git"))).unwrap();
    all_refused(&address);

    // Opened again, then the same file is made to say something else.
    fs::write(&dot_git, naming(&away)).unwrap();
    let address = sandbox.open(&victim);
    served(&address);
    fs::write(&dot_git, naming(&other.join(".git"))).unwrap();
    all_refused(&address);
}

#[test]
fn a_folder_without_a_repository_or_commits_says_so() {
    let sandbox = Sandbox::new();
    let plain = sandbox.root.join("plain");
    fs::create_dir(&plain).unwrap();
    let address = sandbox.open(&plain);
    for name in ["facts", "list", "list/6d"] {
        refused(&address, name, 422, "repository");
    }

    let folder = sandbox.folder("unborn");
    fs::write(folder.join("a"), "one\n").unwrap();
    let address = sandbox.open(&folder);
    let facts = address.data("facts").body;
    assert!(
        facts.contains(r#""head":{"kind":"unborn","name":"main"}"#),
        "{facts}"
    );
    assert!(
        facts.ends_with(r#""defaultTarget":null,"targets":[]}"#),
        "{facts}"
    );
    let (number, files) = list(&address, "list");
    assert_eq!(files, r#""base":null,"files":[["a","Nu"]]}"#);
    assert_eq!(
        file(&address, number, 0),
        versions(MISSING, &text("one\\u000a"))
    );
}

/// Only Linux lets a file have such a name.
#[cfg(target_os = "linux")]
#[test]
fn a_name_that_is_not_utf8_is_shown_escaped() {
    use std::os::unix::ffi::OsStrExt;

    let sandbox = Sandbox::new();
    let folder = sandbox.folder("bytes");
    let name = std::ffi::OsStr::from_bytes(b"a\xffb");
    fs::write(folder.join(name), b"\xfe\n").unwrap();
    let address = sandbox.open(&folder);
    let (number, files) = list(&address, "list");
    assert_eq!(files, r#""base":null,"files":[["a\\xffb","Nu"]]}"#);
    assert_eq!(
        file(&address, number, 0),
        versions(MISSING, r#"{"type":"not_utf8","size":2}"#)
    );
}

/// A response whose body may be any bytes.
fn raw(address: &Address, name: &str) -> (u16, String, Vec<u8>) {
    let path = format!("{}{name}", address.path);
    let mut stream = tab(&Address {
        port: address.port,
        path,
    });
    let mut bytes = Vec::new();
    stream.read_to_end(&mut bytes).unwrap();
    let at = bytes.windows(4).position(|four| four == b"\r\n\r\n");
    let at = at.expect("a whole head");
    let head = String::from_utf8(bytes[..at].to_vec()).unwrap();
    let status = head.split(' ').nth(1).unwrap().parse().unwrap();
    (status, head, bytes[at + 4..].to_vec())
}

/// Something that begins as a PNG does, and holds a NUL and bytes that are not
/// text. Marks keep files too unlike to be taken for moves.
fn png(mark: u8) -> Vec<u8> {
    [&b"\x89PNG\r\n\x1a\n\0\0\xff"[..], &[mark; 64]].concat()
}

#[track_caller]
fn has(head: &str, line: &str) {
    assert!(head.lines().any(|found| found == line), "{line}: {head}");
}

#[track_caller]
fn picture(address: &Address, name: &str, kind: &str, content: &[u8]) {
    let (status, head, body) = raw(address, name);
    assert_eq!(status, 200, "{name}: {head}");
    has(&head, &format!("Content-Type: {kind}"));
    has(
        &head,
        "Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'",
    );
    has(&head, "X-Content-Type-Options: nosniff");
    has(&head, "Cross-Origin-Resource-Policy: same-origin");
    assert_eq!(head.matches("Content-Security-Policy").count(), 1, "{head}");
    assert_eq!(body, content, "{name}");
}

#[track_caller]
fn no_picture(address: &Address, name: &str) {
    let (status, head, body) = raw(address, name);
    assert_eq!(status, 404, "{name}: {head}");
    assert!(body.is_empty(), "{name}");
    assert!(head.contains("script-src 'self'"), "{head}");
}

#[test]
fn the_bytes_of_a_picture_are_sent_from_either_side() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("pictures");
    let write = |name: &str, content: &[u8]| fs::write(folder.join(name), content).unwrap();
    let svg = |colour: &str| format!("<svg fill=\"{colour}\"/>\n").into_bytes();
    write("a.PNG", &png(1));
    write("b.svg", &svg("red"));
    write("c-gone.png", &png(2));
    write("d-old.png", &png(3));
    write("e.txt", &png(4));
    write("f-page.png", b"<!doctype html><script>1</script>\n");
    std::os::unix::fs::symlink("a.PNG", folder.join("g-link.png")).unwrap();
    commit_all(&folder);
    write("a.PNG", &png(5));
    write("b.svg", &svg("blue"));
    fs::remove_file(folder.join("c-gone.png")).unwrap();
    fs::rename(folder.join("d-old.png"), folder.join("d-renamed.png")).unwrap();
    write("h-new.png", &png(6));
    let address = sandbox.open(&folder);

    let (number, files) = list(&address, "list");
    assert!(
        files.ends_with(
            "\"files\":[[\"a.PNG\",\"M\"],[\"b.svg\",\"M\"],[\"c-gone.png\",\"D\"],\
             [\"d-renamed.png\",\"Ru\",\"d-old.png\"],\"e.txt\",\"f-page.png\",\
             [\"g-link.png\",\".l\"],[\"h-new.png\",\"Nu\"]]}"
        ),
        "{files}"
    );
    let at = |rest: &str| format!("bytes/{number}/{rest}");
    picture(&address, &at("0/old"), "image/png", &png(1));
    picture(&address, &at("0/new"), "image/png", &png(5));
    picture(&address, &at("1/old"), "image/svg+xml", &svg("red"));
    picture(&address, &at("1/new"), "image/svg+xml", &svg("blue"));
    picture(&address, &at("2/old"), "image/png", &png(2));
    picture(&address, &at("3/old"), "image/png", &png(3));
    picture(&address, &at("3/new"), "image/png", &png(3));
    picture(&address, &at("7/new"), "image/png", &png(6));
    for rest in [
        "2/new", "7/old", "4/old", "4/new", "5/old", "5/new", "6/old", "6/new",
    ] {
        no_picture(&address, &at(rest));
    }
    // Only these two sides are routes.
    for rest in ["0/both", "0", "0/new/x"] {
        no_picture(&address, &at(rest));
    }
    for rest in ["8/new", "x/new"] {
        refused(&address, &at(rest), 409, "stale");
    }

    // Without the key, and through another folder's address.
    let wrong = address.path.replace(address.key(), &"0".repeat(32));
    let reply = get(address.port, &format!("{wrong}{}", at("0/new")));
    assert_eq!((reply.status, &*reply.body), (404, ""));
    let other = sandbox.open(&sandbox.folder("elsewhere"));
    refused(&other, &at("0/new"), 409, "stale");

    // A link that took a listed file's place is not followed.
    fs::remove_file(folder.join("h-new.png")).unwrap();
    std::os::unix::fs::symlink("a.PNG", folder.join("h-new.png")).unwrap();
    refused(&address, &at("7/new"), 409, "stale");
    // Nor is a file served that changed since the list.
    write("a.PNG", &png(7));
    refused(&address, &at("0/new"), 409, "stale");
    refused(&address, &at("0/old"), 409, "stale");
}

#[test]
fn a_picture_too_large_to_show_sends_no_bytes() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("large");
    let mut large = png(1);
    large.resize(2 * 1024 * 1024 + 1, 0);
    fs::write(folder.join("large.png"), &large).unwrap();
    commit_all(&folder);
    large.truncate(2 * 1024 * 1024);
    fs::write(folder.join("large.png"), &large).unwrap();
    let address = sandbox.open(&folder);
    let (number, _) = list(&address, "list");
    refused(&address, &format!("bytes/{number}/0/old"), 422, "too_large");
    picture(
        &address,
        &format!("bytes/{number}/0/new"),
        "image/png",
        &large,
    );
}

#[test]
fn the_bytes_of_fonts_and_pdfs_are_sent_under_the_files_policy() {
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("assets");
    let write = |name: &str, content: &[u8]| fs::write(folder.join(name), content).unwrap();
    write("a.woff", b"wOFFmade up");
    write("b.woff2", b"wOF2made up");
    write("c.ttf", b"\0\x01\0\0made up");
    write("d.otf", b"OTTOmade up");
    write("e.pdf", b"%PDF-1.7\nmade up\n");
    write("f.woff2", b"<script>1</script>");
    write("g.pdf", b"<!doctype html>");
    let address = sandbox.open(&folder);
    let (number, _) = list(&address, "list");
    for (at, kind, name) in [
        (0, "font/woff", "a.woff"),
        (1, "font/woff2", "b.woff2"),
        (2, "font/ttf", "c.ttf"),
        (3, "font/otf", "d.otf"),
        (4, "application/pdf", "e.pdf"),
    ] {
        let content = fs::read(folder.join(name)).unwrap();
        picture(
            &address,
            &format!("bytes/{number}/{at}/new"),
            kind,
            &content,
        );
    }
    for at in [5, 6] {
        no_picture(&address, &format!("bytes/{number}/{at}/new"));
    }
}

#[test]
fn only_a_pdf_may_be_larger_than_a_file_that_is_shown() {
    const LIMIT: usize = 20 * 1024 * 1024;
    let sandbox = Sandbox::new();
    let folder = sandbox.folder("papers");
    let mut pdf = b"%PDF-1.7\n".to_vec();
    pdf.resize(LIMIT + 1, b'a');
    fs::write(folder.join("large.pdf"), &pdf).unwrap();
    let mut font = b"wOF2".to_vec();
    font.resize(2 * 1024 * 1024 + 1, 0);
    fs::write(folder.join("large.woff2"), &font).unwrap();
    commit_all(&folder);
    pdf.truncate(LIMIT);
    fs::write(folder.join("large.pdf"), &pdf).unwrap();
    let address = sandbox.open(&folder);
    let (number, _) = list(&address, "list");
    let at = |rest: &str| format!("bytes/{number}/{rest}");

    refused(&address, &at("0/old"), 422, "too_large");
    refused(&address, &at("1/new"), 422, "too_large");
    // The text route keeps its limit.
    assert!(file(&address, number, 0).contains("\"limit\":2097152"));

    // Eight at once, with turns for two: the other six wait, and all are answered.
    thread::scope(|scope| {
        let asked: Vec<_> = (0..8)
            .map(|_| scope.spawn(|| raw(&address, &at("0/new"))))
            .collect();
        for asked in asked {
            let (status, head, body) = asked.join().unwrap();
            assert_eq!(status, 200, "{head}");
            has(&head, "Content-Type: application/pdf");
            assert!(body == pdf, "{}", body.len());
        }
    });
    // The turns came back.
    assert_eq!(raw(&address, &at("0/new")).0, 200);
}
