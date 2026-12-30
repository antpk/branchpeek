use std::path::Path;

use branchpeek::git::{Error, RepoPath};

#[test]
fn accepts_paths_inside_the_repository() {
    for bytes in [
        &b"a"[..],
        b"dir/file.txt",
        b".gitignore",
        b"a/.github/b",
        b"...",
        b" a \n/b",
        b"\xff\xfe",
    ] {
        let path = RepoPath::new(bytes).unwrap();
        assert_eq!(path.as_bytes(), bytes);
    }
    assert_eq!(RepoPath::new("a/b").unwrap().as_path(), Path::new("a/b"));
}

#[test]
fn rejects_paths_that_could_leave_it() {
    for bytes in [
        &b""[..],
        b"/",
        b"/a",
        b"a/",
        b"a//b",
        b".",
        b"./a",
        b"a/.",
        b"..",
        b"../a",
        b"a/../b",
        b"a\0b",
        b".git",
        b".GIT/config",
        b"a/.Git/b",
    ] {
        assert!(
            matches!(RepoPath::new(bytes), Err(Error::BadPath)),
            "{bytes:?}"
        );
    }
}
