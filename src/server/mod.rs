//! The local page server.
//!
//! # Control protocol
//!
//! The command talks to the server over the Unix socket in the state folder,
//! one request per connection. Fields are separated by a NUL byte, with none at
//! the end. The sender ends its request by shutting down its write side, and
//! the reply ends when the server closes the connection.
//!
//! | Request            | Reply                                              |
//! |--------------------|----------------------------------------------------|
//! | `hello`            | `ok` NUL identity NUL port NUL key                 |
//! | `open` NUL path    | `ok` NUL address, or `err` NUL message             |
//! | `click` NUL path   | as `open`; also counts as a click for the entrance |
//! | `list`             | `ok`, then NUL path for each open folder           |
//! | `stop` NUL identity| `ok`, or `err` NUL message                         |
//!
//! The port is in decimal, the address is a whole `http://127.0.0.1:…/` URL,
//! and paths are raw bytes, which must be absolute. The identity of `stop` may
//! be empty (the request is then `stop` NUL); otherwise the server stops only
//! if it is its own. After `ok` to `stop` the socket is gone and the process is
//! exiting, but its lock and port may take a moment longer to be free.
//! Anything else gets `err` NUL message. A request that is too long or too slow
//! gets no reply.
//!
//! `hello`, `list` and `stop` must keep their form across builds, because a
//! command of another build relies on them to replace this one.

mod api;
pub mod client;
pub mod entrance;
pub mod http;
mod image;
mod pages;
pub mod state;

use std::ffi::OsStr;
use std::fs;
use std::io::{self, ErrorKind, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::io::FromRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

use self::entrance::{Decision, Entrance, FolderId, TabId, Timing};
use self::http::{Connection, ReadError, Response, Status};
use self::pages::Route;
use self::state::{Folders, Key, ServerLock, StateDir};

/// The most connections served at once, on each of the two listeners.
const MAX_CONNECTIONS: usize = 32;
/// The time for reading a web request, and again for writing its response.
const WEB_TIME: Duration = Duration::from_secs(5);
/// The time for reading a control request, and again for writing its reply.
const CONTROL_TIME: Duration = Duration::from_secs(2);
const MAX_CONTROL: usize = 8 * 1024;
/// How often a waiting tab is checked for having closed.
const POLL: Duration = Duration::from_millis(100);
const HTML: &str = "text/html; charset=utf-8";
const TEXT: &str = "text/plain; charset=utf-8";
const JSON: &str = "application/json";

/// How [`serve`] ended. A server that runs never returns: it ends with its
/// process.
#[derive(Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Another server holds the lock, so this one did nothing.
    AlreadyRunning,
}

struct Shared {
    key: Key,
    identity: String,
    port: u16,
    socket: PathBuf,
    start: Instant,
    state: Mutex<State>,
    /// Notified after any change to the entrance.
    changed: Condvar,
    api: api::Api,
}

struct State {
    folders: Folders,
    entrance: Entrance,
}

impl Shared {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// The entrance's clock. Read it only while holding the lock.
    fn now(&self) -> Duration {
        self.start.elapsed()
    }
}

/// Runs the server in the foreground on `127.0.0.1:port`, where 0 picks a free
/// port. The `stop` request ends the process with status 0.
///
/// The process moves to `/` and loses every `GIT_*` environment variable.
///
/// # Safety
///
/// No other thread may be running, because the environment is changed.
pub unsafe fn serve(port: u16) -> io::Result<Outcome> {
    let timing = timing(std::env::var_os("BRANCHPEEK_ENTRANCE_MS").as_deref())?;
    let state = StateDir::prepare(state::locate(|name| std::env::var_os(name))?)?;
    // The starting command may have handed over its lock and a listening
    // socket, so that a connection arriving before this process is up waits
    // in the queue instead of being refused.
    let (handed_lock, handed_web) = match Handover::take(&state, port)? {
        Some(handover) => (Some(handover.lock), Some(handover.web)),
        None => (None, None),
    };
    // Held until the process ends.
    let _lock = match handed_lock {
        Some(lock) => lock,
        None => match state.try_lock()? {
            Some(lock) => lock,
            None => return Ok(Outcome::AlreadyRunning),
        },
    };
    let key = state.key()?;
    let identity = state::program_identity()?;

    // TCP first, so that an answering socket means the page is ready.
    let web = match handed_web {
        Some(web) => web,
        None => TcpListener::bind((Ipv4Addr::LOCALHOST, port)).map_err(|e| {
            io::Error::new(
                e.kind(),
                format!(
                    "cannot listen on 127.0.0.1:{port}: {e}; \
                     choose another port with --port or BRANCHPEEK_PORT"
                ),
            )
        })?,
    };
    let port = web.local_addr()?.port();
    let socket = state.socket_path();
    match fs::remove_file(&socket) {
        Err(e) if e.kind() != ErrorKind::NotFound => return Err(e),
        _ => {}
    }
    let control = UnixListener::bind(&socket)?;

    std::env::set_current_dir("/")?;
    let git: Vec<_> = std::env::vars_os()
        .map(|(name, _)| name)
        .filter(|name| name.as_bytes().starts_with(b"GIT_"))
        .collect();
    for name in git {
        // SAFETY: the caller has started no other thread, and neither have we.
        unsafe { std::env::remove_var(name) };
    }

    let shared = Arc::new(Shared {
        key,
        identity,
        port,
        socket,
        start: Instant::now(),
        state: Mutex::new(State {
            folders: Folders::default(),
            entrance: Entrance::new(timing),
        }),
        changed: Condvar::new(),
        api: api::Api::default(),
    });
    let for_web = Arc::clone(&shared);
    thread::Builder::new().spawn(move || {
        accept(|| Ok(web.accept()?.0), move |stream| page(&for_web, stream));
    })?;
    accept(
        || Ok(control.accept()?.0),
        move |stream| command(&shared, stream),
    )
}

/// The lock and the listening socket the starting command handed over, so
/// that the port is already listening when the command returns.
struct Handover {
    lock: ServerLock,
    web: TcpListener,
}

impl Handover {
    /// Reads `BRANCHPEEK_HANDOVER`, or `None` when it is not set, in which
    /// case `serve` goes on as it always has. Sets both descriptors
    /// close-on-exec and removes the variable before any thread or git
    /// process can inherit them, then checks that the lock is the folder's
    /// and free to hold, and that the socket listens on 127.0.0.1 at the
    /// asked port.
    fn take(state: &StateDir, port: u16) -> io::Result<Option<Self>> {
        let Some(value) = std::env::var_os("BRANCHPEEK_HANDOVER") else {
            return Ok(None);
        };
        // SAFETY: the caller has started no other thread, and neither have we.
        unsafe { std::env::remove_var("BRANCHPEEK_HANDOVER") };
        let numbers: Option<[libc::c_int; 2]> = value.to_str().and_then(|value| {
            value
                .split(',')
                .map(|part| part.parse().ok())
                .collect::<Option<Vec<_>>>()
                .and_then(|numbers| numbers.try_into().ok())
        });
        let Some([lock_fd, web_fd]) = numbers else {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                "BRANCHPEEK_HANDOVER must be two descriptor numbers",
            ));
        };
        if lock_fd < 3 || web_fd < 3 || lock_fd == web_fd {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                "BRANCHPEEK_HANDOVER must name two descriptors of its own",
            ));
        }
        for fd in [lock_fd, web_fd] {
            // SAFETY: both are descriptors of this process.
            if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } == -1 {
                return Err(io::Error::last_os_error());
            }
        }
        let lock = state.adopt_lock(lock_fd)?;
        // SAFETY: the descriptor is this process's, and nothing else uses
        // it; ownership passes to the listener, which closes it when
        // dropped.
        let web = unsafe { TcpListener::from_raw_fd(web_fd) };
        let address = web.local_addr()?;
        if address.ip() != Ipv4Addr::LOCALHOST {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                format!(
                    "the handed-over socket is not on 127.0.0.1 but {}",
                    address.ip()
                ),
            ));
        }
        if port != 0 && address.port() != port {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                format!(
                    "the handed-over socket is on port {}, not {port}",
                    address.port()
                ),
            ));
        }
        // Listening, so that a socket only connected to something is
        // refused rather than accepted on forever.
        let mut listening: libc::c_int = 0;
        let mut length = std::mem::size_of::<libc::c_int>() as libc::socklen_t;
        // SAFETY: `listening` and `length` live through the call.
        if unsafe {
            libc::getsockopt(
                web_fd,
                libc::SOL_SOCKET,
                libc::SO_ACCEPTCONN,
                &mut listening as *mut libc::c_int as *mut libc::c_void,
                &mut length,
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        if listening == 0 {
            return Err(io::Error::new(
                ErrorKind::InvalidInput,
                "the handed-over socket is not listening",
            ));
        }
        Ok(Some(Self { lock, web }))
    }
}

/// The entrance timing: the default, or `settle,lookback,wait` in milliseconds
/// for tests.
fn timing(value: Option<&OsStr>) -> io::Result<Timing> {
    let Some(value) = value else {
        return Ok(Timing::default());
    };
    let parts: Option<Vec<Duration>> = value.to_str().and_then(|value| {
        value
            .split(',')
            .map(|part| part.parse().ok().map(Duration::from_millis))
            .collect()
    });
    match parts.as_deref() {
        Some(&[settle, lookback, wait]) => Ok(Timing {
            settle,
            lookback,
            wait,
        }),
        _ => Err(io::Error::new(
            ErrorKind::InvalidInput,
            "BRANCHPEEK_ENTRANCE_MS must be settle,lookback,wait in milliseconds",
        )),
    }
}

/// Serves each connection on its own thread, and closes those over the cap.
fn accept<S: Send + 'static>(
    next: impl Fn() -> io::Result<S>,
    serve: impl Fn(S) + Send + Sync + 'static,
) -> ! {
    let serve = Arc::new(serve);
    // Each connection's thread holds one clone, dropped even if it panics.
    let open = Arc::new(());
    loop {
        let Ok(stream) = next() else {
            // Such as no free file descriptor: wait rather than spin.
            thread::sleep(POLL);
            continue;
        };
        if Arc::strong_count(&open) > MAX_CONNECTIONS {
            continue;
        }
        let (serve, held) = (Arc::clone(&serve), Arc::clone(&open));
        // A failure drops the stream, which is all there is to do.
        let _ = thread::Builder::new().spawn(move || {
            serve(stream);
            drop(held);
        });
    }
}

/// One web connection.
fn page(shared: &Shared, mut stream: TcpStream) {
    let response = match http::read_request(&mut stream, WEB_TIME) {
        Ok(request) => {
            let (route, right_key) = pages::route(&request.target, &shared.key);
            // Only our own page asks these, so no other site may.
            let right_key = right_key && !matches!(route, Route::Enter | Route::Listen(_));
            match http::check(&request, right_key) {
                Err(http::Refusal::Forbidden) => Response::empty(Status::Forbidden),
                Err(http::Refusal::Method) => Response::empty(Status::MethodNotAllowed),
                Ok(()) => {
                    let answer = match route {
                        Route::Enter => enter(shared, &stream),
                        Route::Listen(since) => listen(shared, &stream, since),
                        _ => Some(respond(shared, &route)),
                    };
                    let Some(response) = answer else {
                        return;
                    };
                    response
                }
            }
        }
        Err(ReadError::Bad) => Response::empty(Status::BadRequest),
        Err(ReadError::Closed) => return,
    };
    let written = http::write_response(&mut stream, &response, WEB_TIME);
    // Not kept while the connection closes.
    drop(response);
    if written.is_ok() {
        http::close(stream, WEB_TIME);
    }
}

/// Every route that is answered at once.
fn respond(shared: &Shared, route: &Route) -> Response {
    let found = |id: &str| -> Option<(FolderId, PathBuf)> {
        let id = pages::parse_id(id)?;
        Some((id, shared.lock().folders.path(id)?.to_owned()))
    };
    let response = match *route {
        Route::Script => Some(Response::content(
            "text/javascript; charset=utf-8",
            crate::MAIN_JS,
        )),
        Route::Style => Some(Response::content(
            "text/css; charset=utf-8",
            crate::STYLE_CSS,
        )),
        Route::Licences => Some(Response::content(TEXT, crate::NOTICES)),
        Route::OpenScript => Some(Response::content(
            "text/javascript; charset=utf-8",
            crate::OPEN_JS,
        )),
        Route::Worker => Some(Response::content(
            "text/javascript; charset=utf-8",
            crate::LEX_WORKER_JS,
        )),
        Route::Diagram => Some(Response::frame(
            HTML,
            crate::DIAGRAM_HTML_GZ,
            crate::DIAGRAM_CSP,
        )),
        Route::Html => Some(Response::frame(
            HTML,
            crate::HTML_FRAME_GZ,
            crate::HTML_FRAME_CSP,
        )),
        Route::Pdf => Some(Response::frame(
            HTML,
            crate::PDF_FRAME_GZ,
            crate::PDF_FRAME_CSP,
        )),
        Route::Opening => Some(Response::content(HTML, pages::opening())),
        Route::List => {
            // Taken first, so that the state is not held while the list is made.
            let open = open_folders(&shared.lock());
            Some(Response::content(HTML, pages::list(&shared.key, &open)))
        }
        Route::Bare(id) => {
            found(id).map(|(id, _)| Response::redirect(pages::folder_address(&shared.key, id)))
        }
        Route::Page(id) => found(id).map(|_| Response::content(HTML, crate::INDEX_HTML)),
        Route::Data(id, ref data) => return api::respond(shared, pages::parse_id(id), data),
        Route::Enter | Route::Listen(_) | Route::Missing => {
            return Response::empty(Status::NotFound);
        }
    };
    response.unwrap_or_else(|| {
        let mut response = Response::content(
            TEXT,
            "This folder is not open. Run `branchpeek` in that folder, then reload.\n",
        );
        response.status = Status::NotFound;
        response
    })
}

/// The open folders, copied so that the list is made without holding the state.
fn open_folders(state: &State) -> Vec<(FolderId, PathBuf)> {
    let folders = state.folders.iter();
    folders.map(|(id, path)| (id, path.to_owned())).collect()
}

/// Holds a new tab until the entrance decides, then says where to go or what
/// to list. `None` if the tab closed.
fn enter(shared: &Shared, stream: &TcpStream) -> Option<Response> {
    let mut state = shared.lock();
    let tab = state.entrance.arrive(shared.now());
    shared.changed.notify_all();
    let (state, decision) = hold(shared, stream, state, tab)?;
    let clicked = match decision {
        Decision::Go(id) => return Some(go(shared, id)),
        Decision::List(clicked) => clicked,
        _ => Vec::new(),
    };
    // The mark and the list are of one moment: a later click is heard.
    let since = state.entrance.mark();
    let open = open_folders(&state);
    drop(state);
    let list = pages::list_json(&shared.key, &open, &clicked, since);
    Some(Response::content(JSON, list))
}

/// Holds a tab that shows the list until a click made after `since` sends it
/// somewhere, or for a minute.
fn listen(shared: &Shared, stream: &TcpStream, since: &str) -> Option<Response> {
    let Ok(since) = since.parse() else {
        return Some(Response::empty(Status::NotFound));
    };
    let mut state = shared.lock();
    let tab = state.entrance.listen(since, shared.now());
    shared.changed.notify_all();
    let decision = hold(shared, stream, state, tab)?.1;
    Some(match decision {
        Decision::Go(id) => go(shared, id),
        _ => Response::content(JSON, "{\"wait\":false}"),
    })
}

fn go(shared: &Shared, id: FolderId) -> Response {
    // A folder's address has nothing to escape.
    let address = pages::folder_address(&shared.key, id);
    Response::content(JSON, format!("{{\"go\":\"{address}\"}}"))
}

/// Waits until the entrance decides about `tab`. `None` if it closed first.
fn hold<'a>(
    shared: &'a Shared,
    stream: &TcpStream,
    mut state: MutexGuard<'a, State>,
    tab: TabId,
) -> Option<(MutexGuard<'a, State>, Decision)> {
    loop {
        let now = shared.now();
        match state.entrance.evaluate(tab, now) {
            Decision::Wait(until) => {
                let time = until.saturating_sub(now).min(POLL);
                let (waited, _) = shared
                    .changed
                    .wait_timeout(state, time)
                    .unwrap_or_else(PoisonError::into_inner);
                drop(waited);
                // Checked after waking and before deciding, so that a closed
                // tab does not take the click that woke it.
                let open = still_open(stream);
                state = shared.lock();
                if !open {
                    state.entrance.leave(tab);
                    shared.changed.notify_all();
                    return None;
                }
            }
            decision => {
                shared.changed.notify_all();
                return Some((state, decision));
            }
        }
    }
}

/// Whether the other side still waits, without blocking. Anything it sends after
/// its request also ends the wait.
fn still_open(stream: &TcpStream) -> bool {
    if stream.set_nonblocking(true).is_err() {
        return false;
    }
    let peeked = stream.peek(&mut [0]);
    stream.set_nonblocking(false).is_ok()
        && matches!(peeked, Err(e) if e.kind() == ErrorKind::WouldBlock)
}

impl Connection for UnixStream {
    fn limit(&mut self, time: Duration) -> io::Result<()> {
        self.set_read_timeout(Some(time))?;
        self.set_write_timeout(Some(time))
    }
}

/// Reads a control request to its end, if it is short and quick enough.
fn read_command(stream: &mut UnixStream) -> Option<Vec<u8>> {
    let deadline = Instant::now() + CONTROL_TIME;
    let mut request = Vec::new();
    let mut buffer = [0; 1024];
    loop {
        let left = deadline.checked_duration_since(Instant::now())?;
        stream.limit(left.max(Duration::from_millis(1))).ok()?;
        match stream.read(&mut buffer) {
            Ok(0) => return Some(request),
            Ok(n) => request.extend_from_slice(&buffer[..n]),
            Err(e) if e.kind() == ErrorKind::Interrupted => {}
            Err(_) => return None,
        }
        if request.len() > MAX_CONTROL {
            return None;
        }
    }
}

/// One control connection.
fn command(shared: &Shared, mut stream: UnixStream) {
    let Some(request) = read_command(&mut stream) else {
        return;
    };
    let fields: Vec<&[u8]> = request.split(|&b| b == 0).collect();
    let mut stop = false;
    let reply = match fields[..] {
        [b"hello"] => [
            b"ok".as_slice(),
            shared.identity.as_bytes(),
            shared.port.to_string().as_bytes(),
            shared.key.as_str().as_bytes(),
        ]
        .join(&0),
        [verb @ (b"open" | b"click"), path] => {
            match open(shared, Path::new(OsStr::from_bytes(path)), verb == b"click") {
                Ok(address) => [b"ok".as_slice(), address.as_bytes()].join(&0),
                Err(e) => error(&e.to_string()),
            }
        }
        [b"list"] => {
            let state = shared.lock();
            let mut reply = b"ok".to_vec();
            for (_, path) in state.folders.iter() {
                reply.push(0);
                reply.extend_from_slice(path.as_os_str().as_bytes());
            }
            reply
        }
        [b"stop", identity] => {
            if identity.is_empty() || identity == shared.identity.as_bytes() {
                stop = true;
                // Gone before the reply, so no one finds a server that is leaving.
                let _ = fs::remove_file(&shared.socket);
                b"ok".to_vec()
            } else {
                error("not stopped: the server is another build")
            }
        }
        _ => error("unknown request"),
    };
    if stream.limit(CONTROL_TIME).is_ok() {
        let _ = stream.write_all(&reply);
    }
    if stop {
        std::process::exit(0);
    }
}

fn error(message: &str) -> Vec<u8> {
    [b"err".as_slice(), message.as_bytes()].join(&0)
}

/// Opens a folder, counts the click if it is one, and gives its whole address.
fn open(shared: &Shared, folder: &Path, click: bool) -> io::Result<String> {
    if !folder.is_absolute() {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            format!("not an absolute path: {}", folder.display()),
        ));
    }
    let mut state = shared.lock();
    let id = state.folders.open(folder)?;
    if click {
        let now = shared.now();
        state.entrance.click(id, now);
        shared.changed.notify_all();
    }
    Ok(format!(
        "http://127.0.0.1:{}{}",
        shared.port,
        pages::folder_address(&shared.key, id)
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_entrance_timing_can_be_set() {
        let set = timing(Some(OsStr::new("1,20,300"))).unwrap();
        let ms = Duration::from_millis;
        assert_eq!(
            (set.settle, set.lookback, set.wait),
            (ms(1), ms(20), ms(300))
        );
        assert_eq!(timing(None).unwrap().wait, Timing::default().wait);
        for bad in ["", "1,2", "1,2,3,4", "1,2,x", "-1,2,3"] {
            assert!(timing(Some(OsStr::new(bad))).is_err(), "{bad}");
        }
    }
}
