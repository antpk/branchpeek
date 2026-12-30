//! Joins a deleted path and a new one that are the same file. Git does not see
//! a plain `mv` to an untracked file, so this is done here.

use std::collections::{HashMap, HashSet, VecDeque};
use std::ffi::{OsStr, OsString};
use std::fs::{self, File};
use std::io::{self, Read};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::list::{Paths, SYMLINK, Sources, hash_files};
use super::run::Git;
use super::{Entry, Error, Kind, MAX_FILE_BYTES, RepoPath, Repository, State, path_from};

/// Limits of the comparison by similarity, for each side.
const MAX_FILES: usize = 1000;
const MAX_TOTAL_BYTES: u64 = 32 * 1024 * 1024;

/// Opening a pipe with this does not wait for a writer.
#[cfg(target_os = "linux")]
const O_NONBLOCK: i32 = 0o4000;
#[cfg(not(target_os = "linux"))]
const O_NONBLOCK: i32 = 0x4;

/// Positions of a deleted entry and of the new one it moved to.
type Pair = (usize, usize);

impl Repository {
    /// Turns each deleted and new entry that are one file into a moved entry
    /// at the new path.
    pub(super) fn pair_moves(
        &self,
        git: &Git,
        paths: &Paths,
        entries: &mut Vec<Entry>,
    ) -> Result<(), Error> {
        let side = |state| -> Vec<usize> {
            (0..entries.len())
                .filter(|&at| {
                    let entry = &entries[at];
                    entry.state == state && entry.kind != Kind::Submodule && !entry.conflicted
                })
                .collect()
        };
        let (mut deleted, mut new) = (side(State::Deleted), side(State::New));
        if deleted.is_empty() || new.is_empty() {
            return Ok(());
        }

        let mut pairs = self.identical(git, paths, entries, &deleted, &new)?;
        let paired: HashSet<usize> = pairs.iter().flat_map(|&(a, b)| [a, b]).collect();
        deleted.retain(|at| !paired.contains(at));
        new.retain(|at| !paired.contains(at));
        // On failure these stay deleted and new: the list matters more.
        if let Ok(similar) = self.similar(git, paths, entries, &deleted, &new) {
            pairs.extend(similar);
        }

        let mut gone = vec![false; entries.len()];
        for (from, to) in pairs {
            gone[from] = true;
            let old_path = entries[from].path.clone();
            entries[to].state = State::Moved;
            entries[to].old_path = Some(old_path);
        }
        let mut gone = gone.into_iter();
        entries.retain(|_| !gone.next().unwrap_or(false));
        Ok(())
    }

    /// Pairs by equal content, those with the same file name first.
    fn identical(
        &self,
        git: &Git,
        paths: &Paths,
        entries: &[Entry],
        deleted: &[usize],
        new: &[usize],
    ) -> Result<Vec<Pair>, Error> {
        let has = |kind| deleted.iter().any(|&at| entries[at].kind == kind);
        // A file over the limit is read only if a deleted one has its size, so
        // that a huge new file does not slow every listing.
        let old: String = deleted
            .iter()
            .filter_map(|&at| paths.get(&entries[at].path)?.base.as_ref())
            .map(|base| format!("{}\n", base.id))
            .collect();
        let sizes: HashSet<u64> = blob_sizes(git, &old)?.into_iter().flatten().collect();
        let mut folders = HashMap::new();
        // The object ids each new entry may stand for.
        let mut ids: Vec<(usize, String)> = Vec::new();
        let mut files: Vec<(usize, &OsStr)> = Vec::new();
        for &at in new {
            let Entry { path, kind, .. } = &entries[at];
            let Some(sources) = paths.get(path).filter(|_| has(*kind)) else {
                continue;
            };
            let mode = self.working_mode(path, sources, &mut folders);
            if *kind == Kind::Symlink {
                if mode == Some(SYMLINK)
                    && let Some(id) = self.link_id(git, path)?
                {
                    ids.push((at, id));
                }
            } else if mode.is_some_and(|mode| mode != SYMLINK)
                // Empty files are all alike; none is "the same file".
                && fs::symlink_metadata(self.root.join(path.as_path()))
                    .is_ok_and(|m| {
                        let size = m.len();
                        m.is_file() && size > 0 && (size <= MAX_FILE_BYTES || sizes.contains(&size))
                    })
            {
                files.push((at, path.as_path().as_os_str()));
            }
        }
        let names: Vec<&OsStr> = files.iter().map(|file| file.1).collect();
        for filtered in [true, false] {
            let hashed = hash_files(git, &names, filtered)?;
            let found = files.iter().zip(hashed);
            ids.extend(found.filter_map(|(file, id)| Some((file.0, id?))));
        }

        let name = |at: usize| entries[at].path.as_bytes().rsplit(|&b| b == b'/').next();
        let mut pairs = Vec::new();
        let mut paired = HashSet::new();
        for same_name in [true, false] {
            let mut free: HashMap<_, VecDeque<usize>> = HashMap::new();
            for &at in deleted.iter().filter(|at| !paired.contains(*at)) {
                let base = paths.get(&entries[at].path).and_then(|s| s.base.as_ref());
                if let Some(base) = base {
                    let name = name(at).filter(|_| same_name);
                    let key = (entries[at].kind == Kind::Symlink, base.id.as_str(), name);
                    free.entry(key).or_default().push_back(at);
                }
            }
            for (to, id) in &ids {
                if paired.contains(to) {
                    continue;
                }
                let name = name(*to).filter(|_| same_name);
                let key = (entries[*to].kind == Kind::Symlink, id.as_str(), name);
                if let Some(from) = free.get_mut(&key).and_then(VecDeque::pop_front) {
                    pairs.push((from, *to));
                    paired.extend([from, *to]);
                }
            }
        }
        Ok(pairs)
    }

    /// Pairs regular files by git's own measure of similarity, in a repository
    /// made for this, so that nothing is written to the real one.
    fn similar(
        &self,
        git: &Git,
        paths: &Paths,
        entries: &[Entry],
        deleted: &[usize],
        new: &[usize],
    ) -> Result<Vec<Pair>, Error> {
        let is_file = |at: &&usize| entries[**at].kind == Kind::File;
        let old: Vec<(usize, &str)> = deleted
            .iter()
            .filter(is_file)
            .filter_map(|&at| {
                let base = paths.get(&entries[at].path)?.base.as_ref()?;
                Some((at, base.id.as_str()))
            })
            .collect();
        if old.is_empty() || !new.iter().any(|at| is_file(&at)) {
            return Ok(Vec::new());
        }

        // Checked before anything is made: not even that may touch the repository.
        let temp = std::env::temp_dir().canonicalize()?;
        let common = git.run(&["rev-parse", "--git-common-dir"])?;
        for inside in [
            &self.root,
            &self.git_dir,
            &self.root.join(path_from(common)),
        ] {
            if temp.starts_with(inside.canonicalize()?) {
                return Ok(Vec::new());
            }
        }
        let scratch = Scratch::new(&temp)?;

        // Each side: entry positions, in the order of their copies.
        let mut sides = [Vec::new(), Vec::new()];
        let mut limits = [Limit::default(), Limit::default()];

        let ids: String = old.iter().map(|(_, id)| format!("{id}\n")).collect();
        let mut wanted = String::new();
        for (&(at, id), size) in old.iter().zip(blob_sizes(git, &ids)?) {
            if size.is_some_and(|size| limits[0].take(size)) {
                sides[0].push(at);
                wanted.push_str(id);
                wanted.push('\n');
            }
        }
        let blobs = git.output(&["cat-file", "--batch"], Some(wanted.as_bytes()), &[])?;
        let mut rest = blobs.stdout.as_slice();
        for number in 0..sides[0].len() {
            let content = next_blob(&mut rest).ok_or_else(|| Error::Git("no blob".into()))?;
            fs::write(scratch.0.join(format!("0-{number}")), content)?;
        }

        for &at in new.iter().filter(is_file) {
            let path = &entries[at].path;
            let Some(sources) = paths.get(path) else {
                continue;
            };
            if let Some(content) = self.small_file(path, sources)
                && limits[1].take(content.len() as u64)
            {
                let name = format!("1-{}", sides[1].len());
                fs::write(scratch.0.join(name), content)?;
                sides[1].push(at);
            }
        }
        if sides.iter().any(Vec::is_empty) {
            return Ok(Vec::new());
        }

        let tmp = Git::new(&scratch.0);
        tmp.run(&["init", "-q", "--template="])?;
        let mut trees = Vec::new();
        for (side, positions) in sides.iter().enumerate() {
            let mut args = vec!["hash-object", "-w", "--no-filters", "--"]
                .into_iter()
                .map(OsString::from)
                .collect::<Vec<_>>();
            args.extend((0..positions.len()).map(|n| format!("{side}-{n}").into()));
            let ids = String::from_utf8_lossy(&tmp.run(&args)?.stdout).into_owned();
            let mut info = Vec::new();
            for (id, &at) in ids.lines().zip(positions) {
                info.extend_from_slice(format!("100644 {id}\t").as_bytes());
                info.extend_from_slice(entries[at].path.as_bytes());
                info.push(0);
            }
            tmp.run(&["read-tree", "--empty"])?;
            let args = ["update-index", "-z", "--index-info"];
            let added = tmp.output(&args, Some(&info), &[])?;
            if added.code != 0 {
                return Err(added.error());
            }
            trees.push(String::from_utf8_lossy(&tmp.run(&["write-tree"])?.line()).into_owned());
        }
        let limit = format!("-l{MAX_FILES}");
        let args = ["diff-tree", "-r", "-M", "-z", &limit, &trees[0], &trees[1]];
        let diff = tmp.run(&args)?.stdout;

        let positions: HashMap<&[u8], usize> = sides
            .iter()
            .flatten()
            .map(|&at| (entries[at].path.as_bytes(), at))
            .collect();
        let mut pairs = Vec::new();
        let mut records = diff.split(|&byte| byte == 0);
        // `:modes ids status`, then one path, or two for a rename.
        while let Some(details) = records.next().filter(|r| !r.is_empty()) {
            let renamed = details.rsplit(|&b| b == b' ').next();
            let first = records.next();
            if renamed.is_some_and(|status| status.starts_with(b"R"))
                && let (Some(from), Some(to)) = (first, records.next())
                && let (Some(&from), Some(&to)) = (positions.get(from), positions.get(to))
            {
                pairs.push((from, to));
            }
        }
        Ok(pairs)
    }

    /// The content of a regular file of at most [`MAX_FILE_BYTES`], reached
    /// through real folders only.
    fn small_file(&self, path: &RepoPath, sources: &Sources) -> Option<Vec<u8>> {
        let full = self.root.join(path.as_path());
        // Looked at afresh each time, before and after opening.
        let check = || {
            let mode = self.working_mode(path, sources, &mut HashMap::new())?;
            let metadata = fs::symlink_metadata(&full).ok()?;
            (mode != SYMLINK && metadata.is_file() && metadata.len() <= MAX_FILE_BYTES)
                .then_some((metadata.dev(), metadata.ino()))
        };
        let before = check()?;
        let file = File::options()
            .read(true)
            .custom_flags(O_NONBLOCK)
            .open(&full)
            .ok()?;
        let opened = file.metadata().ok()?;
        if !opened.is_file() || (opened.dev(), opened.ino()) != before || check()? != before {
            return None;
        }
        let mut content = Vec::new();
        file.take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut content)
            .ok()?;
        (content.len() as u64 <= MAX_FILE_BYTES).then_some(content)
    }
}

/// The size of each object named on a line of `ids`.
fn blob_sizes(git: &Git, ids: &str) -> Result<Vec<Option<u64>>, Error> {
    let args = ["cat-file", "--batch-check=%(objectsize)"];
    let output = git.output(&args, Some(ids.as_bytes()), &[])?;
    let lines = String::from_utf8_lossy(&output.stdout);
    Ok(lines.lines().map(|line| line.parse().ok()).collect())
}

/// How much one side of the comparison by similarity holds.
#[derive(Default)]
struct Limit {
    files: usize,
    bytes: u64,
}

impl Limit {
    /// Counts a file of `size` bytes in, if there is room. Empty files are
    /// never paired.
    fn take(&mut self, size: u64) -> bool {
        let fits = size > 0
            && size <= MAX_FILE_BYTES
            && self.files < MAX_FILES
            && self.bytes + size <= MAX_TOTAL_BYTES;
        if fits {
            self.files += 1;
            self.bytes += size;
        }
        fits
    }
}

/// Splits the next `id type size`, content and newline off `cat-file --batch`.
fn next_blob<'a>(rest: &mut &'a [u8]) -> Option<&'a [u8]> {
    let end = rest.iter().position(|&byte| byte == b'\n')?;
    let header = std::str::from_utf8(&rest[..end]).ok()?;
    let size: usize = header.rsplit(' ').next()?.parse().ok()?;
    let after = &rest[end + 1..];
    let content = after.get(..size)?;
    *rest = after.get(size + 1..)?;
    Some(content)
}

/// A new temporary folder only its owner can enter, removed on drop.
struct Scratch(PathBuf);

impl Scratch {
    fn new(parent: &Path) -> io::Result<Scratch> {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |time| time.as_nanos());
        let name = format!(
            "branchpeek-moves-{}-{}-{nanos}",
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
