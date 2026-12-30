//! A folder's data as JSON: the facts of its repository, the list of its files
//! and the two versions of one of them.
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
use super::pages::Data;
use super::state::{Identity, Opened};
use crate::git::{
    Base, Comparison, Entry, Error, Facts, Head, Kind, Operation, Repository, State, Version,
    Versions, identify,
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
/// The lists kept, and the most files in all of them but the newest.
const SNAPSHOTS: usize = 4;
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
        Response {
            status,
            ..Response::content(JSON, body)
        }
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
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        let gate = self.0;
        gate.counts.lock().unwrap_or_else(PoisonError::into_inner).0 -= 1;
        gate.freed.notify_one();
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
        Ok(body) => Response::content(JSON, body),
        Err(failure) => failure.response(),
    }
}

fn answer(shared: &Shared, id: Option<FolderId>, data: &Data) -> Result<String, Failure> {
    let (id, opened) = id
        .and_then(|id| Some((id, shared.lock().folders.opened(id)?)))
        .ok_or(Failure::NotOpen)?;
    let _turn = shared.api.gate.enter(WAIT_TIME).ok_or(Failure::Busy)?;
    let deadline = Instant::now() + GIT_TIME;
    match *data {
        Data::Facts => {
            let found = Found::new(shared, id, &opened, deadline)?;
            let body = facts_json(&opened.path, &found.facts);
            found.still()?;
            Ok(body)
        }
        Data::List(target) => list(shared, id, &opened, target, deadline),
        Data::File(list, file) => self::file(shared, id, &opened, list, file, deadline),
    }
}

/// The repository of an open folder, checked to be the one it always was.
struct Found<'a> {
    opened: &'a Opened,
    repository: Repository,
    facts: Facts,
    /// The root and its `.git`, as they were before the work.
    marks: (Identity, Identity),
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
        let marks = marks(&facts.root).ok_or(Failure::Folder)?;
        if !shared.lock().folders.keep_root(id, &facts.root, marks.0) {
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
        let same = self.opened.unchanged() && marks(&self.facts.root) == Some(self.marks);
        same.then_some(()).ok_or(Failure::Folder)
    }
}

fn marks(root: &Path) -> Option<(Identity, Identity)> {
    let git = fs::symlink_metadata(root.join(".git")).ok()?;
    Some((Identity::of_dir(root)?, Identity::of(&git)))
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

fn file(
    shared: &Shared,
    id: FolderId,
    opened: &Opened,
    list: &str,
    file: &str,
    deadline: Instant,
) -> Result<String, Failure> {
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
    let listed = number(file)
        .and_then(|at| snapshot.files.get(usize::try_from(at).ok()?))
        .ok_or(Failure::Stale)?;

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
    let entry = &listed.entry;
    let versions = found
        .repository
        .read(&base, &entry.path, entry.old_path.as_ref());
    found.still()?;
    if !same() {
        return Err(Failure::Stale);
    }
    Ok(versions_json(&versions?))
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
    let path = |path: &Path| Text(path.as_os_str().as_bytes()).to_string();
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
                Text(branch.name.as_bytes()),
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
        Text(name),
        Text(&head),
        optional(operation),
        optional(default.as_deref().map(str::as_bytes)),
        targets.join(",")
    )
}

/// `"path"` for an unchanged plain file, else `["path","CODE"]`, with the old
/// path after it for a moved one.
fn entry_json(json: &mut String, entry: &Entry) {
    let path = Text(entry.path.as_bytes());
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
        let _ = write!(json, ",{}", Text(old.as_bytes()));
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
        Version::NotUtf8(_) => write!(json, "{{\"type\":\"not_utf8\"}}"),
        Version::Binary { size } => write!(json, "{{\"type\":\"binary\",\"size\":{size}}}"),
        Version::TooLarge { size, limit } => write!(
            json,
            "{{\"type\":\"too_large\",\"size\":{size},\"limit\":{limit}}}"
        ),
        Version::Symlink { target } => {
            write!(json, "{{\"type\":\"symlink\",\"target\":{}}}", Text(target))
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
    use crate::git::RepoPath;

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
        let empty = || Snapshot {
            folder: 1,
            opened: None,
            comparison: Comparison::Uncommitted,
            base: base.clone(),
            files: Vec::new(),
        };
        let numbers: Vec<u64> = (0..=SNAPSHOTS).map(|_| snapshots.keep(empty())).collect();
        assert!(snapshots.get(numbers[0]).is_none());
        assert!(snapshots.get(numbers[1]).is_some());
    }

    #[test]
    fn numbers_are_digits_only() {
        assert_eq!(number("12"), Some(12));
        for text in ["", "+1", "-1", "1a", "99999999999999999999999"] {
            assert_eq!(number(text), None, "{text}");
        }
    }
}
