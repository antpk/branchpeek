//! A path inside a repository.

use std::ffi::OsStr;
use std::os::unix::ffi::OsStrExt;
use std::path::Path;

use super::Error;

/// A path relative to the repository root, as bytes with `/` between names.
/// It cannot point outside the root or into a git folder by its spelling;
/// symbolic links are for the reader of the file to check.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct RepoPath(Vec<u8>);

impl RepoPath {
    /// Rejects an empty or absolute path, NUL, and names that are empty,
    /// `.`, `..` or `.git` in any case.
    pub fn new(bytes: impl Into<Vec<u8>>) -> Result<RepoPath, Error> {
        let bytes = bytes.into();
        // An empty or absolute path has an empty first name.
        let bad = bytes.contains(&0)
            || bytes.split(|&byte| byte == b'/').any(|name| {
                matches!(name, b"" | b"." | b"..") || name.eq_ignore_ascii_case(b".git")
            });
        if bad {
            Err(Error::BadPath)
        } else {
            Ok(RepoPath(bytes))
        }
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    pub fn as_path(&self) -> &Path {
        Path::new(OsStr::from_bytes(&self.0))
    }
}
