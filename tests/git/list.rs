use std::ffi::{OsStr, OsString};
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::process::Command;
use std::time::{Duration, SystemTime};

use branchpeek::git::{Comparison, Entry, Kind, Repository, State};

use crate::fixture::{Fixture, git_output, init};

use State::{Deleted, Modified, Moved, New, Unchanged};

fn list(fixture: &Fixture, comparison: &Comparison) -> Vec<Entry> {
    let repository = Repository::open(fixture.path()).unwrap();
    let base = repository.resolve(comparison).unwrap();
    repository.files(&base).unwrap()
}

fn uncommitted(fixture: &Fixture) -> Vec<Entry> {
    list(fixture, &Comparison::Uncommitted)
}

fn against(target: &str) -> Comparison {
    Comparison::Branch {
        target: OsString::from(target),
    }
}

/// Paths and states, for comparing whole lists.
fn states(entries: &[Entry]) -> Vec<(&str, State)> {
    entries
        .iter()
        .map(|e| (std::str::from_utf8(e.path.as_bytes()).unwrap(), e.state))
        .collect()
}

fn find<'a>(entries: &'a [Entry], path: &str) -> &'a Entry {
    let mut found = entries
        .iter()
        .filter(|e| e.path.as_bytes() == path.as_bytes());
    let entry = found.next().unwrap_or_else(|| panic!("no {path}"));
    assert!(found.next().is_none(), "{path} twice");
    entry
}

/// Gives a file another time, so that git's recorded one no longer matches.
fn touch(fixture: &Fixture, path: &str) {
    let file = fs::File::options()
        .write(true)
        .open(fixture.path().join(path))
        .unwrap();
    file.set_modified(SystemTime::now() - Duration::from_secs(1000))
        .unwrap();
}

fn make_executable(fixture: &Fixture, path: &str) {
    let path = fixture.path().join(path);
    fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
}

fn commit_all(fixture: &Fixture) {
    fixture.git(&["add", "-A"]);
    fixture.git(&["commit", "-q", "-m", "change"]);
}

fn remove(fixture: &Fixture, path: &str) {
    fs::remove_file(fixture.path().join(path)).unwrap();
}

#[test]
fn every_state_against_head() {
    let fixture = Fixture::new();
    for name in [
        "content", "mode", "staged", "reverted", "gone", "rmd", "same", "touched",
    ] {
        fixture.write(name, format!("{name}\n"));
    }
    fixture.write(".gitignore", "*.log\n");
    commit_all(&fixture);

    fixture.write("content", "other\n");
    make_executable(&fixture, "mode");
    fixture.write("staged", "other\n");
    fixture.git(&["add", "staged"]);
    fixture.write("reverted", "other\n");
    fixture.git(&["add", "reverted"]);
    fixture.write("reverted", "reverted\n");
    remove(&fixture, "gone");
    fixture.git(&["rm", "-q", "rmd"]);
    touch(&fixture, "touched");
    fixture.write("added", "x\n");
    fixture.git(&["add", "added"]);
    fixture.write("dir/loose", "x\n");
    fixture.write("noise.log", "x\n");
    fixture.write("intent", "x\n");
    fixture.git(&["add", "-N", "intent"]);

    let entries = uncommitted(&fixture);
    assert_eq!(
        states(&entries),
        [
            (".gitignore", Unchanged),
            ("added", New),
            ("content", Modified),
            ("dir/loose", New),
            ("gone", Deleted),
            ("intent", New),
            ("mode", Modified),
            ("reverted", Unchanged),
            ("rmd", Deleted),
            ("same", Unchanged),
            ("staged", Modified),
            ("touched", Unchanged),
        ]
    );
    for entry in &entries {
        assert_eq!(entry.untracked, entry.path.as_bytes() == b"dir/loose");
        assert_eq!((entry.kind, entry.conflicted), (Kind::File, false));
        assert_eq!(entry.old_path, None);
    }

    fixture.git(&["config", "core.filemode", "false"]);
    assert_eq!(find(&uncommitted(&fixture), "mode").state, Unchanged);
}

#[test]
fn removed_from_the_index_but_still_there() {
    let fixture = Fixture::new();
    fixture.write("kept", "x\n");
    fixture.write("edited", "x\n");
    commit_all(&fixture);
    fixture.git(&["rm", "-q", "--cached", "kept", "edited"]);
    fixture.write("edited", "y\n");
    fixture.write("never", "x\n");
    fixture.git(&["add", "never"]);
    remove(&fixture, "never");

    let entries = uncommitted(&fixture);
    assert_eq!(
        states(&entries),
        [("edited", Modified), ("kept", Unchanged)]
    );
    assert!(entries.iter().all(|e| e.untracked));
}

#[test]
fn an_ignored_file_removed_from_the_index_is_not_looked_at() {
    let fixture = Fixture::new();
    fixture.commit(".env", "A=1\n");
    fixture.git(&["checkout", "-q", "-b", "topic"]);
    fixture.git(&["rm", "-q", "--cached", ".env"]);
    fixture.write(".gitignore", ".env\n");
    fixture.write(".env", "A=made-up secret\n");
    // The same content as the base, which must not pair the two.
    fixture.write("copy", "A=1\n");
    for committed in [false, true] {
        if committed {
            fixture.git(&["add", ".gitignore"]);
            fixture.git(&["commit", "-q", "-m", "change"]);
        }
        let comparison = if committed {
            against("main")
        } else {
            Comparison::Uncommitted
        };
        let entries = list(&fixture, &comparison);
        let moved = find(&entries, "copy");
        assert_eq!(moved.state, Moved);
        assert_eq!(moved.old_path.as_ref().unwrap().as_bytes(), b".env");
        assert!(entries.iter().all(|e| e.path.as_bytes() != b".env"));
        fs::rename(fixture.path().join("copy"), fixture.path().join("aside")).unwrap();
        fixture.write("aside", "other\n");
        let entries = list(&fixture, &comparison);
        let env = find(&entries, ".env");
        assert_eq!((env.state, env.untracked), (Deleted, false));

        let repository = Repository::open(fixture.path()).unwrap();
        let base = repository.resolve(&comparison).unwrap();
        let path = branchpeek::git::RepoPath::new(".env").unwrap();
        let versions = repository.read(&base, &path, None).unwrap();
        assert_eq!(versions.new, branchpeek::git::Version::Missing);
        remove(&fixture, "aside");
        fixture.write("copy", "A=1\n");
    }
}

#[test]
fn a_staged_mode_change_without_filemode() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    fixture.git(&["config", "core.filemode", "false"]);
    fixture.git(&["update-index", "--chmod=+x", "file"]);
    assert_eq!(states(&uncommitted(&fixture)), [("file", Modified)]);
}

#[test]
fn a_path_both_sides_renamed_is_listed() {
    let fixture = Fixture::new();
    fixture.commit("orig", "one\n");
    fixture.git(&["checkout", "-q", "-b", "other"]);
    fixture.git(&["mv", "orig", "theirs"]);
    commit_all(&fixture);
    fixture.git(&["checkout", "-q", "main"]);
    fixture.git(&["mv", "orig", "ours"]);
    commit_all(&fixture);
    let merge = git_output(fixture.path(), &["merge", "other"]);
    assert!(!merge.status.success());
    let entries = uncommitted(&fixture);
    let orig = find(&entries, "orig");
    assert_eq!((orig.state, orig.conflicted), (Deleted, true));
}

#[test]
fn a_branch_includes_committed_and_uncommitted_work() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    fixture.git(&["checkout", "-q", "-b", "topic"]);
    fixture.commit("committed", "x\n");
    fixture.git(&["checkout", "-q", "main"]);
    fixture.commit("only-main", "x\n");
    fixture.git(&["checkout", "-q", "topic"]);
    fixture.write("file", "two\n");
    fixture.write("loose", "x\n");

    assert_eq!(
        states(&list(&fixture, &against("main"))),
        [("committed", New), ("file", Modified), ("loose", New)]
    );
    assert_eq!(
        states(&uncommitted(&fixture)),
        [("committed", Unchanged), ("file", Modified), ("loose", New)]
    );
}

#[test]
fn conflicts_are_listed_once() {
    for command in ["merge", "rebase"] {
        let fixture = Fixture::new();
        fixture.commit("file", "one\n");
        fixture.commit("dropped", "one\n");
        fixture.git(&["checkout", "-q", "-b", "topic"]);
        fixture.write("file", "topic\n");
        fixture.write("dropped", "topic\n");
        commit_all(&fixture);
        fixture.git(&["checkout", "-q", "main"]);
        fixture.write("file", "main\n");
        fixture.git(&["rm", "-q", "dropped"]);
        commit_all(&fixture);
        assert!(
            !git_output(fixture.path(), &[command, "topic"])
                .status
                .success()
        );

        let entries = uncommitted(&fixture);
        assert_eq!(entries.len(), 2, "{command}: {entries:?}");
        assert!(entries.iter().all(|e| e.conflicted), "{command}");
        assert_eq!(find(&entries, "file").state, Modified, "{command}");
    }
}

#[test]
fn everything_is_new_before_the_first_commit() {
    let fixture = Fixture::new();
    fixture.write("added", "x\n");
    fixture.git(&["add", "added"]);
    fixture.write("loose", "x\n");
    fixture.write("gone", "x\n");
    fixture.git(&["add", "gone"]);
    remove(&fixture, "gone");

    let entries = uncommitted(&fixture);
    assert_eq!(states(&entries), [("added", New), ("loose", New)]);
    assert!(!entries[0].untracked && entries[1].untracked);
}

#[test]
fn symlinks_are_not_followed() {
    let fixture = Fixture::new();
    fixture.write("target", "x\n");
    fixture.write("plain", "x\n");
    fixture.write("dir/inner", "x\n");
    for name in ["same", "moved-on", "touched"] {
        symlink("target", fixture.path().join(name)).unwrap();
    }
    commit_all(&fixture);

    remove(&fixture, "moved-on");
    symlink("elsewhere", fixture.path().join("moved-on")).unwrap();
    remove(&fixture, "touched");
    symlink("target", fixture.path().join("touched")).unwrap();
    remove(&fixture, "plain");
    symlink("target", fixture.path().join("plain")).unwrap();
    // The folder's content is reachable only through a link now.
    fs::rename(fixture.path().join("dir"), fixture.path().join("real")).unwrap();
    symlink("real", fixture.path().join("dir")).unwrap();

    let entries = uncommitted(&fixture);
    assert_eq!(
        states(&entries),
        [
            ("dir", New),
            ("moved-on", Modified),
            ("plain", Modified),
            ("real/inner", Moved),
            ("same", Unchanged),
            ("target", Unchanged),
            ("touched", Unchanged),
        ]
    );
    for name in ["dir", "moved-on", "plain", "same", "touched"] {
        assert_eq!(find(&entries, name).kind, Kind::Symlink, "{name}");
    }
}

#[test]
fn a_pipe_counts_as_absent() {
    let fixture = Fixture::new();
    fixture.commit("file", "x\n");
    remove(&fixture, "file");
    let made = Command::new("mkfifo")
        .arg(fixture.path().join("file"))
        .status()
        .unwrap();
    assert!(made.success());
    assert_eq!(states(&uncommitted(&fixture)), [("file", Deleted)]);
}

/// Makes a repository with one commit at `path` inside the fixture.
fn inner(fixture: &Fixture, path: &str) {
    let dir = fixture.path().join(path);
    fs::create_dir(&dir).unwrap();
    init(&dir);
    inner_commit(fixture, path, "one");
}

fn inner_commit(fixture: &Fixture, path: &str, content: &str) {
    fixture.write(&format!("{path}/file"), content);
    fixture.git(&["-C", path, "add", "file"]);
    fixture.git(&["-C", path, "commit", "-q", "-m", "change"]);
}

#[test]
fn submodules_compare_commits() {
    let fixture = Fixture::new();
    inner(&fixture, "sub");
    fixture.git(&["add", "sub"]);
    fixture.git(&["commit", "-q", "-m", "change"]);

    let check = |state| {
        let entries = uncommitted(&fixture);
        let entry = find(&entries, "sub");
        assert_eq!((entry.state, entry.kind), (state, Kind::Submodule));
        assert!(!entry.untracked);
    };
    check(Unchanged);
    fixture.write("sub/file", "dirty");
    check(Unchanged);
    inner_commit(&fixture, "sub", "two");
    check(Modified);

    // A broken `.git` must not make git answer with the parent's commit.
    fs::remove_dir_all(fixture.path().join("sub/.git")).unwrap();
    fs::create_dir(fixture.path().join("sub/.git")).unwrap();
    check(Unchanged);
    // Marked, so that it is looked at although git names no change.
    fixture.git(&["update-index", "--assume-unchanged", "sub"]);
    check(Unchanged);
    fixture.git(&["update-index", "--no-assume-unchanged", "sub"]);

    // Not initialised: an empty folder.
    fs::remove_dir_all(fixture.path().join("sub")).unwrap();
    fs::create_dir(fixture.path().join("sub")).unwrap();
    check(Unchanged);

    fs::remove_dir(fixture.path().join("sub")).unwrap();
    check(Deleted);
}

#[test]
fn a_nested_repository_is_one_entry() {
    let fixture = Fixture::new();
    fixture.commit("file", "x\n");
    inner(&fixture, "nested");
    let entries = uncommitted(&fixture);
    assert_eq!(states(&entries), [("file", Unchanged), ("nested", New)]);
    assert_eq!(entries[1].kind, Kind::Submodule);
    assert!(entries[1].untracked);
}

#[test]
fn files_left_out_or_marked() {
    let fixture = Fixture::new();
    fixture.write("in/file", "x\n");
    fixture.write("out/file", "x\n");
    fixture.write("assumed", "x\n");
    commit_all(&fixture);
    fixture.git(&["sparse-checkout", "set", "in"]);
    assert!(!fixture.path().join("out/file").exists());
    fixture.git(&["update-index", "--assume-unchanged", "assumed"]);

    assert!(uncommitted(&fixture).iter().all(|e| e.state == Unchanged));
    fixture.write("assumed", "y\n");
    assert_eq!(
        states(&uncommitted(&fixture)),
        [
            ("assumed", Modified),
            ("in/file", Unchanged),
            ("out/file", Unchanged)
        ]
    );
}

#[test]
fn files_left_out_that_differ_from_the_base() {
    let fixture = Fixture::new();
    fixture.write("in/file", "x\n");
    fixture.write("out/changed", "x\n");
    commit_all(&fixture);
    fixture.git(&["checkout", "-q", "-b", "topic"]);
    fixture.write("out/changed", "y\n");
    fixture.write("out/added", "z\n");
    commit_all(&fixture);
    fixture.git(&["sparse-checkout", "set", "in"]);
    assert!(!fixture.path().join("out/added").exists());

    let repository = Repository::open(fixture.path()).unwrap();
    let target = "main".into();
    let base = repository.resolve(&Comparison::Branch { target }).unwrap();
    assert_eq!(
        states(&repository.files(&base).unwrap()),
        [
            ("in/file", Unchanged),
            ("out/added", New),
            ("out/changed", Modified)
        ]
    );
}

#[test]
fn odd_path_bytes() {
    let fixture = Fixture::new();
    let mut names: Vec<&[u8]> = vec![b"-dash", b" a b ", b"new\nline", b"qu\"ote'", b"tab\there"];
    // Other systems refuse file names that are not UTF-8.
    if cfg!(target_os = "linux") {
        names.push(b"\xff\xfe");
    }
    names.sort_unstable();
    let write = |content: &str| {
        for name in &names {
            fs::write(fixture.path().join(OsStr::from_bytes(name)), content).unwrap();
        }
    };
    write("x\n");
    commit_all(&fixture);
    for (content, state) in [("x\n", Unchanged), ("y\n", Modified)] {
        // Written again, so every file is a candidate.
        write(content);
        let entries = uncommitted(&fixture);
        let paths: Vec<_> = entries.iter().map(|e| e.path.as_bytes()).collect();
        assert_eq!(paths, names);
        assert!(entries.iter().all(|e| e.state == state), "{entries:?}");
    }
}

/// More files than fit in one argument list.
#[test]
fn many_candidates_are_hashed_in_batches() {
    let fixture = Fixture::new();
    let folder = "d".repeat(200);
    let name = |index| format!("{folder}/{index:04}");
    for index in 0..800 {
        fixture.write(&name(index), "x\n");
    }
    commit_all(&fixture);
    for index in 0..800 {
        touch(&fixture, &name(index));
    }
    fixture.write(&name(799), "y\n");
    let unreadable = fixture.path().join(name(3));
    fs::set_permissions(unreadable, fs::Permissions::from_mode(0o000)).unwrap();

    let entries = uncommitted(&fixture);
    let changed: Vec<_> = entries.iter().filter(|e| e.state != Unchanged).collect();
    let last = changed.last().unwrap();
    assert_eq!(last.path.as_bytes(), name(799).as_bytes());
    assert_eq!(entries.len(), 800);
    // The system's administrator can read the unreadable file.
    assert!(changed.len() <= 2, "{changed:?}");
}

#[test]
fn line_ending_rules_do_not_mark_unchanged_files() {
    let fixture = Fixture::new();
    fixture.write("mixed", "a\r\nb\r\n");
    fixture.write("normal", "a\nb\n");
    commit_all(&fixture);
    fixture.git(&["config", "core.autocrlf", "true"]);
    fixture.write("normal", "a\r\nb\r\n");
    touch(&fixture, "mixed");
    assert!(uncommitted(&fixture).iter().all(|e| e.state == Unchanged));

    fixture.write(".gitattributes", "* text eol=crlf\n");
    touch(&fixture, "mixed");
    touch(&fixture, "normal");
    let entries = uncommitted(&fixture);
    assert_eq!(find(&entries, "mixed").state, Unchanged);
    assert_eq!(find(&entries, "normal").state, Unchanged);
}

#[test]
fn a_filter_configured_after_open_does_not_run() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    let repository = Repository::open(fixture.path()).unwrap();
    let base = repository.resolve(&Comparison::Uncommitted).unwrap();

    let marker = fixture.path().join(".git/marker");
    let command = format!("touch '{}'; cat", marker.display());
    fixture.git(&["config", "filter.late.clean", &command]);
    fixture.write(".git/info/attributes", "* filter=late\n");
    // Same size, so only the content tells.
    fixture.write("file", "two\n");

    let entries = repository.files(&base).unwrap();
    assert_eq!(states(&entries), [("file", Modified)]);
    assert!(!marker.exists());
}
