//! Both versions of one file. The paths come from outside, so each is looked up
//! by itself and nothing git does not list is ever opened.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::PathBuf;

use super::list::{
    Object, Paths, SUBMODULE, SYMLINK, Sources, read_index, read_tree, read_untracked,
};
use super::run::Git;
use super::{Base, Error, MAX_FILE_BYTES, RepoPath, Repository, text};

/// A NUL byte among this many first bytes makes a file binary.
const BINARY_PROBE: usize = 8000;

/// Opening a pipe with this does not wait for a writer.
#[cfg(target_os = "linux")]
const O_NONBLOCK: i32 = 0o4000;
#[cfg(not(target_os = "linux"))]
const O_NONBLOCK: i32 = 0x4;

/// A file at the base and in the working folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Versions {
    pub old: Version,
    pub new: Version,
}

/// One side of a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Version {
    Missing,
    Text(String),
    NotUtf8(Vec<u8>),
    Binary {
        size: u64,
    },
    TooLarge {
        size: u64,
        limit: u64,
    },
    Symlink {
        target: Vec<u8>,
    },
    /// `commit` is `None` when it cannot be known, as in a repository inside
    /// this one that has no commit.
    Submodule {
        commit: Option<String>,
    },
}

/// One side of a file with its content whole, binary or not.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Content {
    /// The bytes of a regular file, no more than the limit that was asked for.
    File(Vec<u8>),
    /// Anything else, or nothing.
    Other(Version),
}

impl Content {
    fn version(self) -> Version {
        match self {
            Content::File(bytes) => content(bytes),
            Content::Other(version) => version,
        }
    }
}

/// Tells which paths are inside a git folder, which need not be named `.git`.
/// Folders are compared as files, not by their spelling, and each is looked at
/// once.
pub(super) struct GitDirs {
    root: PathBuf,
    ids: Vec<(u64, u64)>,
    seen: HashMap<Vec<u8>, bool>,
}

impl GitDirs {
    pub(super) fn hold(&mut self, path: &RepoPath) -> bool {
        let bytes = path.as_bytes();
        let ends = bytes.iter().enumerate().filter(|&(_, &b)| b == b'/');
        ends.map(|(end, _)| &bytes[..end]).any(|folder| {
            if let Some(&inside) = self.seen.get(folder) {
                return inside;
            }
            let full = self.root.join(OsStr::from_bytes(folder));
            let inside = fs::metadata(full).is_ok_and(|m| self.ids.contains(&(m.dev(), m.ino())));
            self.seen.insert(folder.to_vec(), inside);
            inside
        })
    }
}

/// What stands for the new side.
enum Working {
    /// The bytes of a regular file.
    File(Vec<u8>),
    /// Anything else on disk, or nothing.
    Other(Version),
    /// A sparse checkout left the file out: this index entry stands for it.
    /// Its blob is as stored, so the old one is compared as stored too.
    Index(Content),
}

impl Repository {
    /// The file at `path` in the working folder, and at `old_path` (by default
    /// `path`) in the base. `old_path` gives base content only.
    pub fn read(
        &self,
        base: &Base,
        path: &RepoPath,
        old_path: Option<&RepoPath>,
    ) -> Result<Versions, Error> {
        let (old, new) = self.read_content(base, path, old_path, MAX_FILE_BYTES)?;
        Ok(Versions {
            old: old.version(),
            new: new.version(),
        })
    }

    /// As [`Repository::read`], but keeping the bytes of both sides, each no
    /// longer than `limit`.
    pub fn read_content(
        &self,
        base: &Base,
        path: &RepoPath,
        old_path: Option<&RepoPath>,
        limit: u64,
    ) -> Result<(Content, Content), Error> {
        let git = self.working_git()?;
        let mut paths = Paths::new();
        if let Some(commit) = base.commit() {
            read_tree(&git, commit, Some(path), &mut paths)?;
        }
        read_index(&git, Some(path), &mut paths)?;
        read_untracked(&git, Some(path), &mut paths)?;
        // A folder's name also matches what is in it: take the exact path only.
        // A path in none of the three, such as an ignored file, is not read.
        let sources = paths.remove(path);
        let working = match &sources {
            Some(sources) => self.working_side(&git, path, sources, limit)?,
            None => Working::Other(Version::Missing),
        };

        let conflicted = sources.as_ref().is_some_and(|sources| sources.conflicted);

        let old_object = match old_path {
            None => sources.and_then(|sources| sources.base),
            Some(old_path) => {
                let mut paths = Paths::new();
                if let Some(commit) = base.commit() {
                    read_tree(&git, commit, Some(old_path), &mut paths)?;
                }
                paths.remove(old_path).and_then(|sources| sources.base)
            }
        };
        let old = match old_object {
            // Line endings follow the rules of the file it is compared with.
            Some(object) => base_side(&git, path, &object, &working, limit)?,
            None => Content::Other(Version::Missing),
        };
        let new = match working {
            Working::File(bytes) => Content::File(bytes),
            Working::Other(version) => Content::Other(version),
            Working::Index(content) => content,
        };
        // A conflicted path is listed even with no version on either side.
        let missing = Content::Other(Version::Missing);
        if old == missing && new == missing && !conflicted {
            return Err(Error::NotFound);
        }
        Ok((old, new))
    }

    fn working_side(
        &self,
        git: &Git,
        path: &RepoPath,
        sources: &Sources,
        limit: u64,
    ) -> Result<Working, Error> {
        if self.git_dirs()?.hold(path) {
            return Ok(Working::Other(Version::Missing));
        }
        let mode = self.working_mode(path, sources, &mut HashMap::new());
        let version = match mode {
            None => {
                return match sources.index.as_ref().filter(|_| sources.skip_worktree) {
                    Some(object) => stored(git, object, limit).map(Working::Index),
                    None => Ok(Working::Other(Version::Missing)),
                };
            }
            Some(SUBMODULE) => Version::Submodule {
                commit: self.submodule_commit(git, path, sources)?,
            },
            Some(SYMLINK) => {
                let target = fs::read_link(self.root.join(path.as_path()));
                // Looked at again, so that a parent swapped for a link is seen.
                match target {
                    Ok(target) if self.working_mode(path, sources, &mut HashMap::new()) == mode => {
                        Version::Symlink {
                            target: target.into_os_string().into_vec(),
                        }
                    }
                    _ => Version::Missing,
                }
            }
            Some(_) => match self.open_regular(path, sources)? {
                None => Version::Missing,
                Some((_, size)) if size > limit => too_large(size, limit),
                Some((file, _)) => {
                    let bytes = read_limited(file, limit)?;
                    let size = bytes.len() as u64;
                    if size <= limit {
                        return Ok(Working::File(bytes));
                    }
                    too_large(size, limit)
                }
            },
        };
        Ok(Working::Other(version))
    }

    /// The folders this repository keeps git's own files in.
    pub(super) fn git_dirs(&self) -> Result<GitDirs, Error> {
        let mut ids = Vec::new();
        for dir in [&self.git_dir, &self.common_dir()?] {
            let metadata = fs::metadata(dir)?;
            ids.push((metadata.dev(), metadata.ino()));
        }
        Ok(GitDirs {
            root: self.root.clone(),
            ids,
            seen: HashMap::new(),
        })
    }

    /// Opens a regular file reached through real folders only, and tells its
    /// size. `None` when there is no such file. Never waits on a pipe, and
    /// never gives a file other than the one that was looked at.
    pub(super) fn open_regular(
        &self,
        path: &RepoPath,
        sources: &Sources,
    ) -> io::Result<Option<(File, u64)>> {
        let full = self.root.join(path.as_path());
        // Looked at afresh each time, before and after opening.
        let check = || {
            let mode = self.working_mode(path, sources, &mut HashMap::new())?;
            let metadata = fs::symlink_metadata(&full).ok()?;
            (mode != SYMLINK && metadata.is_file()).then_some((metadata.dev(), metadata.ino()))
        };
        let Some(before) = check() else {
            return Ok(None);
        };
        let file = match File::options()
            .read(true)
            .custom_flags(O_NONBLOCK)
            .open(&full)
        {
            Ok(file) => file,
            // Removed since it was looked at.
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        let opened = file.metadata()?;
        let same =
            opened.is_file() && (opened.dev(), opened.ino()) == before && check() == Some(before);
        Ok(same.then_some((file, opened.len())))
    }
}

/// At most one byte more than `limit`, to show that a file grew.
pub(super) fn read_limited(file: File, limit: u64) -> io::Result<Vec<u8>> {
    let mut content = Vec::new();
    file.take(limit + 1).read_to_end(&mut content)?;
    Ok(content)
}

fn too_large(size: u64, limit: u64) -> Version {
    Version::TooLarge { size, limit }
}

fn content(bytes: Vec<u8>) -> Version {
    let size = bytes.len() as u64;
    if bytes.iter().take(BINARY_PROBE).any(|&byte| byte == 0) {
        Version::Binary { size }
    } else {
        match String::from_utf8(bytes) {
            Ok(text) => Version::Text(text),
            Err(error) => Version::NotUtf8(error.into_bytes()),
        }
    }
}

/// A file's bytes, unless they are more than may be shown.
fn whole(bytes: Vec<u8>, limit: u64) -> Content {
    let size = bytes.len() as u64;
    if size > limit {
        Content::Other(too_large(size, limit))
    } else {
        Content::File(bytes)
    }
}

/// The base's version, with the line endings the working folder would have.
fn base_side(
    git: &Git,
    path: &RepoPath,
    object: &Object,
    working: &Working,
    limit: u64,
) -> Result<Content, Error> {
    if matches!(object.mode, SUBMODULE | SYMLINK) || matches!(working, Working::Index(_)) {
        return stored(git, object, limit);
    }
    let size = blob_size(git, &object.id)?;
    if size > limit {
        return Ok(Content::Other(too_large(size, limit)));
    }
    let raw = blob(git, &object.id)?;
    // An unchanged file is the same on both sides, whatever the rules say.
    if matches!(working, Working::File(bytes) if *bytes == raw) {
        return Ok(whole(raw, limit));
    }
    let mut option = OsString::from("--path=");
    option.push(OsStr::from_bytes(path.as_bytes()));
    let args = [
        OsStr::new("cat-file"),
        OsStr::new("--filters"),
        &option,
        OsStr::new(&object.id),
    ];
    Ok(whole(git.run(&args)?.stdout, limit))
}

/// What git recorded, unconverted.
fn stored(git: &Git, object: &Object, limit: u64) -> Result<Content, Error> {
    if object.mode == SUBMODULE {
        return Ok(Content::Other(Version::Submodule {
            commit: Some(object.id.clone()),
        }));
    }
    let size = blob_size(git, &object.id)?;
    if size > limit {
        return Ok(Content::Other(too_large(size, limit)));
    }
    let bytes = blob(git, &object.id)?;
    Ok(if object.mode == SYMLINK {
        Content::Other(Version::Symlink { target: bytes })
    } else {
        whole(bytes, limit)
    })
}

fn blob_size(git: &Git, id: &str) -> Result<u64, Error> {
    let size = text(git.run(&["cat-file", "-s", id])?);
    size.parse()
        .map_err(|_| Error::Git(format!("no size for {id}")))
}

fn blob(git: &Git, id: &str) -> Result<Vec<u8>, Error> {
    Ok(git.run(&["cat-file", "blob", id])?.stdout)
}
