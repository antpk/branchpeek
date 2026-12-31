//! What a folder's repository calls itself and what is checked out, read from
//! the files of the git folder without running git.
//!
//! The repository decides what is in those files, so only regular files are
//! read, up to a limit, and anything odd gives no answer.

use std::ffi::{OsStr, OsString};
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Read};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

/// The most bytes of one of git's files that are read; more is odd.
const LIMIT: usize = 8 * 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Named {
    /// The repository's own name, also in a linked worktree.
    pub repository: OsString,
    /// The branch, or the start of the commit id when none is checked out.
    pub branch: OsString,
}

/// The names for the repository that holds `folder`, an absolute path.
pub fn identify(folder: &Path) -> Option<Named> {
    let root = folder
        .ancestors()
        .find(|dir| fs::symlink_metadata(dir.join(".git")).is_ok())?;
    let dot_git = root.join(".git");
    let git_dir = if fs::metadata(&dot_git).ok()?.is_dir() {
        dot_git
    } else {
        root.join(path_in(&dot_git, b"gitdir: ")?)
    };
    let git_dir = fs::canonicalize(git_dir).ok()?;

    // Only a linked worktree's git folder names another, common one.
    let commondir = git_dir.join("commondir");
    let common = match fs::symlink_metadata(&commondir) {
        Err(error) if error.kind() == ErrorKind::NotFound => git_dir.clone(),
        _ => fs::canonicalize(git_dir.join(path_in(&commondir, b"")?)).ok()?,
    };
    let repository = if common == git_dir {
        root.file_name()?
    } else {
        let name = common.file_name()?.as_bytes();
        if name.starts_with(b".") {
            common.parent()?.file_name()?
        } else {
            OsStr::from_bytes(name.strip_suffix(b".git").unwrap_or(name))
        }
    };

    Some(Named {
        repository: repository.to_owned(),
        branch: branch(&line(&git_dir.join("HEAD"))?)?,
    })
}

fn branch(head: &[u8]) -> Option<OsString> {
    let name = match head.strip_prefix(b"ref: refs/heads/") {
        // `.invalid` stands in where refs are not kept in files.
        Some(name) if !name.is_empty() && name != b".invalid" => name,
        Some(_) => return None,
        None if head.len() >= 40 && head.iter().all(u8::is_ascii_hexdigit) => &head[..7],
        None => return None,
    };
    Some(OsStr::from_bytes(name).to_owned())
}

/// The path that a file holds after `prefix`.
fn path_in(file: &Path, prefix: &[u8]) -> Option<PathBuf> {
    let line = line(file)?;
    let path = line.strip_prefix(prefix)?;
    (!path.is_empty()).then(|| OsString::from_vec(path.to_vec()).into())
}

/// A small regular file without its final newline. Never waits for a writer.
fn line(file: &Path) -> Option<Vec<u8>> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(file)
        .ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT as u64 + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() > LIMIT {
        return None;
    }
    while matches!(bytes.last(), Some(b'\n' | b'\r')) {
        bytes.pop();
    }
    Some(bytes)
}
