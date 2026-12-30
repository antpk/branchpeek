use std::ffi::OsStr;
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::symlink;
use std::path::Path;
use std::process::Command;

use branchpeek::git::{Comparison, Error, MAX_FILE_BYTES, RepoPath, Repository, Version, Versions};

use crate::fixture::{Fixture, Temp};

use Version::{Binary, Missing, NotUtf8, Submodule, Symlink, TooLarge};

fn read_at(root: &Path, path: &[u8], old: Option<&[u8]>) -> Result<Versions, Error> {
    let repository = Repository::open(root).unwrap();
    let base = repository.resolve(&Comparison::Uncommitted).unwrap();
    let path = RepoPath::new(path).unwrap();
    let old = old.map(|old| RepoPath::new(old).unwrap());
    repository.read(&base, &path, old.as_ref())
}

fn read(fixture: &Fixture, path: &str) -> (Version, Version) {
    let versions = read_at(fixture.path(), path.as_bytes(), None).unwrap();
    (versions.old, versions.new)
}

fn refused(fixture: &Fixture, path: &str) {
    let result = read_at(fixture.path(), path.as_bytes(), None);
    assert!(matches!(result, Err(Error::NotFound)), "{path}: {result:?}");
}

fn text(content: &str) -> Version {
    Version::Text(content.to_owned())
}

fn link(target: &[u8]) -> Version {
    Symlink {
        target: target.to_vec(),
    }
}

fn commit_all(fixture: &Fixture) {
    fixture.git(&["add", "-A"]);
    fixture.git(&["commit", "-q", "-m", "change"]);
}

fn remove(fixture: &Fixture, path: &str) {
    fs::remove_file(fixture.path().join(path)).unwrap();
}

#[test]
fn text_new_deleted_and_missing() {
    let fixture = Fixture::new();
    fixture.write("new", "unborn\n");
    assert_eq!(read(&fixture, "new"), (Missing, text("unborn\n")));
    fixture.commit("file", "one\n");
    fixture.write("file", "two\n");
    assert_eq!(read(&fixture, "file"), (text("one\n"), text("two\n")));
    assert_eq!(read(&fixture, "new"), (Missing, text("unborn\n")));
    remove(&fixture, "file");
    assert_eq!(read(&fixture, "file"), (text("one\n"), Missing));
    refused(&fixture, "nothing");
}

#[test]
fn binary_and_not_utf8() {
    let fixture = Fixture::new();
    fixture.write("binary", b"a\0b");
    fixture.write("latin", b"caf\xe9\n");
    commit_all(&fixture);
    let mut late_nul = vec![b'x'; 8000];
    late_nul.push(0);
    fixture.write("late", &late_nul);
    let binary = Binary { size: 3 };
    assert_eq!(read(&fixture, "binary"), (binary.clone(), binary));
    let latin = NotUtf8(b"caf\xe9\n".to_vec());
    assert_eq!(read(&fixture, "latin"), (latin.clone(), latin));
    let late = text(std::str::from_utf8(&late_nul).unwrap());
    assert_eq!(read(&fixture, "late"), (Missing, late));
}

#[test]
fn limit_on_each_side() {
    let fixture = Fixture::new();
    let limit = MAX_FILE_BYTES as usize;
    let fits = "x".repeat(limit);
    let over = "x".repeat(limit + 1);
    let large = TooLarge {
        size: MAX_FILE_BYTES + 1,
        limit: MAX_FILE_BYTES,
    };
    fixture.write("fits", &fits);
    fixture.write("over", &over);
    commit_all(&fixture);
    assert_eq!(read(&fixture, "fits"), (text(&fits), text(&fits)));
    assert_eq!(read(&fixture, "over"), (large.clone(), large.clone()));
    // Within the limit as stored, over it with the working line endings.
    let lines = "x\n".repeat(limit / 2);
    fixture.write("lines", &lines);
    commit_all(&fixture);
    fixture.git(&["config", "core.autocrlf", "true"]);
    fixture.write("lines", "y\n");
    let size = (limit / 2 * 3) as u64;
    let converted = TooLarge {
        size,
        limit: MAX_FILE_BYTES,
    };
    assert_eq!(read(&fixture, "lines"), (converted, text("y\n")));
}

#[test]
fn renamed_and_odd_names() {
    let fixture = Fixture::new();
    let names: [&[u8]; 6] = [
        b"a b",
        b"-dash",
        b":(top)x",
        b"star*",
        b"new\nline",
        b"\xff\xfe",
    ];
    for name in names {
        fs::write(fixture.path().join(OsStr::from_bytes(name)), "old\n").unwrap();
    }
    fixture.write("starred", "other\n");
    commit_all(&fixture);
    for name in names {
        let versions = read_at(fixture.path(), name, None).unwrap();
        assert_eq!((versions.old, versions.new), (text("old\n"), text("old\n")));
    }
    fs::create_dir(fixture.path().join("dir")).unwrap();
    fs::rename(
        fixture.path().join("starred"),
        fixture.path().join("dir/moved"),
    )
    .unwrap();
    let versions = read_at(fixture.path(), b"dir/moved", Some(b"starred")).unwrap();
    assert_eq!(versions.old, text("other\n"));
    assert_eq!(versions.new, text("other\n"));
}

#[test]
fn line_endings_of_the_working_folder() {
    let fixture = Fixture::new();
    fixture.commit("auto", "one\ntwo\n");
    fixture.commit("attribute", "one\n");
    // Rules added after the checkout leave unchanged files as they are.
    fixture.git(&["config", "core.autocrlf", "true"]);
    assert_eq!(
        read(&fixture, "auto"),
        (text("one\ntwo\n"), text("one\ntwo\n"))
    );
    fixture.write("auto", "one\r\nTWO\r\n");
    assert_eq!(
        read(&fixture, "auto"),
        (text("one\r\ntwo\r\n"), text("one\r\nTWO\r\n"))
    );
    fixture.git(&["config", "core.autocrlf", "false"]);
    fixture.write(".gitattributes", "attribute text eol=crlf\n");
    fixture.write("attribute", "ONE\r\n");
    assert_eq!(
        read(&fixture, "attribute"),
        (text("one\r\n"), text("ONE\r\n"))
    );
}

#[test]
fn filters_do_not_run() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    let marker = fixture.path().join("marker");
    let command = format!("touch '{}'; cat", marker.display());
    for name in ["filter.f.smudge", "filter.f.clean", "diff.f.textconv"] {
        fixture.git(&["config", name, &command]);
    }
    fixture.write(".gitattributes", "file filter=f diff=f\n");
    fixture.write("file", "two\n");
    assert_eq!(read(&fixture, "file"), (text("one\n"), text("two\n")));
    assert!(!marker.exists());
}

#[test]
fn ignored_files_are_never_read() {
    let fixture = Fixture::new();
    fixture.commit(".gitignore", "secret\nhidden/\n");
    fixture.commit("file", "one\n");
    fixture.write("secret", "hush\n");
    fixture.write("hidden/inside", "hush\n");
    refused(&fixture, "secret");
    refused(&fixture, "hidden/inside");
    refused(&fixture, "hidden");
    // Not as the old path either, which only ever reads the base.
    let versions = read_at(fixture.path(), b"file", Some(b"secret")).unwrap();
    assert_eq!(versions.old, Missing);
    let result = read_at(fixture.path(), b"nothing", Some(b"secret"));
    assert!(matches!(result, Err(Error::NotFound)));
    // An untracked file is not read through the old path.
    fixture.write("loose", "loose\n");
    let versions = read_at(fixture.path(), b"file", Some(b"loose")).unwrap();
    assert_eq!(versions.old, Missing);
}

#[test]
fn removed_from_the_index_but_in_the_base() {
    let fixture = Fixture::new();
    fixture.commit("kept", "one\n");
    fixture.commit("again", "one\n");
    fixture.git(&["rm", "-q", "--cached", "kept"]);
    fixture.git(&["rm", "-q", "again"]);
    fixture.write("again", "two\n");
    fixture.write(".gitignore", "kept\nagain\n");
    fixture.write("kept", "two\n");
    // Ignored now, so what is on disk is nobody's to see.
    assert_eq!(read(&fixture, "kept"), (text("one\n"), Missing));
    assert_eq!(read(&fixture, "again"), (text("one\n"), Missing));
    fixture.write(".gitignore", "");
    assert_eq!(read(&fixture, "kept"), (text("one\n"), text("two\n")));
    assert_eq!(read(&fixture, "again"), (text("one\n"), text("two\n")));
}

#[test]
fn symlinks_are_not_followed() {
    let outside = Temp::new();
    let secret = outside.path().join("file");
    fs::write(&secret, "outside\n").unwrap();
    let fixture = Fixture::new();
    fixture.commit("dir/file", "inside\n");
    fixture.commit("replaced", "inside\n");
    fs::remove_dir_all(fixture.path().join("dir")).unwrap();
    symlink(outside.path(), fixture.path().join("dir")).unwrap();
    remove(&fixture, "replaced");
    symlink(&secret, fixture.path().join("replaced")).unwrap();

    assert_eq!(read(&fixture, "dir/file"), (text("inside\n"), Missing));
    let target = link(secret.as_os_str().as_bytes());
    assert_eq!(read(&fixture, "replaced"), (text("inside\n"), target));
    let folder = link(outside.path().as_os_str().as_bytes());
    assert_eq!(read(&fixture, "dir"), (Missing, folder));
    commit_all(&fixture);
    let target = link(secret.as_os_str().as_bytes());
    assert_eq!(read(&fixture, "replaced"), (target.clone(), target));
    refused(&fixture, "dir/file");
}

#[test]
fn folders_and_pipes() {
    let fixture = Fixture::new();
    fixture.commit("dir/file", "one\n");
    fixture.commit("pipe", "one\n");
    refused(&fixture, "dir");
    remove(&fixture, "pipe");
    let made = Command::new("mkfifo")
        .arg(fixture.path().join("pipe"))
        .status()
        .unwrap();
    assert!(made.success());
    assert_eq!(read(&fixture, "pipe"), (text("one\n"), Missing));
}

#[test]
fn git_folder_by_another_name() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    fixture.git(&["init", "-q", "--separate-git-dir", "store"]);
    refused(&fixture, "store/config");
    refused(&fixture, "store/HEAD");
    assert_eq!(read(&fixture, "file"), (text("one\n"), text("one\n")));
}

#[test]
fn conflict() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    fixture.git(&["checkout", "-q", "-b", "other"]);
    fixture.commit("file", "theirs\n");
    fixture.git(&["checkout", "-q", "main"]);
    fixture.commit("file", "ours\n");
    let merge = crate::fixture::git_output(fixture.path(), &["merge", "other"]);
    assert!(!merge.status.success());
    let (old, new) = read(&fixture, "file");
    assert_eq!(old, text("ours\n"));
    let Version::Text(new) = new else {
        panic!("{new:?}");
    };
    assert!(new.contains("<<<<<<<") && new.contains("theirs\n"), "{new}");
}

#[test]
fn a_path_both_sides_renamed_can_be_read() {
    let fixture = Fixture::new();
    fixture.commit("orig", "one\n");
    fixture.git(&["checkout", "-q", "-b", "other"]);
    fixture.git(&["mv", "orig", "theirs"]);
    commit_all(&fixture);
    fixture.git(&["checkout", "-q", "main"]);
    fixture.git(&["mv", "orig", "ours"]);
    commit_all(&fixture);
    let merge = crate::fixture::git_output(fixture.path(), &["merge", "other"]);
    assert!(!merge.status.success());
    assert_eq!(read(&fixture, "orig"), (Missing, Missing));
}

#[test]
fn sparse_files_come_from_the_index() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    fixture.write("file", "two\n");
    fixture.git(&["add", "file"]);
    fixture.git(&["update-index", "--skip-worktree", "file"]);
    fixture.git(&["config", "core.autocrlf", "true"]);
    remove(&fixture, "file");
    assert_eq!(read(&fixture, "file"), (text("one\n"), text("two\n")));
}

#[test]
fn submodules_and_repositories_inside() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    let inner = fixture.path().join("sub");
    fs::create_dir(&inner).unwrap();
    crate::fixture::init(&inner);
    let commit = |dir: &Path| Submodule {
        commit: Some(
            String::from_utf8(crate::fixture::git_output(dir, &["rev-parse", "HEAD"]).stdout)
                .unwrap()
                .trim_end()
                .to_owned(),
        ),
    };
    let new_commit = |content: &str| {
        fs::write(inner.join("inside"), content).unwrap();
        for args in [&["add", "inside"][..], &["commit", "-q", "-m", "change"]] {
            assert!(crate::fixture::git_output(&inner, args).status.success());
        }
    };
    assert_eq!(read(&fixture, "sub"), (Missing, Submodule { commit: None }));
    refused(&fixture, "sub/inside");
    new_commit("one\n");
    let first = commit(&inner);
    assert_eq!(read(&fixture, "sub"), (Missing, first.clone()));
    commit_all(&fixture);
    new_commit("two\n");
    assert_eq!(read(&fixture, "sub"), (first, commit(&inner)));
    refused(&fixture, "sub/inside");
}

#[test]
fn linked_worktree() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    let temp = Temp::new();
    let linked = temp.path().join("linked");
    fixture.git(&[
        OsStr::new("worktree"),
        OsStr::new("add"),
        OsStr::new("-q"),
        linked.as_os_str(),
    ]);
    fs::write(linked.join("file"), "two\n").unwrap();
    let versions = read_at(&linked, b"file", None).unwrap();
    assert_eq!(versions.old, text("one\n"));
    assert_eq!(versions.new, text("two\n"));
}

#[test]
fn paths_out_of_the_repository_cannot_be_named() {
    for path in [
        "../file",
        "/file",
        "a/../../file",
        ".git/config",
        "a/.GIT/x",
    ] {
        assert!(matches!(RepoPath::new(path), Err(Error::BadPath)), "{path}");
    }
}

#[test]
fn a_branch_comparison_reads_the_merge_base() {
    let fixture = Fixture::new();
    fixture.commit("kept", "base\n");
    fixture.commit("moved", "moved\n");
    fixture.git(&["checkout", "-q", "-b", "topic"]);
    fixture.git(&["mv", "moved", "renamed"]);
    fixture.commit("kept", "committed on the branch\n");
    fixture.write("kept", "in the working folder\n");

    let repository = Repository::open(fixture.path()).unwrap();
    let target = "main".into();
    let base = repository.resolve(&Comparison::Branch { target }).unwrap();
    let path = |path: &str| RepoPath::new(path).unwrap();
    let kept = repository.read(&base, &path("kept"), None).unwrap();
    assert_eq!(kept.old, text("base\n"));
    assert_eq!(kept.new, text("in the working folder\n"));
    let renamed = repository
        .read(&base, &path("renamed"), Some(&path("moved")))
        .unwrap();
    assert_eq!(renamed.old, text("moved\n"));
    assert_eq!(renamed.new, text("moved\n"));
}
