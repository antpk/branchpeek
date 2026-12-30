use std::fs;

use branchpeek::git::{Error, Repository};

use crate::fixture::{Fixture, Temp, git_output, init};

#[test]
fn opens_from_a_folder_inside() {
    let fixture = Fixture::new();
    fixture.write("a/b/file", "x");
    let repository = Repository::open(fixture.path().join("a/b")).unwrap();
    assert_eq!(repository.facts().unwrap().root, fixture.path());
}

#[test]
fn refuses_what_is_not_a_repository() {
    let temp = Temp::new();
    fs::write(temp.path().join("file"), "x").unwrap();
    for path in ["", "file", "missing"] {
        let path = if path.is_empty() {
            temp.path().to_owned()
        } else {
            temp.path().join(path)
        };
        let error = Repository::open(path).unwrap_err();
        assert!(matches!(error, Error::NotARepository), "{error}");
    }
}

#[test]
fn refuses_a_bare_repository_and_the_git_folder() {
    let temp = Temp::new();
    let status = git_output(temp.path(), &["init", "-q", "--bare"]).status;
    assert!(status.success());
    let error = Repository::open(temp.path()).unwrap_err();
    assert!(matches!(error, Error::BareRepository), "{error}");

    let fixture = Fixture::new();
    for folder in [".git", ".git/refs"] {
        let error = Repository::open(fixture.path().join(folder)).unwrap_err();
        assert!(matches!(error, Error::InsideGitDir), "{error}");
    }
}

#[test]
fn refuses_a_work_tree_elsewhere() {
    let fixture = Fixture::new();
    let other = Temp::new();
    fixture.git(&["config", "core.worktree", other.path().to_str().unwrap()]);
    let error = Repository::open(fixture.path()).unwrap_err();
    assert!(matches!(error, Error::ForeignWorkTree), "{error}");

    let second = Fixture::new();
    fixture.git(&["config", "core.worktree", second.path().to_str().unwrap()]);
    let error = Repository::open(fixture.path()).unwrap_err();
    assert!(matches!(error, Error::ForeignWorkTree), "{error}");
}

// Other systems refuse file names that are not UTF-8.
#[cfg(target_os = "linux")]
#[test]
fn keeps_odd_bytes_in_the_root() {
    use std::ffi::OsStr;
    use std::os::unix::ffi::OsStrExt;

    let temp = Temp::new();
    let root = temp.path().join(OsStr::from_bytes(b" odd \n\xff name \n"));
    fs::create_dir(&root).unwrap();
    init(&root);
    let repository = Repository::open(&root).unwrap();
    assert_eq!(repository.facts().unwrap().root, root);
}
