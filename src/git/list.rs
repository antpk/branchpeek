//! Every file of the comparison, with what happened to it.

use std::collections::{BTreeMap, HashMap};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::PermissionsExt;

use super::run::Git;
use super::{Base, Error, RepoPath, Repository, text};

const PLAIN: u32 = 0o100644;
const EXECUTABLE: u32 = 0o100755;
pub(super) const SYMLINK: u32 = 0o120000;
pub(super) const SUBMODULE: u32 = 0o160000;

/// Bytes of paths given to one git call; the system limits an argument list.
const BATCH: usize = 100_000;

/// One path of the comparison.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub path: RepoPath,
    /// Where a moved file was.
    pub old_path: Option<RepoPath>,
    pub state: State,
    /// What the working side is, or the base side of a deleted path.
    pub kind: Kind,
    /// On disk and not in the index.
    pub untracked: bool,
    pub conflicted: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum State {
    Unchanged,
    New,
    Modified,
    Moved,
    Deleted,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    File,
    Symlink,
    Submodule,
}

fn kind_of(mode: u32) -> Kind {
    match mode {
        SYMLINK => Kind::Symlink,
        SUBMODULE => Kind::Submodule,
        _ => Kind::File,
    }
}

/// A mode and object id that git recorded.
pub(super) struct Object {
    pub(super) mode: u32,
    pub(super) id: String,
}

#[derive(Default)]
pub(super) struct Sources {
    pub(super) base: Option<Object>,
    /// The index entry; of a conflicted path, our side if there is one.
    pub(super) index: Option<Object>,
    pub(super) skip_worktree: bool,
    assume_unchanged: bool,
    pub(super) conflicted: bool,
    /// Listed as untracked and not ignored.
    listed: bool,
    /// An untracked repository inside this one.
    nested: bool,
    /// `diff-index` named it.
    named: bool,
    /// The working file's object id, when `diff-index` knew it.
    known_id: Option<String>,
}

impl Sources {
    /// Whether the working side has to be looked at.
    fn candidate(&self) -> bool {
        self.base.is_none()
            || self.index.is_none()
            || self.named
            || self.skip_worktree
            || self.assume_unchanged
            || self.conflicted
    }
}

pub(super) type Paths = BTreeMap<RepoPath, Sources>;

impl Repository {
    /// Every path in the base, the index or the working folder, except ignored
    /// ones, sorted by the bytes of the path.
    pub fn files(&self, base: &Base) -> Result<Vec<Entry>, Error> {
        let git = self.working_git()?;
        let mut paths = Paths::new();
        if let Some(commit) = base.commit() {
            read_tree(&git, commit, None, &mut paths)?;
        }
        read_index(&git, None, &mut paths)?;
        read_untracked(&git, None, &mut paths)?;
        // A git folder under another name lists as untracked; `read` refuses
        // its files, so they are not listed either.
        let mut git_dirs = self.git_dirs()?;
        paths.retain(|path, sources| {
            sources.base.is_some() || sources.index.is_some() || !git_dirs.hold(path)
        });
        if let Some(commit) = base.commit() {
            read_changes(&git, commit, &mut paths)?;
        }

        // Without `core.filemode` the file system's exec bit means nothing.
        let filemode = git.output(&["config", "--bool", "core.filemode"], None, &[])?;
        let filemode = filemode.code != 0 || text(filemode) != "false";

        let mut entries = Vec::with_capacity(paths.len());
        // Files whose content decides: the entry to settle, its path and the
        // base's object id.
        let mut to_hash: Vec<(usize, OsString, &str)> = Vec::new();
        let mut folders = HashMap::new();
        for (path, sources) in &paths {
            let entry = |state, kind, untracked| Entry {
                path: path.clone(),
                old_path: None,
                state,
                kind,
                untracked,
                conflicted: sources.conflicted,
            };
            if base.commit().is_some() && !sources.candidate() {
                if let Some(object) = &sources.base {
                    entries.push(entry(State::Unchanged, kind_of(object.mode), false));
                }
                continue;
            }

            let Some(mode) = self.working_mode(path, sources, &mut folders) else {
                // Sparse checkouts leave files out: the index stands for them.
                let index = sources.index.as_ref().filter(|_| sources.skip_worktree);
                match (&sources.base, index) {
                    (Some(old), Some(new)) => {
                        let same = old.mode == new.mode && old.id == new.id;
                        let state = if same {
                            State::Unchanged
                        } else {
                            State::Modified
                        };
                        entries.push(entry(state, kind_of(new.mode), false));
                    }
                    (None, Some(new)) => {
                        entries.push(entry(State::New, kind_of(new.mode), false));
                    }
                    (Some(old), None) => {
                        entries.push(entry(State::Deleted, kind_of(old.mode), false));
                    }
                    // Both sides of a conflict may have renamed it away.
                    (None, None) => {
                        if let Some(stage) = sources.index.as_ref().filter(|_| sources.conflicted) {
                            entries.push(entry(State::Deleted, kind_of(stage.mode), false));
                        }
                    }
                }
                continue;
            };

            let kind = kind_of(mode);
            let untracked = sources.index.is_none();
            let Some(old) = &sources.base else {
                entries.push(entry(State::New, kind, untracked));
                continue;
            };
            // Without `core.filemode`, a file's mode is the one in the index.
            let loose = !filemode && kind == Kind::File;
            let staged = sources
                .index
                .as_ref()
                .filter(|index| loose && kind_of(index.mode) == Kind::File);
            let same_mode = match staged {
                Some(index) => old.mode == index.mode,
                None => old.mode == mode || (loose && kind_of(old.mode) == Kind::File),
            };
            let mut state = State::Modified;
            if same_mode {
                // `None` when the content could not be read.
                let id = match kind {
                    Kind::Submodule => self.submodule_commit(&git, path, sources)?,
                    _ if sources.known_id.is_some() => sources.known_id.clone(),
                    Kind::Symlink => self.link_id(&git, path)?,
                    Kind::File => {
                        let name = path.as_path().as_os_str().to_owned();
                        to_hash.push((entries.len(), name, &old.id));
                        None
                    }
                };
                if id.as_ref() == Some(&old.id) {
                    state = State::Unchanged;
                }
            }
            entries.push(entry(state, kind, untracked));
        }

        // Line-ending rules apply first. A file whose bytes are exactly the
        // base's is unchanged even where those rules would rewrite it.
        for filtered in [true, false] {
            let names: Vec<&OsStr> = to_hash.iter().map(|file| file.1.as_os_str()).collect();
            let ids = hash_files(&git, &names, filtered)?;
            let mut differ = Vec::new();
            for (file, id) in to_hash.into_iter().zip(ids) {
                if id.as_deref() == Some(file.2) {
                    entries[file.0].state = State::Unchanged;
                } else {
                    differ.push(file);
                }
            }
            to_hash = differ;
        }
        self.pair_moves(&git, &paths, &mut entries)?;
        Ok(entries)
    }

    /// The mode of what is on disk, without following any symbolic link.
    /// `None` when there is no file, link or submodule folder there, and for
    /// a path that is neither in the index nor listed as untracked, so that an
    /// ignored file is never looked at.
    pub(super) fn working_mode(
        &self,
        path: &RepoPath,
        sources: &Sources,
        folders: &mut HashMap<Vec<u8>, bool>,
    ) -> Option<u32> {
        if sources.index.is_none() && !sources.listed {
            return None;
        }
        let bytes = path.as_bytes();
        for (end, _) in bytes.iter().enumerate().filter(|&(_, &b)| b == b'/') {
            let parent = &bytes[..end];
            let real = match folders.get(parent) {
                Some(&real) => real,
                None => {
                    let full = self.root.join(OsStr::from_bytes(parent));
                    let real = fs::symlink_metadata(full).is_ok_and(|m| m.is_dir());
                    folders.insert(parent.to_vec(), real);
                    real
                }
            };
            if !real {
                return None;
            }
        }
        let metadata = fs::symlink_metadata(self.root.join(path.as_path())).ok()?;
        let kind = metadata.file_type();
        if kind.is_symlink() {
            Some(SYMLINK)
        } else if kind.is_file() {
            let executable = metadata.permissions().mode() & 0o100 != 0;
            Some(if executable { EXECUTABLE } else { PLAIN })
        } else {
            let submodule = sources.nested
                || [&sources.base, &sources.index]
                    .into_iter()
                    .flatten()
                    .any(|object| object.mode == SUBMODULE);
            (kind.is_dir() && submodule).then_some(SUBMODULE)
        }
    }

    /// The commit checked out in a submodule's folder.
    pub(super) fn submodule_commit(
        &self,
        git: &Git,
        path: &RepoPath,
        sources: &Sources,
    ) -> Result<Option<String>, Error> {
        let dot_git = self.root.join(path.as_path()).join(".git");
        if fs::symlink_metadata(&dot_git).is_ok() {
            // Naming the git folder stops git from answering for the parent
            // repository when this one is broken.
            let mut option = OsString::from("--git-dir=");
            option.push(dot_git);
            let args = [
                option.as_os_str(),
                OsStr::new("rev-parse"),
                OsStr::new("-q"),
                OsStr::new("--verify"),
                OsStr::new("HEAD"),
            ];
            let head = git.output(&args, None, &[])?;
            if head.code == 0 {
                return Ok(Some(text(head)));
            }
        }
        // Not initialised, or with no commit to read: as git does, take it to
        // be at whatever was recorded.
        let recorded = sources.index.as_ref().or(sources.base.as_ref());
        Ok(recorded.map(|object| object.id.clone()))
    }

    /// The object id of a symbolic link: the hash of its target's text.
    pub(super) fn link_id(&self, git: &Git, path: &RepoPath) -> Result<Option<String>, Error> {
        let Ok(target) = fs::read_link(self.root.join(path.as_path())) else {
            return Ok(None);
        };
        let output = git.output(
            &["hash-object", "--stdin", "--no-filters"],
            Some(target.as_os_str().as_bytes()),
            &[],
        )?;
        if output.code != 0 {
            return Err(output.error());
        }
        Ok(Some(text(output)))
    }
}

/// The fields of `-z` output.
fn records(output: &[u8]) -> impl Iterator<Item = &[u8]> {
    output
        .split(|&byte| byte == 0)
        .filter(|record| !record.is_empty())
}

/// Splits `details<TAB>path`.
fn split_tab(record: &[u8]) -> Option<(&str, &[u8])> {
    let tab = record.iter().position(|&byte| byte == b'\t')?;
    let details = std::str::from_utf8(&record[..tab]).ok()?;
    Some((details, &record[tab + 1..]))
}

fn object(mode: &str, id: &str) -> Option<Object> {
    Some(Object {
        mode: u32::from_str_radix(mode, 8).ok()?,
        id: id.to_owned(),
    })
}

/// Runs a listing, limited to `only` and, if that is a folder, what is in it.
fn list(git: &Git, args: &[&str], only: Option<&RepoPath>) -> Result<Vec<u8>, Error> {
    let mut args: Vec<&OsStr> = args.iter().map(OsStr::new).collect();
    if let Some(path) = only {
        args.extend([OsStr::new("--"), path.as_path().as_os_str()]);
    }
    Ok(git.run(&args)?.stdout)
}

pub(super) fn read_tree(
    git: &Git,
    commit: &str,
    only: Option<&RepoPath>,
    paths: &mut Paths,
) -> Result<(), Error> {
    let output = list(git, &["ls-tree", "-r", "-z", "--full-tree", commit], only)?;
    for record in records(&output) {
        let Some((details, path)) = split_tab(record) else {
            continue;
        };
        let mut fields = details.split(' ');
        let (Some(mode), Some(_), Some(id)) = (fields.next(), fields.next(), fields.next()) else {
            continue;
        };
        if let Ok(path) = RepoPath::new(path) {
            paths.entry(path).or_default().base = object(mode, id);
        }
    }
    Ok(())
}

pub(super) fn read_index(
    git: &Git,
    only: Option<&RepoPath>,
    paths: &mut Paths,
) -> Result<(), Error> {
    let output = list(git, &["ls-files", "-s", "-v", "-z"], only)?;
    for record in records(&output) {
        let Some((details, path)) = split_tab(record) else {
            continue;
        };
        let mut fields = details.split(' ');
        let (Some(tag), Some(mode), Some(id), Some(stage)) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            continue;
        };
        let Ok(path) = RepoPath::new(path) else {
            continue;
        };
        let sources = paths.entry(path).or_default();
        sources.skip_worktree = tag.eq_ignore_ascii_case("s");
        sources.assume_unchanged = tag.bytes().all(|byte| byte.is_ascii_lowercase());
        sources.conflicted |= stage != "0";
        if sources.index.is_none() || stage == "2" {
            sources.index = object(mode, id);
        }
    }
    Ok(())
}

pub(super) fn read_untracked(
    git: &Git,
    only: Option<&RepoPath>,
    paths: &mut Paths,
) -> Result<(), Error> {
    let args = ["ls-files", "-o", "--exclude-standard", "-z"];
    let output = list(git, &args, only)?;
    for record in records(&output) {
        // A repository inside this one is listed as `folder/`.
        let folder = record.strip_suffix(b"/");
        if let Ok(path) = RepoPath::new(folder.unwrap_or(record)) {
            let sources = paths.entry(path).or_default();
            sources.listed = true;
            sources.nested = folder.is_some();
        }
    }
    Ok(())
}

/// Marks the paths that may differ between `commit` and the working folder.
fn read_changes(git: &Git, commit: &str, paths: &mut Paths) -> Result<(), Error> {
    let output = git.run(&[
        "diff-index",
        "-z",
        "--no-renames",
        "--ignore-submodules=dirty",
        commit,
        "--",
    ])?;
    let mut records = records(&output.stdout);
    // Pairs of `:old-mode new-mode old-id new-id status` and a path.
    while let (Some(details), Some(path)) = (records.next(), records.next()) {
        let Ok(path) = RepoPath::new(path) else {
            continue;
        };
        let sources = paths.entry(path).or_default();
        sources.named = true;
        let id = details.split(|&byte| byte == b' ').nth(3);
        // Git answers from the index, without looking, for marked entries.
        let trusted = !(sources.skip_worktree || sources.assume_unchanged || sources.conflicted);
        if let Some(id) = id.filter(|id| trusted && id.iter().any(|&byte| byte != b'0')) {
            sources.known_id = Some(String::from_utf8_lossy(id).into_owned());
        }
    }
    Ok(())
}

/// The object id each file would have, writing nothing; `None` for a file
/// that could not be read. `filtered` applies line-ending rules.
pub(super) fn hash_files(
    git: &Git,
    names: &[&OsStr],
    filtered: bool,
) -> Result<Vec<Option<String>>, Error> {
    let mut ids = Vec::with_capacity(names.len());
    let mut rest = names;
    while !rest.is_empty() {
        let mut size = 0;
        let count = rest
            .iter()
            .take_while(|name| {
                size += name.len() + 1;
                size <= BATCH
            })
            .count()
            .max(1);
        let (batch, later) = rest.split_at(count);
        hash_batch(git, batch, filtered, &mut ids)?;
        rest = later;
    }
    Ok(ids)
}

fn hash_batch(
    git: &Git,
    names: &[&OsStr],
    filtered: bool,
    ids: &mut Vec<Option<String>>,
) -> Result<(), Error> {
    let mut args = vec![OsStr::new("hash-object")];
    if !filtered {
        args.push(OsStr::new("--no-filters"));
    }
    args.push(OsStr::new("--"));
    args.extend_from_slice(names);
    let output = git.output(&args, None, &[])?;
    if output.code == 0 {
        let lines = String::from_utf8(output.line()).unwrap_or_default();
        ids.extend(lines.split('\n').map(|id| Some(id.to_owned())));
    } else if names.len() == 1 {
        ids.push(None);
    } else {
        // One file stops the whole call; halve until it is alone.
        let (first, second) = names.split_at(names.len() / 2);
        hash_batch(git, first, filtered, ids)?;
        hash_batch(git, second, filtered, ids)?;
    }
    Ok(())
}
