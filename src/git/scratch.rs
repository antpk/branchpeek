//! Temporary folders, and the git folder made of one so that reading a split
//! index changes nothing.

use std::fs;
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::run::Git;
use super::{Error, Repository, path_from};

const SHARED_INDEX: &[u8] = b"sharedindex.";

/// A new temporary folder only its owner can enter, removed on drop.
#[derive(Debug)]
pub(super) struct Scratch(pub(super) PathBuf);

impl Scratch {
    fn new(parent: &Path) -> io::Result<Scratch> {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_nanos());
        let name = format!(
            "branchpeek-{}-{}-{nanos}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = parent.join(name);
        // Fails if anything has the name already.
        fs::DirBuilder::new().mode(0o700).create(&path)?;
        Ok(Scratch(path))
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        // Links are removed, not followed.
        let _ = fs::remove_dir_all(&self.0);
    }
}

impl Repository {
    /// `None` when temporary folders would be made inside the repository.
    pub(super) fn scratch(&self) -> Result<Option<Scratch>, Error> {
        // Checked before anything is made: not even that may touch the repository.
        let temp = std::env::temp_dir().canonicalize()?;
        for inside in [&self.root, &self.git_dir, &self.common_dir()?] {
            if temp.starts_with(inside.canonicalize()?) {
                return Ok(None);
            }
        }
        Ok(Some(Scratch::new(&temp)?))
    }

    /// The git folder that linked worktrees share.
    pub(super) fn common_dir(&self) -> Result<PathBuf, Error> {
        let common = self.git.run(&["rev-parse", "--git-common-dir"])?;
        Ok(self.root.join(path_from(common)))
    }

    /// Git sets the time of a shared index each time it reads one, whatever it
    /// is told. So for a split index, `git` is given a git folder of its own:
    /// links to all that is in the real one, but a copy of the shared index.
    pub(super) fn keep_shared_index(&self, git: &mut Git) -> Result<(), Error> {
        let shared = |name: &[u8]| name.starts_with(SHARED_INDEX);
        let mut names = Vec::new();
        for entry in fs::read_dir(&self.git_dir)? {
            names.push(entry?.file_name());
        }
        if !names.iter().any(|name| shared(name.as_bytes())) {
            return Ok(());
        }
        let Some(scratch) = self.scratch()? else {
            return Err(Error::Git(
                "the temporary folder is inside the repository".into(),
            ));
        };
        for name in names {
            let from = self.git_dir.join(&name);
            let to = scratch.0.join(&name);
            // Git accepts no link for HEAD.
            if name == "HEAD" || shared(name.as_bytes()) {
                fs::copy(from, to)?;
            } else if name == "commondir" {
                // Its text may be relative to the folder it is in.
                let common = self.common_dir()?.canonicalize()?;
                fs::write(to, common.as_os_str().as_bytes())?;
            } else {
                symlink(from, to)?;
            }
        }
        git.use_git_dir(Arc::new(scratch), &self.root);
        Ok(())
    }
}
