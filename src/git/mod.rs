//! Reads a repository by running the installed `git`, changing nothing.

mod list;
mod moves;
mod name;
mod path;
mod read;
mod run;
mod scratch;

use std::ffi::{OsStr, OsString};
use std::fmt;
use std::io;
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::path::{Path, PathBuf};
use std::time::Instant;

pub use list::{Entry, Kind, State};
pub use name::{Named, identify};
pub use path::RepoPath;
pub use read::{Content, Version, Versions};
use run::{Git, Output};

/// The largest version of a file whose content is read.
pub const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;

#[derive(Debug)]
pub enum Error {
    NotARepository,
    BareRepository,
    InsideGitDir,
    /// The repository's settings put its working folder somewhere that does
    /// not belong to it.
    ForeignWorkTree,
    UnknownTarget,
    NoCommits,
    UnrelatedHistories,
    BadPath,
    /// Neither the base nor the working folder has such a file.
    NotFound,
    /// The deadline passed; see [`Repository::set_deadline`].
    Timeout,
    /// Git failed; the text is its own message.
    Git(String),
    Io(io::Error),
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::NotARepository => f.write_str("not a git repository"),
            Error::BareRepository => f.write_str("a bare repository has no working files"),
            Error::InsideGitDir => f.write_str("this folder is inside the git folder"),
            Error::ForeignWorkTree => {
                f.write_str("the repository's working folder does not belong to it")
            }
            Error::UnknownTarget => f.write_str("no commit has the target's name"),
            Error::NoCommits => f.write_str("there are no commits yet"),
            Error::UnrelatedHistories => f.write_str("the target shares no history with HEAD"),
            Error::BadPath => f.write_str("not a path inside the repository"),
            Error::NotFound => f.write_str("no such file in the comparison"),
            Error::Timeout => f.write_str("git took too long and was stopped"),
            Error::Git(message) => write!(f, "git failed: {message}"),
            Error::Io(error) => write!(f, "could not run git: {error}"),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Io(error) => Some(error),
            _ => None,
        }
    }
}

impl From<io::Error> for Error {
    fn from(error: io::Error) -> Error {
        Error::Io(error)
    }
}

/// What HEAD is. Commit ids are in hexadecimal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Head {
    Branch(OsString),
    Detached(String),
    /// On a branch that has no commit yet.
    Unborn(OsString),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Operation {
    Merge,
    Rebase,
    CherryPick,
    Revert,
}

/// A local or remote branch that can be compared with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Branch {
    /// The short name, for people: `main`, `origin/main`.
    pub name: OsString,
    /// The full ref name, which no tag or other branch can shadow. Use this as
    /// a [`Comparison`] target.
    pub full_ref: OsString,
    pub remote: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Facts {
    pub root: PathBuf,
    pub head: Head,
    pub operation: Option<Operation>,
    pub default_target: Option<Branch>,
    pub targets: Vec<Branch>,
}

/// What the working files are compared with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Comparison {
    /// HEAD.
    Uncommitted,
    /// The merge base of HEAD and `target`.
    Branch { target: OsString },
}

/// A resolved [`Comparison`]. Keep one so that separate reads agree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Base {
    commit: Option<String>,
}

impl Base {
    /// The commit compared with; `None` compares with nothing, as there are
    /// no commits yet.
    pub fn commit(&self) -> Option<&str> {
        self.commit.as_deref()
    }
}

#[derive(Debug)]
pub struct Repository {
    git: Git,
    root: PathBuf,
    git_dir: PathBuf,
}

impl Repository {
    /// Opens the repository or linked worktree that holds `dir`.
    pub fn open(dir: impl AsRef<Path>) -> Result<Repository, Error> {
        Repository::open_with(dir.as_ref(), None)
    }

    /// Like [`Repository::open`], with a deadline that also covers opening.
    pub fn open_until(dir: impl AsRef<Path>, deadline: Instant) -> Result<Repository, Error> {
        Repository::open_with(dir.as_ref(), Some(deadline))
    }

    /// From now on, any git process still running at `deadline` is killed with
    /// whatever it started, none is started after it, and the call that needed
    /// it returns [`Error::Timeout`].
    pub fn set_deadline(&mut self, deadline: Instant) {
        self.git.set_deadline(Some(deadline));
    }

    fn open_with(dir: &Path, deadline: Option<Instant>) -> Result<Repository, Error> {
        if !dir.is_dir() {
            return Err(Error::NotARepository);
        }
        // Git is always told an absolute folder.
        let mut given = Git::new(std::path::absolute(dir)?);
        given.set_deadline(deadline);
        let kind = given.output(
            &["rev-parse", "--is-bare-repository", "--is-inside-git-dir"],
            None,
            &[],
        )?;
        if kind.code != 0 {
            let missing = b"not a git repository";
            let found = kind.stderr.windows(missing.len()).any(|w| w == missing);
            return Err(if found {
                Error::NotARepository
            } else {
                kind.error()
            });
        }
        match kind.stdout.as_slice() {
            b"false\nfalse\n" => {}
            [b't', ..] => return Err(Error::BareRepository),
            _ => return Err(Error::InsideGitDir),
        }
        let git_dir = path_from(given.run(&["rev-parse", "--absolute-git-dir"])?);
        let root = path_from(given.run(&["rev-parse", "--show-toplevel"])?);

        // `core.worktree` can name any folder. Accept the root only if git,
        // started there, finds this same repository.
        let git = given.at(&root);
        let back = git.output(&["rev-parse", "--absolute-git-dir"], None, &[])?;
        if back.code != 0 || path_from(back).canonicalize()? != git_dir.canonicalize()? {
            return Err(Error::ForeignWorkTree);
        }
        Ok(Repository { git, root, git_dir })
    }

    pub fn facts(&self) -> Result<Facts, Error> {
        let branch = self
            .git
            .output(&["symbolic-ref", "-q", "HEAD"], None, &[])?;
        let commit = self.head_commit()?;
        let head = match branch.code {
            0 => {
                let full = branch.line();
                let name = full.strip_prefix(b"refs/heads/").unwrap_or(&full);
                let name = OsStr::from_bytes(name).to_owned();
                match commit {
                    Some(_) => Head::Branch(name),
                    None => Head::Unborn(name),
                }
            }
            1 => match commit {
                Some(id) => Head::Detached(id),
                None => return Err(Error::Git("HEAD names no commit".into())),
            },
            _ => return Err(branch.error()),
        };
        let (targets, default_target) = self.targets()?;
        Ok(Facts {
            root: self.root.clone(),
            head,
            operation: self.operation(),
            default_target,
            targets,
        })
    }

    pub fn resolve(&self, comparison: &Comparison) -> Result<Base, Error> {
        let target = match comparison {
            Comparison::Uncommitted => {
                return Ok(Base {
                    commit: self.head_commit()?,
                });
            }
            Comparison::Branch { target } => target,
        };
        // Not commit names, and `:` makes git read the index.
        if matches!(target.as_bytes(), [b':' | b'^', ..]) {
            return Err(Error::UnknownTarget);
        }
        let mut name = target.clone();
        name.push("^{commit}");
        let args = [
            OsStr::new("rev-parse"),
            OsStr::new("--verify"),
            OsStr::new("--end-of-options"),
            &name,
        ];
        let found = self.git.output(&args, None, &[])?;
        if found.code != 0 {
            return Err(Error::UnknownTarget);
        }
        let target = text(found);
        let head = self.head_commit()?.ok_or(Error::NoCommits)?;
        let base = self
            .git
            .output(&["merge-base", &head, &target], None, &[])?;
        match base.code {
            0 => Ok(Base {
                commit: Some(text(base)),
            }),
            1 => Err(Error::UnrelatedHistories),
            _ => Err(base.error()),
        }
    }

    /// Git for an operation that reads working files, with every filter now
    /// configured switched off and a split index kept as it is. Settings can change while a repository is
    /// open, so call this afresh for each such operation.
    fn working_git(&self) -> Result<Git, Error> {
        let mut git = self.git.clone();
        git.disable_filters()?;
        self.keep_shared_index(&mut git)?;
        Ok(git)
    }

    /// `None` when HEAD's branch has no commit yet.
    fn head_commit(&self) -> Result<Option<String>, Error> {
        let head = self
            .git
            .output(&["rev-parse", "-q", "--verify", "HEAD"], None, &[])?;
        match head.code {
            0 => Ok(Some(text(head))),
            1 => Ok(None),
            _ => Err(head.error()),
        }
    }

    fn operation(&self) -> Option<Operation> {
        let has = |name: &str| self.git_dir.join(name).exists();
        // A rebase comes first: while stopped it may also leave the marks of a
        // merge or cherry-pick. `rebase-apply/applying` is `git am`.
        if has("rebase-merge") || (has("rebase-apply") && !has("rebase-apply/applying")) {
            Some(Operation::Rebase)
        } else if has("MERGE_HEAD") {
            Some(Operation::Merge)
        } else if has("CHERRY_PICK_HEAD") {
            Some(Operation::CherryPick)
        } else if has("REVERT_HEAD") {
            Some(Operation::Revert)
        } else {
            None
        }
    }

    /// All branches, and the one to compare with unless told otherwise.
    fn targets(&self) -> Result<(Vec<Branch>, Option<Branch>), Error> {
        let remotes = self.git.run(&["remote"])?.stdout;
        let remotes: Vec<&[u8]> = remotes
            .split(|&byte| byte == b'\n')
            .filter(|name| !name.is_empty())
            .collect();
        let remote = if remotes.contains(&&b"origin"[..]) {
            Some(&b"origin"[..])
        } else if let [only] = remotes[..] {
            Some(only)
        } else {
            None
        };
        let remote_head = remote.map(|name| [b"refs/remotes/", name, b"/HEAD"].concat());

        // Ref names cannot hold newlines or NUL.
        let refs = self
            .git
            .run(&[
                "for-each-ref",
                "--format=%(refname)%00%(symref)",
                "refs/heads",
                "refs/remotes",
            ])?
            .stdout;
        let mut targets = Vec::new();
        let mut preferred = None;
        for line in refs.split(|&byte| byte == b'\n') {
            let mut fields = line.split(|&byte| byte == 0);
            let (Some(full), Some(symref)) = (fields.next(), fields.next()) else {
                continue;
            };
            if !symref.is_empty() {
                if Some(full) == remote_head.as_deref() {
                    preferred = Some(symref.to_vec());
                }
                continue;
            }
            let (name, remote) = match full.strip_prefix(b"refs/heads/") {
                Some(name) => (name, false),
                None => match full.strip_prefix(b"refs/remotes/") {
                    Some(name) => (name, true),
                    None => continue,
                },
            };
            targets.push(Branch {
                name: OsStr::from_bytes(name).to_owned(),
                full_ref: OsStr::from_bytes(full).to_owned(),
                remote,
            });
        }

        let mut wanted: Vec<Vec<u8>> = preferred.into_iter().collect();
        if let Some(remote) = remote {
            for name in [&b"/main"[..], b"/master"] {
                wanted.push([b"refs/remotes/", remote, name].concat());
            }
        }
        wanted.push(b"refs/heads/main".to_vec());
        wanted.push(b"refs/heads/master".to_vec());
        let default = wanted.iter().find_map(|full| {
            targets
                .iter()
                .find(|branch| branch.full_ref.as_bytes() == full)
        });
        let default = default.cloned();
        Ok((targets, default))
    }
}

/// One line of output that is ASCII, such as a commit id.
fn text(output: Output) -> String {
    String::from_utf8_lossy(&output.line()).into_owned()
}

fn path_from(output: Output) -> PathBuf {
    OsString::from_vec(output.line()).into()
}
