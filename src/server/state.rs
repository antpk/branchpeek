//! What the server keeps: the private state folder with its key and lock, the
//! program's identity, and the folders that are open. Unix only.

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::fs::{self, DirBuilder, File, OpenOptions, Permissions, TryLockError};
use std::hint::black_box;
use std::io::{self, ErrorKind, Read, Write};
use std::os::unix::ffi::{OsStrExt, OsStringExt};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::io::{AsRawFd, FromRawFd};
use std::os::unix::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use super::entrance::FolderId;

const KEY_FILE: &str = "key";
const LOCK_FILE: &str = "server.lock";
const SOCKET_FILE: &str = "server.sock";
const LOG_FILE: &str = "server.log";
/// The key in hex: 128 bits.
const KEY_LENGTH: usize = 32;

/// Where the state folder should be, from the environment that `var` reads
/// (`|name| std::env::var_os(name)` outside tests). Empty values count as unset.
///
/// Paths must be absolute, because the server changes to `/`. A relative
/// `XDG_STATE_HOME` is ignored, as its specification says.
pub fn locate(var: impl Fn(&str) -> Option<OsString>) -> io::Result<PathBuf> {
    let get = |name| {
        var(name)
            .filter(|value| !value.is_empty())
            .map(PathBuf::from)
    };
    let absolute = |name: &str, path: PathBuf| {
        if path.is_absolute() {
            Ok(path)
        } else {
            Err(refusal(format!(
                "{name} must be an absolute path, not {}",
                path.display()
            )))
        }
    };
    if let Some(dir) = get("BRANCHPEEK_STATE_DIR") {
        return absolute("BRANCHPEEK_STATE_DIR", dir);
    }
    if let Some(base) = get("XDG_STATE_HOME").filter(|base| base.is_absolute()) {
        return Ok(base.join("branchpeek"));
    }
    match get("HOME") {
        Some(home) => Ok(absolute("HOME", home)?.join(".local/state/branchpeek")),
        None => Err(refusal(
            "set HOME or BRANCHPEEK_STATE_DIR, so there is a place for the state folder".into(),
        )),
    }
}

/// The state folder, known to be private.
#[derive(Debug)]
pub struct StateDir {
    dir: PathBuf,
}

/// Held by the one running server for as long as it lives.
#[derive(Debug)]
pub struct ServerLock {
    _file: File,
}

impl ServerLock {
    /// The descriptor of the held lock, to hand to a child that starts the
    /// server. Dropping it closes the descriptor; the lock is then the
    /// child's alone.
    pub fn as_raw_fd(&self) -> libc::c_int {
        self._file.as_raw_fd()
    }
}

impl StateDir {
    /// Creates the folder if needed and makes it private (mode 0700). Refuses
    /// one that is not a real directory, cannot be made private, or is too
    /// deep for the control socket.
    pub fn prepare(dir: PathBuf) -> io::Result<Self> {
        // A trailing slash or `.` would make the check below follow a link.
        let dir: PathBuf = dir.components().collect();
        check_socket_path(&dir.join(SOCKET_FILE))?;
        let shown = dir.display();
        let cannot = |what: &str, e: io::Error| {
            io::Error::new(e.kind(), format!("cannot {what} {shown}: {e}"))
        };

        if let Err(e) = fs::symlink_metadata(&dir) {
            if e.kind() != ErrorKind::NotFound {
                return Err(cannot("look at the state folder", e));
            }
            DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&dir)
                .map_err(|e| cannot("create the state folder", e))?;
        }
        let metadata =
            fs::symlink_metadata(&dir).map_err(|e| cannot("look at the state folder", e))?;
        if !metadata.is_dir() {
            return Err(refusal(format!(
                "the state folder {shown} is not a real directory"
            )));
        }
        // Fails for another user's folder, even one that is already 0700.
        fs::set_permissions(&dir, Permissions::from_mode(0o700))
            .map_err(|e| cannot("make private the state folder", e))?;
        let mode = fs::symlink_metadata(&dir)
            .map_err(|e| cannot("look at the state folder", e))?
            .permissions()
            .mode();
        if mode & 0o777 != 0o700 {
            return Err(refusal(format!("cannot make {shown} private")));
        }
        Ok(Self { dir })
    }

    pub fn path(&self) -> &Path {
        &self.dir
    }

    pub fn socket_path(&self) -> PathBuf {
        self.dir.join(SOCKET_FILE)
    }

    pub fn log_path(&self) -> PathBuf {
        self.dir.join(LOG_FILE)
    }

    /// The stored key, made first if there is none. Processes that start
    /// together all get the same one.
    pub fn key(&self) -> io::Result<Key> {
        let path = self.dir.join(KEY_FILE);
        match read_key(&path) {
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            result => return result,
        }

        // Written in full under another name, then linked: linking never
        // replaces a key, and no one can see half of one.
        let draft = self.dir.join(format!("{KEY_FILE}.{}", random_hex()?));
        let made = write_new(&draft, random_hex()?.as_bytes())
            .and_then(|()| match fs::hard_link(&draft, &path) {
                Err(e) if e.kind() == ErrorKind::AlreadyExists => Ok(()),
                result => result,
            })
            .map_err(|e| io::Error::new(e.kind(), format!("cannot make {}: {e}", path.display())));
        let _ = fs::remove_file(&draft);
        made?;
        read_key(&path)
    }

    /// Takes a lock descriptor handed over by the starting command: it must
    /// be the same file as the lock in this folder, and no other open file
    /// may hold the lock. The adopted lock is held until it is dropped.
    pub fn adopt_lock(&self, fd: libc::c_int) -> io::Result<ServerLock> {
        let path = self.dir.join(LOCK_FILE);
        let cannot = |e: io::Error| {
            io::Error::new(e.kind(), format!("cannot adopt {}: {e}", path.display()))
        };
        // SAFETY: the descriptor belongs to this process and is used nowhere
        // else; ownership passes to the lock, which closes it when dropped.
        let file = unsafe { File::from_raw_fd(fd) };
        let held = file.metadata().map_err(cannot)?;
        let lock = fs::metadata(&path).map_err(cannot)?;
        if held.dev() != lock.dev() || held.ino() != lock.ino() {
            return Err(refusal(format!(
                "the handed-over lock is not {}; refusing it",
                path.display()
            )));
        }
        match file.try_lock() {
            Ok(()) => Ok(ServerLock { _file: file }),
            Err(TryLockError::WouldBlock) => Err(refusal(format!(
                "another process holds {}; refusing the handed-over lock",
                path.display()
            ))),
            Err(TryLockError::Error(e)) => Err(cannot(e)),
        }
    }

    /// Takes the server's lock, or `None` if another process holds it.
    pub fn try_lock(&self) -> io::Result<Option<ServerLock>> {
        let path = self.dir.join(LOCK_FILE);
        let cannot =
            |e: io::Error| io::Error::new(e.kind(), format!("cannot lock {}: {e}", path.display()));
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(&path)
            .map_err(cannot)?;
        match file.try_lock() {
            Ok(()) => Ok(Some(ServerLock { _file: file })),
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(TryLockError::Error(e)) => Err(cannot(e)),
        }
    }
}

/// Checks that a Unix socket can be bound at `path`.
fn check_socket_path(path: &Path) -> io::Result<()> {
    SocketAddr::from_pathname(path).map(drop).map_err(|e| {
        refusal(format!(
            "cannot use {} as the control socket ({} bytes: {e}); \
             set BRANCHPEEK_STATE_DIR to a shorter path",
            path.display(),
            path.as_os_str().len()
        ))
    })
}

fn refusal(message: String) -> io::Error {
    io::Error::new(ErrorKind::InvalidInput, message)
}

/// 128 random bits in hex.
fn random_hex() -> io::Result<String> {
    let mut bytes = [0; KEY_LENGTH / 2];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    Ok(format!("{:032x}", u128::from_be_bytes(bytes)))
}

/// Writes a file that must not exist yet, readable by its owner only.
fn write_new(path: &Path, content: &[u8]) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    // The umask may have taken permissions away.
    file.set_permissions(Permissions::from_mode(0o600))?;
    file.write_all(content)?;
    file.sync_all()
}

fn read_key(path: &Path) -> io::Result<Key> {
    let cannot =
        |e: io::Error| io::Error::new(e.kind(), format!("cannot read {}: {e}", path.display()));
    let bad = || {
        refusal(format!(
            "{} does not hold a key; delete it to have a new one made",
            path.display()
        ))
    };
    // Checked before opening: opening a pipe would hang.
    if !fs::symlink_metadata(path).map_err(cannot)?.is_file() {
        return Err(bad());
    }
    let file = File::open(path).map_err(cannot)?;
    file.set_permissions(Permissions::from_mode(0o600))
        .map_err(cannot)?;
    let mut text = Vec::new();
    file.take(KEY_LENGTH as u64 + 1)
        .read_to_end(&mut text)
        .map_err(cannot)?;
    let hex = |b: &u8| matches!(b, b'0'..=b'9' | b'a'..=b'f');
    if text.len() != KEY_LENGTH || !text.iter().all(hex) {
        return Err(bad());
    }
    String::from_utf8(text).map(Key).map_err(|_| bad())
}

/// The secret that every private address carries.
#[derive(Clone)]
pub struct Key(String);

impl Key {
    /// The key as it appears in an address.
    pub fn as_str(&self) -> &str {
        &self.0
    }

    /// Compares in a time that does not depend on where the two differ.
    pub fn matches(&self, candidate: &[u8]) -> bool {
        let key = self.0.as_bytes();
        if candidate.len() != key.len() {
            return false;
        }
        let difference = key
            .iter()
            .zip(candidate)
            .fold(0, |sum, (a, b)| black_box(sum | (a ^ b)));
        difference == 0
    }
}

/// Which build this program is: version, size and modification time. Read it
/// once at startup, before the file can be replaced by another build.
pub fn program_identity() -> io::Result<String> {
    identity_of(&std::env::current_exe()?)
}

fn identity_of(program: &Path) -> io::Result<String> {
    let metadata = fs::metadata(program).map_err(|e| {
        io::Error::new(
            e.kind(),
            format!("cannot look at the program {}: {e}", program.display()),
        )
    })?;
    let modified = metadata
        .modified()?
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    Ok(format!(
        "{} {} {}.{:09}",
        env!("CARGO_PKG_VERSION"),
        metadata.len(),
        modified.as_secs(),
        modified.subsec_nanos()
    ))
}

/// The id of a canonical path: 128-bit FNV-1a of its bytes.
pub fn folder_id(path: &Path) -> FolderId {
    const OFFSET: u128 = 0x6c62_272e_07bb_0142_62b8_2175_6295_c58d;
    const PRIME: u128 = 0x0000_0000_0100_0000_0000_0000_0000_013b;
    path.as_os_str()
        .as_bytes()
        .iter()
        .fold(OFFSET, |hash, &byte| {
            (hash ^ u128::from(byte)).wrapping_mul(PRIME)
        })
}

/// A folder id as it appears in an address.
pub fn id_hex(id: FolderId) -> String {
    format!("{id:032x}")
}

/// Which directory a path led to: device, inode and, where the file system
/// records it, the time it was made, as an inode can be used again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Identity(u64, u64, Option<SystemTime>);

impl Identity {
    /// Of a real directory; `None` for a link, anything else or nothing.
    pub fn of_dir(path: &Path) -> Option<Identity> {
        let metadata = fs::symlink_metadata(path).ok()?;
        metadata.is_dir().then(|| Self::of(&metadata))
    }

    pub fn of(metadata: &fs::Metadata) -> Identity {
        Identity(metadata.dev(), metadata.ino(), metadata.created().ok())
    }
}

/// The most bytes of a `.git` file that are read; a larger one is refused.
const GIT_FILE_LIMIT: u64 = 8 * 1024;

/// A repository's root and its `.git`, as they were found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Marks {
    root: Identity,
    git: Identity,
    /// What a `.git` file says, or where a `.git` link leads. It decides which
    /// repository answers.
    says: Vec<u8>,
}

impl Marks {
    /// `None` without a real root folder and a `.git` that can be read.
    pub fn of(root: &Path) -> Option<Marks> {
        let dot_git = root.join(".git");
        let metadata = fs::symlink_metadata(&dot_git).ok()?;
        let says = if metadata.is_dir() {
            Vec::new()
        } else if metadata.is_symlink() {
            fs::read_link(&dot_git).ok()?.into_os_string().into_vec()
        } else {
            // Never waits, should a pipe have taken the file's place.
            let file = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(&dot_git)
                .ok()?;
            if !file.metadata().ok()?.is_file() {
                return None;
            }
            let mut says = Vec::new();
            file.take(GIT_FILE_LIMIT + 1).read_to_end(&mut says).ok()?;
            if says.len() as u64 > GIT_FILE_LIMIT {
                return None;
            }
            says
        };
        Some(Marks {
            root: Identity::of_dir(root)?,
            git: Identity::of(&metadata),
            says,
        })
    }
}

/// An open folder, as it was when it was opened.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Opened {
    pub path: PathBuf,
    /// `None` if it was gone again at once; such a folder never matches.
    pub identity: Option<Identity>,
    /// The repository's root and its marks, once found.
    root: Option<(PathBuf, Marks)>,
}

impl Opened {
    /// Whether the path still leads to the directory that was opened, through
    /// no link, and its repository, if found before, is still that one.
    pub fn unchanged(&self) -> bool {
        self.identity.is_some()
            && Identity::of_dir(&self.path) == self.identity
            && fs::canonicalize(&self.path).is_ok_and(|path| path == self.path)
            && self
                .root
                .as_ref()
                .is_none_or(|(root, marks)| Marks::of(root).as_ref() == Some(marks))
    }
}

/// The open folders, kept in memory only.
pub struct Folders {
    paths: BTreeMap<FolderId, Opened>,
    id_of: fn(&Path) -> FolderId,
}

impl Default for Folders {
    fn default() -> Self {
        Self::with_ids(folder_id)
    }
}

impl Folders {
    fn with_ids(id_of: fn(&Path) -> FolderId) -> Self {
        Self {
            paths: BTreeMap::new(),
            id_of,
        }
    }

    /// Opens a folder, or finds it already open. Pass an absolute path: the
    /// server's own current folder means nothing to the caller.
    pub fn open(&mut self, folder: &Path) -> io::Result<FolderId> {
        let cannot = |e: io::Error| {
            io::Error::new(e.kind(), format!("cannot open {}: {e}", folder.display()))
        };
        let path = fs::canonicalize(folder).map_err(cannot)?;
        if !fs::metadata(&path).map_err(cannot)?.is_dir() {
            return Err(refusal(format!("{} is not a folder", path.display())));
        }
        let id = (self.id_of)(&path);
        if let Some(first) = self.paths.get(&id).filter(|first| first.path != path) {
            return Err(refusal(format!(
                "cannot open {}: its address is already taken by {}",
                path.display(),
                first.path.display()
            )));
        }
        // Opening again starts afresh: the folder is what it is now.
        let opened = Opened {
            identity: Identity::of_dir(&path),
            path,
            root: None,
        };
        self.paths.insert(id, opened);
        Ok(id)
    }

    /// The path of an open folder.
    pub fn path(&self, id: FolderId) -> Option<&Path> {
        self.paths.get(&id).map(|opened| opened.path.as_path())
    }

    pub fn opened(&self, id: FolderId) -> Option<Opened> {
        self.paths.get(&id).cloned()
    }

    /// Records the repository found for an open folder. `false` if another
    /// was found for it before, so that the folder never changes to it.
    pub fn keep_root(&mut self, id: FolderId, root: &Path, marks: Marks) -> bool {
        let Some(opened) = self.paths.get_mut(&id) else {
            return false;
        };
        let found = (root.to_owned(), marks);
        *opened.root.get_or_insert_with(|| found.clone()) == found
    }

    /// Every open folder, in id order.
    pub fn iter(&self) -> impl Iterator<Item = (FolderId, &Path)> {
        self.paths
            .iter()
            .map(|(&id, opened)| (id, opened.path.as_path()))
    }
}

#[cfg(test)]
mod tests {
    use std::ffi::OsStr;
    use std::os::unix::fs::symlink;

    use super::*;

    /// A temporary folder, removed when dropped.
    struct Temp(PathBuf);

    impl Temp {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!("bp-{}", &random_hex().unwrap()[..12]));
            fs::create_dir(&path).unwrap();
            Self(fs::canonicalize(path).unwrap())
        }

        fn join(&self, name: impl AsRef<Path>) -> PathBuf {
            self.0.join(name)
        }

        fn state(&self) -> StateDir {
            StateDir::prepare(self.join("s")).unwrap()
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().permissions().mode() & 0o777
    }

    fn located(vars: &[(&str, &str)]) -> io::Result<PathBuf> {
        locate(|name| {
            vars.iter()
                .find(|(n, _)| *n == name)
                .map(|(_, value)| value.into())
        })
    }

    #[test]
    fn the_state_folder_comes_from_the_environment_in_order() {
        let all = [
            ("BRANCHPEEK_STATE_DIR", "/a"),
            ("XDG_STATE_HOME", "/b"),
            ("HOME", "/c"),
        ];
        assert_eq!(located(&all).unwrap(), Path::new("/a"));
        assert_eq!(located(&all[1..]).unwrap(), Path::new("/b/branchpeek"));
        let home = Path::new("/c/.local/state/branchpeek");
        assert_eq!(located(&all[2..]).unwrap(), home);
        for unusable in ["", "relative"] {
            let vars = [("XDG_STATE_HOME", unusable), ("HOME", "/c")];
            assert_eq!(located(&vars).unwrap(), home);
        }
        assert!(located(&[]).is_err());
        assert!(located(&[("HOME", "relative")]).is_err());
        assert!(located(&[("BRANCHPEEK_STATE_DIR", "relative")]).is_err());
    }

    #[test]
    fn the_state_folder_is_made_and_kept_private() {
        let temp = Temp::new();
        let dir = temp.join("a/b");
        StateDir::prepare(dir.clone()).unwrap();
        assert_eq!(mode(&dir), 0o700);
        fs::set_permissions(&dir, Permissions::from_mode(0o755)).unwrap();
        StateDir::prepare(dir.clone()).unwrap();
        assert_eq!(mode(&dir), 0o700);
    }

    #[test]
    fn a_link_or_a_file_is_not_a_state_folder() {
        let temp = Temp::new();
        fs::create_dir(temp.join("real")).unwrap();
        fs::set_permissions(temp.join("real"), Permissions::from_mode(0o755)).unwrap();
        symlink(temp.join("real"), temp.join("link")).unwrap();
        symlink(temp.join("missing"), temp.join("dangling")).unwrap();
        fs::write(temp.join("file"), "").unwrap();
        for name in ["link", "link/", "link/.", "dangling", "file"] {
            let error = StateDir::prepare(temp.join(name)).unwrap_err();
            assert!(error.to_string().contains("not a real directory"), "{name}");
        }
        assert_eq!(mode(&temp.join("real")), 0o755);
    }

    #[test]
    fn a_socket_path_over_the_limit_is_refused() {
        let temp = Temp::new();
        let dir = temp.join("x".repeat(120));
        let error = StateDir::prepare(dir.clone()).unwrap_err();
        assert!(error.to_string().contains("BRANCHPEEK_STATE_DIR"));
        assert!(!dir.exists());
    }

    #[test]
    fn the_key_is_random_private_and_stable() {
        let temp = Temp::new();
        let state = temp.state();
        let key = state.key().unwrap();
        assert_eq!(key.as_str().len(), 32);
        assert_eq!(mode(&state.path().join(KEY_FILE)), 0o600);
        assert_eq!(state.key().unwrap().as_str(), key.as_str());
        // No draft is left behind.
        assert_eq!(fs::read_dir(state.path()).unwrap().count(), 1);

        fs::set_permissions(state.path().join(KEY_FILE), Permissions::from_mode(0o644)).unwrap();
        state.key().unwrap();
        assert_eq!(mode(&state.path().join(KEY_FILE)), 0o600);

        fs::remove_file(state.path().join(KEY_FILE)).unwrap();
        assert_ne!(state.key().unwrap().as_str(), key.as_str());
    }

    #[test]
    fn starting_together_gives_one_key() {
        for _ in 0..20 {
            let temp = Temp::new();
            let state = temp.state();
            let keys: Vec<String> = std::thread::scope(|scope| {
                let both: Vec<_> = (0..4)
                    .map(|_| scope.spawn(|| state.key().unwrap().0))
                    .collect();
                both.into_iter().map(|t| t.join().unwrap()).collect()
            });
            assert!(keys.iter().all(|key| *key == keys[0]));
        }
    }

    #[test]
    fn a_damaged_key_is_refused_and_left_alone() {
        let temp = Temp::new();
        let state = temp.state();
        let path = state.path().join(KEY_FILE);
        for content in ["", "short", &"g".repeat(32), &"a".repeat(33)] {
            fs::write(&path, content).unwrap();
            assert!(state.key().is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), content);
        }
        fs::remove_file(&path).unwrap();
        fs::write(temp.join("elsewhere"), "a".repeat(32)).unwrap();
        symlink(temp.join("elsewhere"), &path).unwrap();
        assert!(state.key().is_err());
    }

    #[test]
    fn keys_compare_whole() {
        let key = Key("0123456789abcdef".repeat(2));
        assert!(key.matches(key.as_str().as_bytes()));
        assert!(!key.matches(b""));
        assert!(!key.matches(&key.as_str().as_bytes()[..31]));
        assert!(!key.matches(format!("{}0", key.as_str()).as_bytes()));
        assert!(!key.matches(format!("1{}", &key.as_str()[1..]).as_bytes()));
        assert!(!key.matches(format!("{}0", &key.as_str()[..31]).as_bytes()));
    }

    #[test]
    fn only_one_holds_the_lock() {
        let temp = Temp::new();
        let state = temp.state();
        let held = state.try_lock().unwrap();
        assert!(held.is_some());
        assert!(state.try_lock().unwrap().is_none());
        drop(held);
        assert!(state.try_lock().unwrap().is_some());
    }

    #[test]
    fn identity_changes_with_the_program() {
        let temp = Temp::new();
        let program = temp.join("program");
        fs::write(&program, "one").unwrap();
        let first = identity_of(&program).unwrap();
        assert_eq!(identity_of(&program).unwrap(), first);
        assert!(first.starts_with(concat!(env!("CARGO_PKG_VERSION"), " 3 ")));
        fs::write(&program, "three").unwrap();
        assert_ne!(identity_of(&program).unwrap(), first);
        assert!(program_identity().is_ok());
    }

    #[test]
    fn ids_are_fnv_1a_in_hex() {
        assert_eq!(
            id_hex(folder_id(Path::new(""))),
            "6c62272e07bb014262b821756295c58d"
        );
        assert_eq!(
            id_hex(folder_id(Path::new("a"))),
            "d228cb696f1a8caf78912b704e4a8964"
        );
        assert_eq!(id_hex(1).len(), 32);
        let raw = |bytes| folder_id(Path::new(OsStr::from_bytes(bytes)));
        assert_ne!(raw(b"/\xfe"), raw(b"/\xff"));
    }

    #[test]
    fn folders_are_opened_once_by_their_canonical_path() {
        let temp = Temp::new();
        fs::create_dir(temp.join("one")).unwrap();
        fs::create_dir(temp.join("two")).unwrap();
        symlink(temp.join("one"), temp.join("link")).unwrap();
        fs::write(temp.join("file"), "").unwrap();

        let mut folders = Folders::default();
        let one = folders.open(&temp.join("one")).unwrap();
        assert_eq!(folders.open(&temp.join("link")).unwrap(), one);
        assert_eq!(folders.open(&temp.join("two/../one/")).unwrap(), one);
        let two = folders.open(&temp.join("two")).unwrap();
        assert_ne!(one, two);
        assert_eq!(folders.path(one), Some(temp.join("one").as_path()));
        assert_eq!(folders.iter().count(), 2);
        assert!(folders.open(&temp.join("file")).is_err());
        assert!(folders.open(&temp.join("missing")).is_err());
        assert_eq!(folders.iter().count(), 2);
    }

    #[test]
    fn a_taken_id_is_refused_and_the_first_folder_stays() {
        let temp = Temp::new();
        fs::create_dir(temp.join("one")).unwrap();
        fs::create_dir(temp.join("two")).unwrap();
        let mut folders = Folders::with_ids(|_| 7);
        assert_eq!(folders.open(&temp.join("one")).unwrap(), 7);
        let error = folders.open(&temp.join("two")).unwrap_err();
        assert!(error.to_string().contains("already taken"));
        assert_eq!(folders.path(7), Some(temp.join("one").as_path()));
        assert_eq!(folders.open(&temp.join("one")).unwrap(), 7);
    }

    #[test]
    fn a_repository_is_marked_by_its_git_folder_file_or_link() {
        let temp = Temp::new();
        let dot_git = temp.join(".git");
        assert_eq!(Marks::of(&temp.0), None);

        fs::create_dir(&dot_git).unwrap();
        let folder = Marks::of(&temp.0).unwrap();
        // What is written inside does not count.
        fs::write(dot_git.join("index"), "new").unwrap();
        assert_eq!(Marks::of(&temp.0), Some(folder.clone()));
        fs::rename(&dot_git, temp.join("away")).unwrap();
        fs::create_dir(&dot_git).unwrap();
        assert_ne!(Marks::of(&temp.0), Some(folder));
        fs::remove_dir(&dot_git).unwrap();

        fs::write(&dot_git, "gitdir: one\n").unwrap();
        let file = Marks::of(&temp.0).unwrap();
        // The same file, saying something else.
        fs::write(&dot_git, "gitdir: two\n").unwrap();
        assert_ne!(Marks::of(&temp.0), Some(file));
        fs::write(&dot_git, "a".repeat(9000)).unwrap();
        assert_eq!(Marks::of(&temp.0), None);
        fs::remove_file(&dot_git).unwrap();

        symlink("one", &dot_git).unwrap();
        let link = Marks::of(&temp.0).unwrap();
        fs::remove_file(&dot_git).unwrap();
        symlink("two", &dot_git).unwrap();
        assert_ne!(Marks::of(&temp.0), Some(link));
    }

    // macOS file systems refuse names that are not UTF-8.
    #[cfg(target_os = "linux")]
    #[test]
    fn paths_need_not_be_utf_8() {
        let temp = Temp::new();
        let odd = temp.join(OsStr::from_bytes(b"odd-\xff"));
        fs::create_dir(&odd).unwrap();
        let mut folders = Folders::default();
        let id = folders.open(&odd).unwrap();
        assert_eq!(folders.path(id), Some(odd.as_path()));
        StateDir::prepare(odd.join("s")).unwrap().key().unwrap();
    }
}
