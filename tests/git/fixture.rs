//! Made-up repositories in temporary folders.
//! Also used by the unit tests in `src/git/`, so not every helper is used.
#![allow(dead_code)]

use std::ffi::OsStr;
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

/// A temporary folder, removed on drop.
pub struct Temp(PathBuf);

impl Temp {
    pub fn new() -> Temp {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let name = format!(
            "branchpeek-test-{}-{}-{nanos}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        );
        let path = std::env::temp_dir().join(name);
        fs::create_dir(&path).unwrap();
        Temp(path.canonicalize().unwrap())
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Runs git in `dir`, apart from the settings of whoever runs the tests.
pub fn git_output<A: AsRef<OsStr>>(dir: &Path, args: &[A]) -> Output {
    let mut command = Command::new("git");
    command.current_dir(dir);
    for (name, _) in std::env::vars_os() {
        if name.as_bytes().starts_with(b"GIT_") && name != "GIT_EXEC_PATH" {
            command.env_remove(name);
        }
    }
    command
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args(args)
        .output()
        .unwrap()
}

/// Makes `dir` a repository on branch `main` with a made-up identity.
pub fn init(dir: &Path) {
    let name = ["Test", "Person"].join(" ");
    let email = ["tester", "example.com"].join("@");
    for args in [
        &["init", "-q", "-b", "main"][..],
        &["config", "user.name", &name],
        &["config", "user.email", &email],
        &["config", "core.autocrlf", "false"],
    ] {
        assert!(git_output(dir, args).status.success(), "git {args:?}");
    }
}

/// A new repository in its own temporary folder.
pub struct Fixture(Temp);

impl Fixture {
    pub fn new() -> Fixture {
        let temp = Temp::new();
        init(temp.path());
        Fixture(temp)
    }

    pub fn path(&self) -> &Path {
        self.0.path()
    }

    /// Runs git, which must succeed, and returns its output without the final
    /// newline.
    pub fn git<A: AsRef<OsStr>>(&self, args: &[A]) -> String {
        let output = git_output(self.path(), args);
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout)
            .trim_end_matches('\n')
            .to_owned()
    }

    pub fn write(&self, path: &str, content: impl AsRef<[u8]>) {
        let path = self.path().join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    /// Writes one file, commits it and returns the commit id.
    pub fn commit(&self, path: &str, content: &str) -> String {
        self.write(path, content);
        self.git(&["add", "--", path]);
        self.git(&["commit", "-q", "-m", "change"]);
        self.git(&["rev-parse", "HEAD"])
    }
}
