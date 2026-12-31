//! One request per connection: reading it, the safety checks, and the response.

use std::io::{self, Read, Write};
use std::net::{Shutdown, TcpStream};
use std::time::{Duration, Instant};

/// The most bytes a request head may hold, its final empty line included.
pub const MAX_HEAD: usize = 8 * 1024;
/// The most header lines in a request.
pub const MAX_HEADERS: usize = 64;

/// A connection whose reads and writes can each be given a time limit.
pub trait Connection: Read + Write {
    /// Bounds the next read or write. Never called with zero.
    fn limit(&mut self, time: Duration) -> io::Result<()>;
}

impl Connection for TcpStream {
    fn limit(&mut self, time: Duration) -> io::Result<()> {
        self.set_read_timeout(Some(time))?;
        self.set_write_timeout(Some(time))
    }
}

/// A request whose head was well formed. It has no body.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Request {
    pub method: String,
    /// The request target, such as `/main.js`, exactly as sent.
    pub target: String,
    host: String,
    origin: Option<String>,
    fetch_site: Option<String>,
    fetch_mode: Option<String>,
    fetch_dest: Option<String>,
}

/// Why no request was read.
#[derive(Debug, PartialEq, Eq)]
pub enum ReadError {
    /// Answer [`Status::BadRequest`].
    Bad,
    /// Too slow, closed or broken: drop the connection.
    Closed,
}

/// Reads one request head, within `time` in all, however slowly it arrives.
pub fn read_request(from: &mut impl Connection, time: Duration) -> Result<Request, ReadError> {
    let deadline = Instant::now() + time;
    let mut head = [0; MAX_HEAD];
    let mut len = 0;
    loop {
        if len == head.len() {
            return Err(ReadError::Bad);
        }
        let left = remaining(deadline).ok_or(ReadError::Closed)?;
        from.limit(left).map_err(|_| ReadError::Closed)?;
        match from.read(&mut head[len..]) {
            Ok(0) => return Err(ReadError::Closed),
            Ok(n) => len += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return Err(ReadError::Closed),
        }
        // A bare CR or LF can never become valid, so refuse it without waiting.
        let so_far = &head[..len];
        for (i, &byte) in so_far.iter().enumerate() {
            let bare_lf = byte == b'\n' && (i == 0 || so_far[i - 1] != b'\r');
            let bare_cr = byte == b'\r' && so_far.get(i + 1).is_some_and(|&next| next != b'\n');
            if bare_lf || bare_cr {
                return Err(ReadError::Bad);
            }
        }
        if let Some(end) = so_far.windows(4).position(|w| w == b"\r\n\r\n") {
            if end + 4 != len {
                return Err(ReadError::Bad);
            }
            return parse(&so_far[..end]).ok_or(ReadError::Bad);
        }
    }
}

fn remaining(deadline: Instant) -> Option<Duration> {
    let left = deadline.saturating_duration_since(Instant::now());
    (!left.is_zero()).then_some(left)
}

/// Parses the head without its final empty line. CR and LF are known to pair.
fn parse(head: &[u8]) -> Option<Request> {
    let allowed = |b: u8| matches!(b, b'\t' | b'\r' | b'\n' | b' '..=b'~' | 0x80..);
    if !head.iter().all(|&b| allowed(b)) {
        return None;
    }
    let mut lines = std::str::from_utf8(head).ok()?.split("\r\n");

    let mut parts = lines.next()?.split(' ');
    let (method, target, version) = (parts.next()?, parts.next()?, parts.next()?);
    if parts.next().is_some()
        || !is_token(method)
        || !target.starts_with('/')
        || !target.bytes().all(|b| b.is_ascii_graphic())
        || !matches!(version, "HTTP/1.1" | "HTTP/1.0")
    {
        return None;
    }

    let mut host = None;
    let mut fetch_user = None;
    let mut request = Request {
        method: method.to_owned(),
        target: target.to_owned(),
        ..Request::default()
    };
    for (count, line) in lines.enumerate() {
        // A folded line starts with a space, so its name is not a token.
        let (name, value) = line.split_once(':')?;
        if count >= MAX_HEADERS || !is_token(name) {
            return None;
        }
        let value = value.trim_matches([' ', '\t']).to_owned();
        let slot = match name.to_ascii_lowercase().as_str() {
            "content-length" | "transfer-encoding" => return None,
            "host" => &mut host,
            "origin" => &mut request.origin,
            "sec-fetch-site" => &mut request.fetch_site,
            "sec-fetch-mode" => &mut request.fetch_mode,
            "sec-fetch-dest" => &mut request.fetch_dest,
            // Unused, but like the others it may only come once.
            "sec-fetch-user" => &mut fetch_user,
            _ => continue,
        };
        if slot.replace(value).is_some() {
            return None;
        }
    }
    request.host = host?;
    Some(request)
}

fn is_token(text: &str) -> bool {
    !text.is_empty()
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b))
}

/// Why a request is not served.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// Answer [`Status::Forbidden`].
    Forbidden,
    /// Answer [`Status::MethodNotAllowed`].
    Method,
}

/// Refuses requests that are not a `GET` from this machine's own page.
/// `right_key` says whether the target holds the right key: only then may
/// another site or app open it, and only as a top-level page.
pub fn check(request: &Request, right_key: bool) -> Result<(), Refusal> {
    if !local_host(&request.host) {
        return Err(Refusal::Forbidden);
    }
    // Browsers send `Origin` as scheme and host; this server speaks only HTTP.
    if let Some(origin) = &request.origin
        && !origin
            .strip_prefix("http://")
            .is_some_and(|o| o.eq_ignore_ascii_case(&request.host))
    {
        return Err(Refusal::Forbidden);
    }
    let visit = request.fetch_mode.as_deref() == Some("navigate")
        && request.fetch_dest.as_deref() == Some("document");
    match request.fetch_site.as_deref() {
        None | Some("none" | "same-origin") => {}
        Some("cross-site" | "same-site") if visit && right_key => {}
        Some(_) => return Err(Refusal::Forbidden),
    }
    if request.method != "GET" {
        return Err(Refusal::Method);
    }
    Ok(())
}

/// Whether `Host` names this machine, with any port.
fn local_host(host: &str) -> bool {
    ["127.0.0.1", "localhost", "[::1]"].iter().any(|name| {
        let Some((start, rest)) = host.split_at_checked(name.len()) else {
            return false;
        };
        start.eq_ignore_ascii_case(name)
            && (rest.is_empty()
                || rest.strip_prefix(':').is_some_and(|port| {
                    port.bytes().all(|b| b.is_ascii_digit()) && port.parse::<u16>().is_ok()
                }))
    })
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Ok,
    SeeOther,
    BadRequest,
    Forbidden,
    NotFound,
    MethodNotAllowed,
    Conflict,
    Gone,
    Unprocessable,
    InternalError,
    Unavailable,
    GatewayTimeout,
}

impl Status {
    fn line(self) -> &'static str {
        match self {
            Self::Ok => "200 OK",
            Self::SeeOther => "303 See Other",
            Self::BadRequest => "400 Bad Request",
            Self::Forbidden => "403 Forbidden",
            Self::NotFound => "404 Not Found",
            Self::MethodNotAllowed => "405 Method Not Allowed",
            Self::Conflict => "409 Conflict",
            Self::Gone => "410 Gone",
            Self::Unprocessable => "422 Unprocessable Content",
            Self::InternalError => "500 Internal Server Error",
            Self::Unavailable => "503 Service Unavailable",
            Self::GatewayTimeout => "504 Gateway Timeout",
        }
    }
}

// `style-src-attr 'unsafe-inline'`: the diff component writes token colours and
// grid spans as `style` attributes. Style elements stay limited to our own.
const PAGE_POLICY: &str = "default-src 'none'; script-src 'self'; \
style-src 'self'; style-src-attr 'unsafe-inline'; connect-src 'self'; img-src 'self'; frame-src 'self'; base-uri 'none'; form-action 'none'; \
frame-ancestors 'none'";

/// For bytes from the repository: opened by itself, such a response runs
/// nothing and loads nothing.
const FILE_POLICY: &str = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

/// Sent with every response, next to its policy and who may frame it.
const SECURITY_HEADERS: &str = "\
X-Content-Type-Options: nosniff\r\n\
Cache-Control: no-store\r\n\
Referrer-Policy: no-referrer\r\n\
Cross-Origin-Resource-Policy: same-origin\r\n\
Cross-Origin-Opener-Policy: same-origin\r\n";

pub struct Response {
    pub status: Status,
    /// The content type, when there is a body.
    pub content_type: Option<&'static str>,
    /// Where a [`Status::SeeOther`] goes. Never taken from a request.
    pub location: Option<String>,
    pub body: Vec<u8>,
    /// The `Content-Security-Policy`.
    policy: &'static str,
    /// The `X-Frame-Options`.
    framing: &'static str,
    /// Whether the body is compressed with gzip.
    gzip: bool,
    /// Given back when the response is dropped, so that what bounds how many
    /// large bodies there are counts them until they are written.
    pub held: Option<Box<dyn std::any::Any + Send>>,
}

impl Response {
    /// A response with no content, as every refusal is.
    pub fn empty(status: Status) -> Self {
        Self {
            status,
            content_type: None,
            location: None,
            body: Vec::new(),
            policy: PAGE_POLICY,
            framing: "DENY",
            gzip: false,
            held: None,
        }
    }

    /// A file of the repository as it is.
    pub fn file(content_type: &'static str, body: Vec<u8>) -> Self {
        Self {
            policy: FILE_POLICY,
            ..Self::content(content_type, body)
        }
    }

    /// A compressed document that our own page puts in a frame. `policy` must
    /// keep it apart from that page.
    pub fn frame(content_type: &'static str, gzipped: &[u8], policy: &'static str) -> Self {
        Self {
            policy,
            framing: "SAMEORIGIN",
            gzip: true,
            ..Self::content(content_type, gzipped)
        }
    }

    pub fn content(content_type: &'static str, body: impl Into<Vec<u8>>) -> Self {
        Self {
            content_type: Some(content_type),
            body: body.into(),
            ..Self::empty(Status::Ok)
        }
    }

    pub fn redirect(location: String) -> Self {
        Self {
            location: Some(location),
            ..Self::empty(Status::SeeOther)
        }
    }

    fn head(&self) -> Vec<u8> {
        let mut head = format!(
            "HTTP/1.1 {}\r\nContent-Security-Policy: {}\r\n{SECURITY_HEADERS}X-Frame-Options: {}\r\nConnection: close\r\nContent-Length: {}\r\n",
            self.status.line(),
            self.policy,
            self.framing,
            self.body.len()
        );
        if let Some(content_type) = self.content_type {
            head += &format!("Content-Type: {content_type}\r\n");
        }
        if self.gzip {
            head += "Content-Encoding: gzip\r\n";
        }
        // A framed document draws a file's own markup: no names of the hosts
        // it mentions are looked up.
        if self.framing == "SAMEORIGIN" {
            head += "X-DNS-Prefetch-Control: off\r\n";
        }
        if let Some(location) = &self.location {
            debug_assert!(!location.contains(['\r', '\n']));
            head += &format!("Location: {location}\r\n");
        }
        if self.status == Status::MethodNotAllowed {
            head += "Allow: GET\r\n";
        }
        head += "\r\n";
        head.into_bytes()
    }
}

/// The largest body that is copied to be written with its head.
const WITH_HEAD: usize = 64 * 1024;

/// Writes the response, within `time` in all.
pub fn write_response(
    to: &mut impl Connection,
    response: &Response,
    time: Duration,
) -> io::Result<()> {
    let deadline = Instant::now() + time;
    let mut head = response.head();
    // A small body goes with its head, in one write. A large one is not copied.
    let mut body = &response.body[..];
    if body.len() <= WITH_HEAD {
        head.extend_from_slice(body);
        body = &[];
    }
    for mut rest in [&head[..], body] {
        while !rest.is_empty() {
            let left = remaining(deadline).ok_or(io::ErrorKind::TimedOut)?;
            to.limit(left)?;
            match to.write(rest) {
                Ok(0) => return Err(io::ErrorKind::WriteZero.into()),
                Ok(n) => rest = &rest[n..],
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
            }
        }
    }
    to.flush()
}

/// Closes after a response. Closing with unread input resets the connection,
/// which can lose the response, so this ends our side and then discards what
/// the other side still sends, within `time` and a few buffers.
pub fn close(mut stream: TcpStream, time: Duration) {
    if stream.shutdown(Shutdown::Write).is_err() {
        return;
    }
    let deadline = Instant::now() + time;
    let mut unread = [0; 4096];
    for _ in 0..16 {
        let Some(left) = remaining(deadline) else {
            return;
        };
        if stream.limit(left).is_err() || !matches!(stream.read(&mut unread), Ok(1..)) {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    const TIME: Duration = Duration::from_secs(5);

    /// Gives its chunks one read at a time, and collects what is written.
    #[derive(Default)]
    struct Chunks {
        input: Vec<Vec<u8>>,
        output: Vec<u8>,
    }

    impl Read for Chunks {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            if self.input.is_empty() {
                return Ok(0);
            }
            let mut chunk = self.input.remove(0);
            let n = chunk.len().min(buffer.len());
            buffer[..n].copy_from_slice(&chunk[..n]);
            if n < chunk.len() {
                self.input.insert(0, chunk.split_off(n));
            }
            Ok(n)
        }
    }

    impl Write for Chunks {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            self.output.extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    impl Connection for Chunks {
        fn limit(&mut self, _: Duration) -> io::Result<()> {
            Ok(())
        }
    }

    fn read(chunks: &[&[u8]]) -> Result<Request, ReadError> {
        let mut from = Chunks {
            input: chunks.iter().map(|c| c.to_vec()).collect(),
            ..Chunks::default()
        };
        read_request(&mut from, TIME)
    }

    fn head(headers: &str) -> Vec<u8> {
        format!("GET /a HTTP/1.1\r\n{headers}\r\n").into_bytes()
    }

    fn with(headers: &str) -> Request {
        read(&[&head(&format!("Host: localhost:7420\r\n{headers}"))]).unwrap()
    }

    #[test]
    fn reads_a_request_however_it_is_split() {
        let bytes = head("Host: 127.0.0.1:7420\r\nAccept:\t*/* \r\n");
        let whole = read(&[&bytes]).unwrap();
        assert_eq!((&*whole.method, &*whole.target), ("GET", "/a"));
        assert_eq!(whole.host, "127.0.0.1:7420");
        for at in 1..bytes.len() {
            let (start, end) = bytes.split_at(at);
            assert_eq!(read(&[start, end]).as_ref(), Ok(&whole), "split at {at}");
        }
        let single: Vec<&[u8]> = bytes.chunks(1).collect();
        assert_eq!(read(&single), Ok(whole));
    }

    #[test]
    fn refuses_broken_requests() {
        let broken = [
            "GET /a HTTP/1.1\nHost: localhost\n\n",
            "GET /a HTTP/1.1\r\nHost: localhost\n\r\n",
            "GET /a HTTP/1.1\r\nHost: local\rhost\r\n\r\n",
            "\r\nGET /a HTTP/1.1\r\nHost: localhost\r\n\r\n",
            "GET /a HTTP/1.1\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\nhost: localhost\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost : localhost\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\n folded\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\n\tfolded: x\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\nnocolon\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\n: empty\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\nX: \0\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\nX: \x7f\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\nContent-Length: 0\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\ntransfer-encoding: chunked\r\n\r\n",
            "GET /a HTTP/1.1\r\nHost: localhost\r\n\r\nmore",
            "GET /a HTTP/1.1\r\nHost: localhost\r\n\r\n\r\n",
            "GET /a\r\nHost: localhost\r\n\r\n",
            "GET  /a HTTP/1.1\r\nHost: localhost\r\n\r\n",
            "GET a HTTP/1.1\r\nHost: localhost\r\n\r\n",
            "GET http://localhost/a HTTP/1.1\r\nHost: localhost\r\n\r\n",
            "GET /a\tb HTTP/1.1\r\nHost: localhost\r\n\r\n",
            "GET /a HTTP/2\r\nHost: localhost\r\n\r\n",
        ];
        for request in broken {
            assert_eq!(
                read(&[request.as_bytes()]),
                Err(ReadError::Bad),
                "{request:?}"
            );
        }
        for name in [
            "Origin",
            "Sec-Fetch-Site",
            "Sec-Fetch-Mode",
            "Sec-Fetch-Dest",
            "Sec-Fetch-User",
        ] {
            let twice = head(&format!("Host: localhost\r\n{name}: a\r\n{name}: a\r\n"));
            assert_eq!(read(&[&twice]), Err(ReadError::Bad), "{name}");
        }
        assert_eq!(read(&[b"GET /a HTTP/1.1\r\n"]), Err(ReadError::Closed));
    }

    #[test]
    fn limits_the_size_and_number_of_headers() {
        let sized = |size: usize| {
            let fill = size - head("Host: localhost\r\nX: \r\n").len();
            head(&format!("Host: localhost\r\nX: {}\r\n", "a".repeat(fill)))
        };
        assert!(read(&[&sized(MAX_HEAD)]).is_ok());
        assert_eq!(read(&[&sized(MAX_HEAD + 1)]), Err(ReadError::Bad));

        let many = |n: usize| head(&format!("Host: localhost\r\n{}", "X: a\r\n".repeat(n - 1)));
        assert!(read(&[&many(MAX_HEADERS)]).is_ok());
        assert_eq!(read(&[&many(MAX_HEADERS + 1)]), Err(ReadError::Bad));
    }

    fn pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        (client, listener.accept().unwrap().0)
    }

    #[test]
    fn a_slow_sender_does_not_extend_the_deadline() {
        let (mut client, mut server) = pair();
        client.set_nodelay(true).unwrap();
        // One byte at a time, each well within the deadline, for far longer
        // than it. The send fails once the server has closed.
        let sender = thread::spawn(move || {
            let start = Instant::now();
            while start.elapsed() < TIME && client.write_all(b"a").is_ok() {
                thread::sleep(Duration::from_millis(10));
            }
        });
        let start = Instant::now();
        let result = read_request(&mut server, Duration::from_millis(100));
        assert_eq!(result, Err(ReadError::Closed));
        assert!(start.elapsed() < Duration::from_secs(2));
        drop(server);
        sender.join().unwrap();
    }

    #[test]
    fn a_silent_client_and_a_stuck_reader_time_out() {
        let (_client, mut server) = pair();
        let short = Duration::from_millis(100);
        assert_eq!(read_request(&mut server, short), Err(ReadError::Closed));
        // Larger than the socket buffers, and the client reads nothing.
        let large = Response::content("text/plain", vec![0; 64 << 20]);
        assert!(write_response(&mut server, &large, short).is_err());
    }

    #[test]
    fn the_response_survives_unread_input() {
        let (mut client, mut server) = pair();
        client.write_all(&[b'\n'; 3 * MAX_HEAD]).unwrap();
        client.shutdown(Shutdown::Write).unwrap();
        assert_eq!(read_request(&mut server, TIME), Err(ReadError::Bad));
        let response = Response::empty(Status::BadRequest);
        write_response(&mut server, &response, TIME).unwrap();
        close(server, TIME);
        let mut got = Vec::new();
        client.read_to_end(&mut got).unwrap();
        let mut whole = response.head();
        whole.extend_from_slice(&response.body);
        assert_eq!(got, whole);
    }

    #[test]
    fn host_must_name_this_machine() {
        let ask = |host: &str| check(&read(&[&head(&format!("Host: {host}\r\n"))]).unwrap(), true);
        for host in [
            "127.0.0.1",
            "127.0.0.1:7420",
            "localhost",
            "LocalHost:80",
            "[::1]",
            "[::1]:65535",
        ] {
            assert_eq!(ask(host), Ok(()), "{host}");
        }
        for host in [
            "",
            "example.test",
            "localhost.example.test",
            "127.0.0.1.example.test:80",
            "user:localhost",
            "127.0.0.2",
            "::1",
            "localhost:",
            "localhost:+80",
            "localhost:65536",
            "localhost:80:80",
            "localhost.",
        ] {
            assert_eq!(ask(host), Err(Refusal::Forbidden), "{host}");
        }
    }

    #[test]
    fn origin_must_match_the_host() {
        let ok = with("Origin: http://localhost:7420\r\n");
        assert_eq!(check(&ok, false), Ok(()));
        for origin in [
            "null",
            "",
            "http://localhost",
            "http://localhost:1",
            "https://localhost:7420",
            "http://127.0.0.1:7420",
            "http://example.test",
        ] {
            let request = with(&format!("Origin: {origin}\r\n"));
            assert_eq!(check(&request, true), Err(Refusal::Forbidden), "{origin}");
        }
    }

    #[test]
    fn other_sites_may_only_visit_with_the_key() {
        let fetch = |site: &str, mode: &str, dest: &str| {
            with(&format!(
                "Sec-Fetch-Site: {site}\r\nSec-Fetch-Mode: {mode}\r\nSec-Fetch-Dest: {dest}\r\n"
            ))
        };
        for site in ["none", "same-origin"] {
            assert_eq!(check(&fetch(site, "cors", "empty"), false), Ok(()));
        }
        for site in ["cross-site", "same-site"] {
            let visit = fetch(site, "navigate", "document");
            assert_eq!(check(&visit, true), Ok(()));
            assert_eq!(check(&visit, false), Err(Refusal::Forbidden));
            for (mode, dest) in [
                ("navigate", "iframe"),
                ("cors", "empty"),
                ("no-cors", "script"),
                ("no-cors", "document"),
            ] {
                let other = fetch(site, mode, dest);
                assert_eq!(check(&other, true), Err(Refusal::Forbidden));
            }
            let bare = with(&format!("Sec-Fetch-Site: {site}\r\n"));
            assert_eq!(check(&bare, true), Err(Refusal::Forbidden));
        }
        let unknown = fetch("other", "navigate", "document");
        assert_eq!(check(&unknown, true), Err(Refusal::Forbidden));
    }

    #[test]
    fn only_get_is_allowed() {
        for method in ["HEAD", "POST", "OPTIONS", "get"] {
            let bytes = format!("{method} /a HTTP/1.1\r\nHost: localhost\r\n\r\n");
            let request = read(&[bytes.as_bytes()]).unwrap();
            assert_eq!(check(&request, true), Err(Refusal::Method), "{method}");
        }
    }

    #[test]
    fn every_response_has_the_security_headers() {
        for response in [
            Response::empty(Status::Forbidden),
            Response::empty(Status::MethodNotAllowed),
            Response::redirect("/key/".to_owned()),
            Response::content("text/html; charset=utf-8", "hello"),
        ] {
            let mut to = Chunks::default();
            write_response(&mut to, &response, TIME).unwrap();
            let text = String::from_utf8(to.output).unwrap();
            let (head, body) = text.split_once("\r\n\r\n").unwrap();
            let head = format!("{head}\r\n");
            assert!(head.starts_with(&format!("HTTP/1.1 {}\r\n", response.status.line())));
            assert!(head.contains(SECURITY_HEADERS));
            assert!(head.contains("\r\nConnection: close\r\n"));
            assert!(head.contains(&format!("\r\nContent-Length: {}\r\n", body.len())));
            assert_eq!(body.as_bytes(), response.body);
            assert_eq!(
                head.contains("\r\nLocation: /key/\r\n"),
                response.status == Status::SeeOther
            );
        }
    }
}
