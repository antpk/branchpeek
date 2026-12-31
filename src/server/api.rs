//! A folder's data as JSON: the facts of its repository, the list of its files
//! and the two versions of one of them. And the bytes of one side of a picture,
//! a font or a PDF.
//!
//! The page never names a path. It asks for a file by the number of a list the
//! server keeps and the file's position in it, and gets `stale` if the working
//! file or the base has moved since that list was made.

use std::collections::{HashMap, VecDeque};
use std::ffi::OsStr;
use std::fmt::Write as _;
use std::fs;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::MetadataExt;
use std::panic::{self, AssertUnwindSafe};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::Shared;
use super::entrance::FolderId;
use super::http::{Response, Status};
use super::image::Served;
use super::pages::{Data, Side};
use super::state::{Identity, Marks, Opened};
use crate::git::{
    Base, Comparison, Content, Entry, Error, Facts, Head, Kind, MAX_FILE_BYTES, Operation,
    Repository, State, Version, Versions, identify,
};

const JSON: &str = "application/json";
/// The time for all of one request's git calls.
const GIT_TIME: Duration = Duration::from_secs(30);
/// How many requests use git at once, and how many more may wait for that.
/// Their sum is well under the cap on connections, so that the other pages
/// keep answering.
const WORKING: usize = 2;
const WAITING: usize = 6;
const WAIT_TIME: Duration = Duration::from_secs(10);
/// The lists kept of one folder and comparison, those kept in all, and the
/// most files in all of them but the newest.
const SNAPSHOTS_ALIKE: usize = 2;
const SNAPSHOTS: usize = 8;
const SNAPSHOT_FILES: usize = 500_000;
/// A working file changed this shortly before its list was begun may have
/// changed while it was made. It covers file systems with coarse times.
const RECENT: Duration = Duration::from_secs(2);
/// How often a list is made again while its files keep changing.
const AGAIN: usize = 2;

/// Why there is no data, as the page is told.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Failure {
    Stale,
    Repository(&'static str),
    Folder,
    NotOpen,
    Busy,
    Timeout,
    TooLarge,
    Failed,
}

impl Failure {
    fn response(self) -> Response {
        let (status, code, message) = match self {
            Self::Stale => (
                Status::Conflict,
                "stale",
                "The files have changed since the list was read.",
            ),
            Self::Repository(message) => (Status::Unprocessable, "repository", message),
            Self::Folder => (
                Status::Gone,
                "folder",
                "This folder or its repository was removed or replaced. \
                 Run `branchpeek` in the folder again.",
            ),
            Self::NotOpen => (
                Status::Gone,
                "folder",
                "This folder is not open. Run `branchpeek` in that folder, then reload.",
            ),
            Self::TooLarge => (
                Status::Unprocessable,
                "too_large",
                "The file is too large to show.",
            ),
            Self::Busy => (
                Status::Unavailable,
                "busy",
                "The server is busy with other requests. Try again shortly.",
            ),
            Self::Timeout => (
                Status::GatewayTimeout,
                "timeout",
                "Git took too long and was stopped.",
            ),
            Self::Failed => (
                Status::InternalError,
                "failed",
                "The repository could not be read.",
            ),
        };
        let body = format!(
            "{{\"error\":\"{code}\",\"message\":{}}}",
            Text(message.as_bytes())
        );
        let mut response = Response::content(JSON, body);
        response.status = status;
        response
    }
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self::Repository(match error {
            Error::NotARepository => "This folder is not in a git repository.",
            Error::BareRepository => "A bare repository has no working files.",
            Error::InsideGitDir => "This folder is inside a git folder.",
            Error::ForeignWorkTree => "The repository's working folder does not belong to it.",
            Error::UnknownTarget => "There is no such branch to compare with.",
            Error::NoCommits => "There are no commits yet.",
            Error::UnrelatedHistories => "That branch shares no history with this one.",
            Error::Timeout => return Self::Timeout,
            Error::BadPath | Error::NotFound => return Self::Stale,
            Error::Git(_) | Error::Io(_) => return Self::Failed,
        })
    }
}

/// What the requests share.
pub(super) struct Api {
    gate: Gate,
    /// How many large bodies there are at once, from reading to writing.
    large: Arc<Gate>,
    snapshots: Mutex<Snapshots>,
}

impl Default for Api {
    fn default() -> Self {
        // Numbers of an earlier server must not name a list of this one.
        let start = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_millis() as u64);
        Self {
            gate: Gate::default(),
            large: Arc::default(),
            snapshots: Mutex::new(Snapshots {
                next: start,
                kept: VecDeque::new(),
            }),
        }
    }
}

/// Lets a few requests work, and a few more wait for their turn.
#[derive(Default)]
struct Gate {
    /// The requests working and waiting.
    counts: Mutex<(usize, usize)>,
    freed: Condvar,
}

/// One request's turn, given back when dropped, also by a panic.
struct Turn<'a>(&'a Gate);

impl Gate {
    fn enter(&self, wait: Duration) -> Option<Turn<'_>> {
        let mut counts = self.counts.lock().unwrap_or_else(PoisonError::into_inner);
        if counts.0 >= WORKING {
            if counts.1 >= WAITING {
                return None;
            }
            counts.1 += 1;
            counts = self
                .freed
                .wait_timeout_while(counts, wait, |counts| counts.0 >= WORKING)
                .unwrap_or_else(PoisonError::into_inner)
                .0;
            counts.1 -= 1;
            if counts.0 >= WORKING {
                return None;
            }
        }
        counts.0 += 1;
        Some(Turn(self))
    }

    fn leave(&self) {
        self.counts.lock().unwrap_or_else(PoisonError::into_inner).0 -= 1;
        self.freed.notify_one();
    }
}

impl Turn<'_> {
    /// The same turn, for something that outlives the request's own work.
    fn held(self, gate: &Arc<Gate>) -> Held {
        std::mem::forget(self);
        Held(Arc::clone(gate))
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        self.0.leave();
    }
}

struct Held(Arc<Gate>);

impl Drop for Held {
    fn drop(&mut self) {
        self.0.leave();
    }
}

/// What a working file looked like, without reading it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Stamp {
    Missing,
    Present {
        size: u64,
        modified: (i64, i64),
        changed: (i64, i64),
        inode: u64,
        device: u64,
        mode: u32,
    },
}

impl Stamp {
    fn of(root: &Path, entry: &Entry) -> Stamp {
        match fs::symlink_metadata(root.join(entry.path.as_path())) {
            Err(_) => Stamp::Missing,
            Ok(m) => Stamp::Present {
                size: m.size(),
                modified: (m.mtime(), m.mtime_nsec()),
                changed: (m.ctime(), m.ctime_nsec()),
                inode: m.ino(),
                device: m.dev(),
                mode: m.mode(),
            },
        }
    }

    /// Whether the file may have changed since `since`, seconds and
    /// nanoseconds after 1970. No program can set the change time.
    fn may_have_changed(&self, entry: &Entry, since: (i64, i64)) -> bool {
        match *self {
            Stamp::Missing => entry.state != State::Deleted,
            Stamp::Present { changed, .. } => changed >= since,
        }
    }
}

/// One file of a list. No stamp means that it changed while the list was made.
struct Listed {
    entry: Entry,
    stamp: Option<Stamp>,
}

struct Snapshot {
    folder: FolderId,
    opened: Option<Identity>,
    comparison: Comparison,
    base: Base,
    files: Vec<Listed>,
}

struct Snapshots {
    next: u64,
    kept: VecDeque<(u64, Arc<Snapshot>)>,
}

impl Snapshots {
    fn keep(&mut self, snapshot: Snapshot) -> u64 {
        self.next += 1;
        // Reloads of one page must not push out the lists of other pages.
        let alike =
            |s: &Snapshot| s.folder == snapshot.folder && s.comparison == snapshot.comparison;
        if self.kept.iter().filter(|(_, s)| alike(s)).count() >= SNAPSHOTS_ALIKE
            && let Some(oldest) = self.kept.iter().position(|(_, s)| alike(s))
        {
            self.kept.remove(oldest);
        }
        self.kept.push_back((self.next, Arc::new(snapshot)));
        let files = |kept: &VecDeque<(u64, Arc<Snapshot>)>| -> usize {
            kept.iter().map(|(_, s)| s.files.len()).sum()
        };
        while self.kept.len() > SNAPSHOTS
            || (self.kept.len() > 1 && files(&self.kept) > SNAPSHOT_FILES)
        {
            self.kept.pop_front();
        }
        self.next
    }

    fn get(&self, number: u64) -> Option<Arc<Snapshot>> {
        let found = self.kept.iter().find(|(n, _)| *n == number);
        found.map(|(_, snapshot)| Arc::clone(snapshot))
    }
}

/// Answers one request for a folder's data.
pub(super) fn respond(shared: &Shared, id: Option<FolderId>, data: &Data) -> Response {
    let answer = panic::catch_unwind(AssertUnwindSafe(|| answer(shared, id, data)));
    match answer.unwrap_or(Err(Failure::Failed)) {
        Ok(response) => response,
        Err(failure) => failure.response(),
    }
}

fn answer(shared: &Shared, id: Option<FolderId>, data: &Data) -> Result<Response, Failure> {
    let (id, opened) = id
        .and_then(|id| Some((id, shared.lock().folders.opened(id)?)))
        .ok_or(Failure::NotOpen)?;
    // Taken before the turn, so that one who waits for it holds up nothing.
    let held = match *data {
        Data::Bytes(list, file, side) => {
            let chosen = Chosen::new(shared, id, &opened, list, file)?;
            let kind = Served::named(chosen.path(side));
            if kind.is_some_and(|kind| kind.limit() > MAX_FILE_BYTES) {
                let large = &shared.api.large;
                Some(large.enter(WAIT_TIME).ok_or(Failure::Busy)?.held(large))
            } else {
                None
            }
        }
        _ => None,
    };
    let _turn = shared.api.gate.enter(WAIT_TIME).ok_or(Failure::Busy)?;
    let deadline = Instant::now() + GIT_TIME;
    let body = match *data {
        Data::Facts => {
            let found = Found::new(shared, id, &opened, deadline)?;
            let body = facts_json(&opened.path, &found.facts);
            found.still()?;
            body
        }
        Data::List(target) => list(shared, id, &opened, target, deadline)?,
        Data::File(list, file) => self::file(shared, id, &opened, list, file, deadline)?,
        Data::Bytes(list, file, side) => {
            let mut response = bytes(shared, id, &opened, list, file, side, deadline)?;
            response.held = held.map(|held| Box::new(held) as _);
            return Ok(response);
        }
    };
    Ok(Response::content(JSON, body))
}

/// The repository of an open folder, checked to be the one it always was.
struct Found<'a> {
    opened: &'a Opened,
    repository: Repository,
    facts: Facts,
    /// The root and its `.git`, as they were before the work.
    marks: Marks,
}

impl<'a> Found<'a> {
    fn new(
        shared: &Shared,
        id: FolderId,
        opened: &'a Opened,
        deadline: Instant,
    ) -> Result<Self, Failure> {
        if !opened.unchanged() {
            return Err(Failure::Folder);
        }
        let repository = Repository::open_until(&opened.path, deadline)?;
        let facts = repository.facts()?;
        let marks = Marks::of(&facts.root).ok_or(Failure::Folder)?;
        if !shared
            .lock()
            .folders
            .keep_root(id, &facts.root, marks.clone())
        {
            return Err(Failure::Folder);
        }
        Ok(Self {
            opened,
            repository,
            facts,
            marks,
        })
    }

    /// Checked after reading: git looks for the repository at every call, so
    /// had `.git` gone, a repository further up would have answered.
    fn still(&self) -> Result<(), Failure> {
        let same =
            self.opened.unchanged() && Marks::of(&self.facts.root).as_ref() == Some(&self.marks);
        same.then_some(()).ok_or(Failure::Folder)
    }
}

fn list(
    shared: &Shared,
    id: FolderId,
    opened: &Opened,
    target: Option<&str>,
    deadline: Instant,
) -> Result<String, Failure> {
    let found = Found::new(shared, id, opened, deadline)?;
    let comparison = match target {
        None => Comparison::Uncommitted,
        Some(hex) => {
            // Only a ref that the facts list, never any other name.
            let target = found
                .facts
                .targets
                .iter()
                .find(|branch| hex_of(branch.full_ref.as_bytes()) == hex)
                .ok_or(Failure::from(Error::UnknownTarget))?;
            Comparison::Branch {
                target: target.full_ref.clone(),
            }
        }
    };
    let base = found.repository.resolve(&comparison)?;
    let files = stamped(&found, &base)?;
    found.still()?;

    let mut body = String::new();
    for (at, file) in files.iter().enumerate() {
        if at > 0 {
            body.push(',');
        }
        entry_json(&mut body, &file.entry);
    }
    let commit = optional(base.commit().map(str::as_bytes));
    let number = shared
        .api
        .snapshots
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .keep(Snapshot {
            folder: id,
            opened: opened.identity,
            comparison,
            base,
            files,
        });
    Ok(format!(
        "{{\"snapshot\":{number},\"base\":{commit},\"files\":[{body}]}}"
    ))
}

/// The files and what each looked like. Git reads them first and they are
/// stamped after, so a change in between would be stamped as if listed. Where
/// that may have happened the list is made again, between two stamps that must
/// agree; a file that will not hold still gets none, and reads as stale.
fn stamped(found: &Found, base: &Base) -> Result<Vec<Listed>, Failure> {
    let root = &found.facts.root;
    let list = || -> Result<Vec<(Entry, Stamp)>, Failure> {
        let entries = found.repository.files(base)?;
        Ok(entries
            .into_iter()
            .map(|entry| {
                let stamp = Stamp::of(root, &entry);
                (entry, stamp)
            })
            .collect())
    };
    let since = SystemTime::now()
        .checked_sub(RECENT)
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or((0, 0), |time| {
            (time.as_secs() as i64, i64::from(time.subsec_nanos()))
        });
    let mut files = list()?;
    let mut doubtful: Vec<bool> = files
        .iter()
        .map(|(entry, stamp)| stamp.may_have_changed(entry, since))
        .collect();
    for _ in 0..AGAIN {
        if !doubtful.contains(&true) {
            break;
        }
        let before: HashMap<Vec<u8>, Stamp> = files
            .iter()
            .map(|(entry, stamp)| (entry.path.as_bytes().to_vec(), *stamp))
            .collect();
        files = list()?;
        doubtful = files
            .iter()
            .map(|(entry, stamp)| before.get(entry.path.as_bytes()) != Some(stamp))
            .collect();
    }
    Ok(files
        .into_iter()
        .zip(doubtful)
        .map(|((entry, stamp), doubtful)| Listed {
            entry,
            stamp: (!doubtful).then_some(stamp),
        })
        .collect())
}

/// One file of a kept list of this folder.
struct Chosen {
    snapshot: Arc<Snapshot>,
    at: usize,
}

impl Chosen {
    fn new(
        shared: &Shared,
        id: FolderId,
        opened: &Opened,
        list: &str,
        file: &str,
    ) -> Result<Self, Failure> {
        let snapshot = number(list)
            .and_then(|list| {
                shared
                    .api
                    .snapshots
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .get(list)
            })
            .filter(|snapshot| snapshot.folder == id && snapshot.opened == opened.identity)
            .ok_or(Failure::Stale)?;
        let at = number(file)
            .and_then(|at| usize::try_from(at).ok())
            .filter(|&at| at < snapshot.files.len())
            .ok_or(Failure::Stale)?;
        Ok(Self { snapshot, at })
    }

    fn entry(&self) -> &Entry {
        &self.snapshot.files[self.at].entry
    }

    fn path(&self, side: Side) -> &[u8] {
        let entry = self.entry();
        let path = match side {
            Side::Old => entry.old_path.as_ref().unwrap_or(&entry.path),
            Side::New => &entry.path,
        };
        path.as_bytes()
    }

    /// Reads the file with `read`, and answers `stale` if the working file or
    /// the base has moved since the list was made.
    fn read<T>(
        &self,
        shared: &Shared,
        id: FolderId,
        opened: &Opened,
        deadline: Instant,
        read: impl FnOnce(&Repository, &Base, &Entry) -> Result<T, Error>,
    ) -> Result<T, Failure> {
        let (snapshot, listed) = (&self.snapshot, &self.snapshot.files[self.at]);
        let found = Found::new(shared, id, opened, deadline)?;
        let same = || listed.stamp == Some(Stamp::of(&found.facts.root, &listed.entry));
        if !same() {
            return Err(Failure::Stale);
        }
        let base = match found.repository.resolve(&snapshot.comparison) {
            Ok(base) if base.commit() == snapshot.base.commit() => base,
            Ok(_) | Err(Error::UnknownTarget | Error::NoCommits | Error::UnrelatedHistories) => {
                return Err(Failure::Stale);
            }
            Err(error) => return Err(error.into()),
        };
        let read = read(&found.repository, &base, &listed.entry);
        found.still()?;
        if !same() {
            return Err(Failure::Stale);
        }
        Ok(read?)
    }
}

fn file(
    shared: &Shared,
    id: FolderId,
    opened: &Opened,
    list: &str,
    file: &str,
    deadline: Instant,
) -> Result<String, Failure> {
    let chosen = Chosen::new(shared, id, opened, list, file)?;
    let versions = chosen.read(shared, id, opened, deadline, |repository, base, entry| {
        repository.read(base, &entry.path, entry.old_path.as_ref())
    })?;
    Ok(versions_json(&versions))
}

/// One side of a picture, a font or a PDF as it is. Whatever is none of these,
/// by its name and by how it begins, is not there.
fn bytes(
    shared: &Shared,
    id: FolderId,
    opened: &Opened,
    list: &str,
    file: &str,
    side: Side,
    deadline: Instant,
) -> Result<Response, Failure> {
    let none = || Response::empty(Status::NotFound);
    let chosen = Chosen::new(shared, id, opened, list, file)?;
    let Some(kind) = Served::named(chosen.path(side)) else {
        return Ok(none());
    };
    let (old, new) = chosen.read(shared, id, opened, deadline, |repository, base, entry| {
        let old = entry.old_path.as_ref();
        repository.read_content(base, &entry.path, old, kind.limit())
    })?;
    let content = match side {
        Side::Old => old,
        Side::New => new,
    };
    match content {
        Content::File(bytes) if kind.begins(&bytes) => {
            Ok(Response::file(kind.content_type(), bytes))
        }
        Content::Other(Version::TooLarge { .. }) => Err(Failure::TooLarge),
        _ => Ok(none()),
    }
}

/// A number written in digits only.
fn number(text: &str) -> Option<u64> {
    let digits = text.bytes().all(|b| b.is_ascii_digit());
    digits.then(|| text.parse().ok()).flatten()
}

/// Bytes as a JSON string. Bytes that are not UTF-8 are shown as `\xNN`; `<`
/// is escaped too, so that no content can look like markup.
pub(super) struct Text<'a>(pub(super) &'a [u8]);

impl std::fmt::Display for Text<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_char('"')?;
        for chunk in self.0.utf8_chunks() {
            let valid = chunk.valid();
            let mut plain = 0;
            for (at, c) in valid.char_indices() {
                if !matches!(c, '"' | '\\' | '<' | '\0'..='\x1f') {
                    continue;
                }
                f.write_str(&valid[plain..at])?;
                match c {
                    '"' | '\\' => write!(f, "\\{c}")?,
                    _ => write!(f, "\\u{:04x}", u32::from(c))?,
                }
                // Every escaped character is one byte long.
                plain = at + 1;
            }
            f.write_str(&valid[plain..])?;
            for byte in chunk.invalid() {
                write!(f, "\\\\x{byte:02x}")?;
            }
        }
        f.write_char('"')
    }
}

/// A name as it is shown: what could disguise it, the control characters and
/// those that turn the writing's direction, is written out as `\u{..}`, and a
/// byte that is not UTF-8 as `\xNN`. Not for the contents of files.
pub(super) fn visible(name: &[u8]) -> String {
    let mut shown = String::new();
    for chunk in name.utf8_chunks() {
        for c in chunk.valid().chars() {
            let hidden = c.is_control()
                || matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}')
                || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
            if hidden {
                let _ = write!(shown, "{}", c.escape_unicode());
            } else if c == '\\' {
                // Doubled, so that no name can pass for an escape.
                shown.push_str("\\\\");
            } else {
                shown.push(c);
            }
        }
        for byte in chunk.invalid() {
            let _ = write!(shown, "\\x{byte:02x}");
        }
    }
    shown
}

/// A [`visible`] name as a JSON string.
fn name_json(name: &[u8]) -> String {
    Text(visible(name).as_bytes()).to_string()
}

fn optional(text: Option<&[u8]>) -> String {
    text.map_or_else(|| "null".to_owned(), |text| Text(text).to_string())
}

fn hex_of(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut hex, byte| {
        let _ = write!(hex, "{byte:02x}");
        hex
    })
}

fn facts_json(folder: &Path, facts: &Facts) -> String {
    let path = |path: &Path| name_json(path.as_os_str().as_bytes());
    let name = identify(&facts.root).map(|named| named.repository);
    let name = name.as_deref().or_else(|| facts.root.file_name());
    let name = name.map_or(&b""[..], OsStr::as_bytes);
    let (kind, head) = match &facts.head {
        Head::Branch(name) => ("branch", name.clone().into_vec()),
        Head::Detached(id) => ("detached", id.clone().into_bytes()),
        Head::Unborn(name) => ("unborn", name.clone().into_vec()),
    };
    let operation = facts.operation.map(|operation| match operation {
        Operation::Merge => &b"merge"[..],
        Operation::Rebase => b"rebase",
        Operation::CherryPick => b"cherry-pick",
        Operation::Revert => b"revert",
    });
    let default = facts.default_target.as_ref();
    let default = default.map(|branch| hex_of(branch.full_ref.as_bytes()));
    let targets: Vec<String> = facts
        .targets
        .iter()
        .map(|branch| {
            format!(
                "{{\"name\":{},\"ref\":\"{}\",\"remote\":{}}}",
                name_json(branch.name.as_bytes()),
                hex_of(branch.full_ref.as_bytes()),
                branch.remote
            )
        })
        .collect();
    format!(
        "{{\"folder\":{},\"root\":{},\"name\":{},\"head\":{{\"kind\":\"{kind}\",\"name\":{}}},\
         \"operation\":{},\"defaultTarget\":{},\"targets\":[{}]}}",
        path(folder),
        path(&facts.root),
        name_json(name),
        // A detached head is a commit id, which this leaves as it is.
        name_json(&head),
        optional(operation),
        optional(default.as_deref().map(str::as_bytes)),
        targets.join(",")
    )
}

/// `"path"` for an unchanged plain file, else `["path","CODE"]`, with the old
/// path after it for a moved one.
fn entry_json(json: &mut String, entry: &Entry) {
    let path = name_json(entry.path.as_bytes());
    let plain = entry.state == State::Unchanged
        && entry.kind == Kind::File
        && !entry.untracked
        && !entry.conflicted;
    if plain {
        let _ = write!(json, "{path}");
        return;
    }
    let state = match entry.state {
        State::Unchanged => '.',
        State::New => 'N',
        State::Modified => 'M',
        State::Moved => 'R',
        State::Deleted => 'D',
    };
    let _ = write!(json, "[{path},\"{state}");
    for (mark, has) in [
        ('u', entry.untracked),
        ('c', entry.conflicted),
        ('l', entry.kind == Kind::Symlink),
        ('s', entry.kind == Kind::Submodule),
    ] {
        if has {
            json.push(mark);
        }
    }
    json.push('"');
    if let Some(old) = &entry.old_path {
        let _ = write!(json, ",{}", name_json(old.as_bytes()));
    }
    json.push(']');
}

fn versions_json(versions: &Versions) -> String {
    let mut json = String::from("{\"old\":");
    version_json(&mut json, &versions.old);
    json.push_str(",\"new\":");
    version_json(&mut json, &versions.new);
    json.push('}');
    json
}

fn version_json(json: &mut String, version: &Version) {
    let _ = match version {
        Version::Missing => write!(json, "{{\"type\":\"missing\"}}"),
        Version::Text(text) => write!(
            json,
            "{{\"type\":\"text\",\"text\":{}}}",
            Text(text.as_bytes())
        ),
        Version::NotUtf8(bytes) => {
            write!(json, "{{\"type\":\"not_utf8\",\"size\":{}}}", bytes.len())
        }
        Version::Binary { size } => write!(json, "{{\"type\":\"binary\",\"size\":{size}}}"),
        Version::TooLarge { size, limit } => write!(
            json,
            "{{\"type\":\"too_large\",\"size\":{size},\"limit\":{limit}}}"
        ),
        Version::Symlink { target } => {
            let target = name_json(target);
            write!(json, "{{\"type\":\"symlink\",\"target\":{target}}}")
        }
        Version::Submodule { commit: None } => write!(json, "{{\"type\":\"submodule\"}}"),
        Version::Submodule {
            commit: Some(commit),
        } => write!(
            json,
            "{{\"type\":\"submodule\",\"commit\":{}}}",
            Text(commit.as_bytes())
        ),
    };
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;
    use crate::git::{Branch, RepoPath};

    #[test]
    fn a_held_turn_counts_until_it_is_dropped() {
        let gate = Arc::new(Gate::default());
        let none = Duration::ZERO;
        let held = gate.enter(none).unwrap().held(&gate);
        let _second = gate.enter(none).unwrap();
        assert!(gate.enter(none).is_none());
        drop(held);
        assert!(gate.enter(none).is_some());
    }

    #[test]
    fn strings_are_escaped() {
        let text = |bytes: &[u8]| Text(bytes).to_string();
        assert_eq!(text(b""), r#""""#);
        assert_eq!(
            text("a \"b\" \\ </script>\n\t\u{0}\u{1f}é\u{2028}".as_bytes()),
            "\"a \\\"b\\\" \\\\ \\u003c/script>\\u000a\\u0009\\u0000\\u001fé\u{2028}\""
        );
        assert_eq!(text(b"a\xff\xc3<"), r#""a\\xff\\xc3\u003c""#);
    }

    #[test]
    fn entries_are_short_where_nothing_is_to_be_said() {
        let entry = |state, kind, untracked, old: Option<&str>| {
            let mut json = String::new();
            entry_json(
                &mut json,
                &Entry {
                    path: RepoPath::new("a").unwrap(),
                    old_path: old.map(|old| RepoPath::new(old).unwrap()),
                    state,
                    kind,
                    untracked,
                    conflicted: false,
                },
            );
            json
        };
        use {Kind::*, State::*};
        assert_eq!(entry(Unchanged, File, false, None), r#""a""#);
        assert_eq!(entry(Unchanged, Symlink, false, None), r#"["a",".l"]"#);
        assert_eq!(entry(New, File, true, None), r#"["a","Nu"]"#);
        assert_eq!(
            entry(Moved, Submodule, false, Some("b")),
            r#"["a","Rs","b"]"#
        );
    }

    #[test]
    fn a_turn_is_given_back_even_after_a_panic_and_waiting_ends() {
        let gate = Gate::default();
        let none = Duration::ZERO;
        let first = gate.enter(none).unwrap();
        let panicked = panic::catch_unwind(AssertUnwindSafe(|| {
            let _second = gate.enter(none).unwrap();
            panic!("made up");
        }));
        assert!(panicked.is_err());
        let _second = gate.enter(none).unwrap();
        assert!(gate.enter(Duration::from_millis(10)).is_none());
        std::thread::scope(|scope| {
            let waiting = scope.spawn(|| gate.enter(Duration::from_secs(10)).is_some());
            std::thread::sleep(Duration::from_millis(20));
            drop(first);
            assert!(waiting.join().unwrap());
        });
    }

    #[test]
    fn only_a_few_lists_are_kept() {
        let api = Api::default();
        let mut snapshots = api.snapshots.lock().unwrap();
        let folder = std::env::temp_dir().join(format!("bp-api-{}", std::process::id()));
        let made = Command::new("git")
            .args(["init", "-q"])
            .arg(&folder)
            .status();
        assert!(made.unwrap().success());
        let repository = Repository::open(&folder).unwrap();
        let base = repository.resolve(&Comparison::Uncommitted).unwrap();
        fs::remove_dir_all(&folder).unwrap();
        let empty = |folder| Snapshot {
            folder,
            opened: None,
            comparison: Comparison::Uncommitted,
            base: base.clone(),
            files: Vec::new(),
        };
        let kept = |snapshots: &Snapshots, number| snapshots.get(number).is_some();

        // Of one folder and comparison, two.
        let other = snapshots.keep(empty(0));
        let same: Vec<u64> = (0..3).map(|_| snapshots.keep(empty(1))).collect();
        assert!(!kept(&snapshots, same[0]));
        assert!(kept(&snapshots, same[1]) && kept(&snapshots, same[2]));
        assert!(kept(&snapshots, other));
        // Another comparison of that folder has its own two.
        let branch = snapshots.keep(Snapshot {
            comparison: Comparison::Branch {
                target: "refs/heads/main".into(),
            },
            ..empty(1)
        });
        assert!(kept(&snapshots, branch) && kept(&snapshots, same[1]));

        // Eight in all: the oldest goes.
        let more: Vec<u64> = (2..7).map(|folder| snapshots.keep(empty(folder))).collect();
        assert!(!kept(&snapshots, other));
        assert!(kept(&snapshots, same[1]) && kept(&snapshots, more[4]));
        assert_eq!(snapshots.kept.len(), SNAPSHOTS);
    }

    #[test]
    fn names_show_what_could_disguise_them_and_contents_do_not() {
        assert_eq!(visible("a\u{202e}gpj.exe".as_bytes()), r"a\u{202e}gpj.exe");
        for c in
            "\0\n\u{1b}\u{7f}\u{85}\u{9f}\u{61c}\u{200e}\u{200f}\u{202a}\u{202e}\u{2066}\u{2069}"
                .chars()
        {
            let shown = visible(c.to_string().as_bytes());
            assert_eq!(shown, format!("\\u{{{:x}}}", u32::from(c)));
        }
        let plain = "é 日 \u{200d}\u{2028}\u{2029}\u{202f}\u{2065}\u{206a}";
        assert_eq!(visible(plain.as_bytes()), plain);
        assert_eq!(visible(b"a\xff"), r"a\xff");
        assert_eq!(visible(br"a\xff"), r"a\\xff");
        assert_eq!(visible(br"a\u{202e}"), r"a\\u{202e}");

        let odd = "a\u{202e}b";
        let shown = r"a\\u{202e}b";
        let mut json = String::new();
        entry_json(
            &mut json,
            &Entry {
                path: RepoPath::new(odd).unwrap(),
                old_path: Some(RepoPath::new(odd).unwrap()),
                state: State::Moved,
                kind: Kind::File,
                untracked: false,
                conflicted: false,
            },
        );
        assert_eq!(json, format!(r#"["{shown}","R","{shown}"]"#));
        let version = |version| {
            let mut json = String::new();
            version_json(&mut json, &version);
            json
        };
        assert_eq!(
            version(Version::Symlink { target: odd.into() }),
            format!(r#"{{"type":"symlink","target":"{shown}"}}"#)
        );
        assert_eq!(
            version(Version::Text(odd.into())),
            format!(r#"{{"type":"text","text":"{odd}"}}"#)
        );

        let branch = Branch {
            name: odd.into(),
            full_ref: odd.into(),
            remote: false,
        };
        let facts = facts_json(
            &Path::new("/made-up").join(odd),
            &Facts {
                root: Path::new("/made-up").join(odd),
                head: Head::Branch(odd.into()),
                operation: None,
                default_target: None,
                targets: vec![branch],
            },
        );
        assert!(!facts.contains('\u{202e}'), "{facts}");
        // The folder, the root, its name, the head and the target.
        assert_eq!(facts.matches(shown).count(), 5, "{facts}");
        let bytes = hex_of(odd.as_bytes());
        assert!(facts.contains(&format!(r#""ref":"{bytes}""#)), "{facts}");
    }

    #[test]
    fn large_files_and_submodules_are_told_as_such() {
        let version = |version| {
            let mut json = String::new();
            version_json(&mut json, &version);
            json
        };
        assert_eq!(
            version(Version::TooLarge { size: 9, limit: 8 }),
            r#"{"type":"too_large","size":9,"limit":8}"#
        );
        assert_eq!(
            version(Version::Submodule { commit: None }),
            r#"{"type":"submodule"}"#
        );
        assert_eq!(
            version(Version::Submodule {
                commit: Some("0a1b".into())
            }),
            r#"{"type":"submodule","commit":"0a1b"}"#
        );
    }

    #[test]
    fn every_head_and_operation_has_its_spelling() {
        let facts = |head, operation| {
            let root = Path::new("/made-up/sample").to_owned();
            facts_json(
                &root.clone(),
                &Facts {
                    root,
                    head,
                    operation,
                    default_target: None,
                    targets: Vec::new(),
                },
            )
        };
        for (head, kind, name) in [
            (Head::Branch("main".into()), "branch", "main"),
            (Head::Detached("0a1b".into()), "detached", "0a1b"),
            (Head::Unborn("main".into()), "unborn", "main"),
        ] {
            let json = facts(head, None);
            let expected = format!(r#""head":{{"kind":"{kind}","name":"{name}"}},"#);
            assert!(json.contains(&expected), "{json}");
            assert!(json.contains(r#""operation":null,"#), "{json}");
        }
        for (operation, name) in [
            (Operation::Merge, "merge"),
            (Operation::Rebase, "rebase"),
            (Operation::CherryPick, "cherry-pick"),
            (Operation::Revert, "revert"),
        ] {
            let json = facts(Head::Branch("main".into()), Some(operation));
            let expected = format!(r#""operation":"{name}","#);
            assert!(json.contains(&expected), "{json}");
        }
    }

    #[test]
    fn busy_timeout_and_failed_have_their_status_and_code() {
        let told = |failure: Failure| {
            let response = failure.response();
            let body = String::from_utf8(response.body).unwrap();
            let (code, _) = body.split_once(",\"message\":\"").unwrap();
            (response.status, code.to_owned())
        };
        let (status, code) = told(Failure::Busy);
        assert!(matches!(status, Status::Unavailable));
        assert_eq!(code, r#"{"error":"busy""#);
        let (status, code) = told(Error::Timeout.into());
        assert!(matches!(status, Status::GatewayTimeout));
        assert_eq!(code, r#"{"error":"timeout""#);
        let (status, code) = told(Error::Git("made up".into()).into());
        assert!(matches!(status, Status::InternalError));
        assert_eq!(code, r#"{"error":"failed""#);
    }

    #[test]
    fn with_two_working_and_six_waiting_the_next_is_refused_at_once() {
        let gate = Gate::default();
        let long = Duration::from_secs(20);
        let working = [gate.enter(long).unwrap(), gate.enter(long).unwrap()];
        std::thread::scope(|scope| {
            let waiting: Vec<_> = (0..6)
                .map(|_| scope.spawn(|| gate.enter(long).is_some()))
                .collect();
            let start = Instant::now();
            while gate.counts.lock().unwrap().1 < 6 {
                assert!(start.elapsed() < long);
                std::thread::yield_now();
            }
            let start = Instant::now();
            assert!(gate.enter(long).is_none());
            assert!(start.elapsed() < Duration::from_secs(5));
            drop(working);
            assert!(waiting.into_iter().all(|turn| turn.join().unwrap()));
        });
    }

    #[test]
    fn numbers_are_digits_only() {
        assert_eq!(number("12"), Some(12));
        for text in ["", "+1", "-1", "1a", "99999999999999999999999"] {
            assert_eq!(number(text), None, "{text}");
        }
    }
}
