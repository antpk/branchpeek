//! Temporary folders, and the index copy made in one so that reading a split
//! index changes nothing.

use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::run::Git;
use super::{Error, Repository, path_from, text};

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
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Copies a regular file only: opening a pipe would wait for its writer, past
/// any deadline.
fn copy_file(from: &Path, to: &Path) -> io::Result<()> {
    if !fs::metadata(from)?.is_file() {
        return Err(io::Error::other("the index is not a regular file"));
    }
    fs::copy(from, to)?;
    Ok(())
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
        let worktrees = self.git.run(&["worktree", "list", "--porcelain", "-z"])?;
        let other = worktrees
            .stdout
            .split(|&byte| byte == 0)
            .filter_map(|field| field.strip_prefix(b"worktree "))
            // One that is gone holds nothing.
            .filter_map(|path| Path::new(OsStr::from_bytes(path)).canonicalize().ok())
            .any(|worktree| temp.starts_with(worktree));
        // With a separate git folder, that list names it in place of the main
        // worktree, so also ask from each folder above that has a `.git`.
        let common = self.common_dir()?.canonicalize()?;
        let mut ours = false;
        for folder in temp
            .ancestors()
            .filter(|folder| folder.join(".git").exists())
        {
            let args = ["rev-parse", "--git-common-dir"];
            match self.git.at(folder).run(&args) {
                Ok(output) => {
                    let found = folder.join(path_from(output)).canonicalize();
                    ours |= found.is_ok_and(|found| found == common);
                }
                // Unanswered is not "no".
                Err(Error::Timeout) => return Err(Error::Timeout),
                Err(_) => {}
            }
        }
        if other || ours {
            return Ok(None);
        }
        Ok(Some(Scratch::new(&temp)?))
    }

    /// The git folder that linked worktrees share.
    pub(super) fn common_dir(&self) -> Result<PathBuf, Error> {
        let common = self.git.run(&["rev-parse", "--git-common-dir"])?;
        Ok(self.root.join(path_from(common)))
    }

    /// Git sets the time of a shared index each time it reads one, whatever it
    /// is told. So for a split index, `git` is given a whole copy of the
    /// index, joined in a throwaway repository.
    pub(super) fn keep_shared_index(&self, git: &mut Git) -> Result<(), Error> {
        let index = self.git_dir.join("index");
        // Without an index, a shared one left behind is never read.
        if self.shared_indexes()?.is_empty() || !index.exists() {
            return Ok(());
        }
        let Some(scratch) = self.scratch()? else {
            return Err(Error::Git(
                "the temporary folder is inside the repository".into(),
            ));
        };
        let format = self.git.run(&["rev-parse", "--show-object-format"])?;
        let format = format!("--object-format={}", text(format));
        let throwaway = self.git.at(&scratch.0);
        throwaway.run(&["init", "-q", "--bare", "--template=", &format])?;
        // Read before the copy: an older time only makes git look closer.
        let modified = fs::metadata(&index)?.modified()?;
        let copy = scratch.0.join("index");
        copy_file(&index, &copy)?;
        // Listed after the index is copied: git writes a shared index before
        // the index that names it.
        for name in self.shared_indexes()? {
            copy_file(&self.git_dir.join(&name), &scratch.0.join(&name))?;
        }
        // Named, as `safe.bareRepository` may forbid finding it.
        throwaway.run(&["--git-dir=.", "update-index", "--no-split-index"])?;
        // Git trusts a file's recorded state only if the index is newer. The
        // copy may be read-only, which still lets its owner set the time.
        File::open(&copy)?.set_modified(modified)?;
        git.use_index(Arc::new(scratch));
        Ok(())
    }

    fn shared_indexes(&self) -> io::Result<Vec<OsString>> {
        let mut shared = Vec::new();
        for entry in fs::read_dir(&self.git_dir)? {
            let name = entry?.file_name();
            if name.as_bytes().starts_with(SHARED_INDEX) {
                shared.push(name);
            }
        }
        Ok(shared)
    }
}
