use std::collections::BTreeMap;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::SystemTime;

use branchpeek::git::{Comparison, Entry, Kind, MAX_FILE_BYTES, Repository, State};

use crate::fixture::{Fixture, Temp};

use State::{Deleted, Moved, New, Unchanged};

fn list_at(root: &Path, comparison: &Comparison) -> Vec<Entry> {
    let repository = Repository::open(root).unwrap();
    let base = repository.resolve(comparison).unwrap();
    repository.files(&base).unwrap()
}

/// Path, state and old path of each entry.
type Row = (Vec<u8>, State, Option<Vec<u8>>);

fn rows_of(entries: &[Entry]) -> Vec<Row> {
    entries
        .iter()
        .map(|e| {
            let old = e.old_path.as_ref().map(|p| p.as_bytes().to_vec());
            (e.path.as_bytes().to_vec(), e.state, old)
        })
        .collect()
}

fn rows(fixture: &Fixture) -> Vec<Row> {
    rows_of(&list_at(fixture.path(), &Comparison::Uncommitted))
}

fn row(path: &str, state: State) -> Row {
    (path.into(), state, None)
}

fn moved(old: &str, new: &str) -> Row {
    (new.into(), Moved, Some(old.into()))
}

/// Twenty lines that no other `tag` shares.
fn text(tag: &str) -> String {
    (0..20).map(|line| format!("{tag} line {line}\n")).collect()
}

fn edited(tag: &str) -> String {
    text(tag).replace("line 7\n", "line seven\n")
}

fn commit_all(fixture: &Fixture) {
    fixture.git(&["add", "-A"]);
    fixture.git(&["commit", "-q", "-m", "change"]);
}

fn rename(fixture: &Fixture, from: &str, to: &str) {
    let to = fixture.path().join(to);
    fs::create_dir_all(to.parent().unwrap()).unwrap();
    fs::rename(fixture.path().join(from), to).unwrap();
}

#[test]
fn staged_and_plain_moves() {
    let fixture = Fixture::new();
    fixture.write("staged", text("staged"));
    fixture.write("plain", text("plain"));
    fixture.write("edit", text("edit"));
    commit_all(&fixture);
    fixture.git(&["mv", "staged", "staged-new"]);
    rename(&fixture, "plain", "dir/plain-new");
    rename(&fixture, "edit", "edit-new");
    fixture.write("edit-new", edited("edit"));

    let entries = list_at(fixture.path(), &Comparison::Uncommitted);
    assert_eq!(
        rows_of(&entries),
        [
            moved("plain", "dir/plain-new"),
            moved("edit", "edit-new"),
            moved("staged", "staged-new"),
        ]
    );
    let untracked: Vec<bool> = entries.iter().map(|e| e.untracked).collect();
    assert_eq!(untracked, [true, true, false]);
}

#[test]
fn a_move_committed_on_a_branch() {
    let fixture = Fixture::new();
    fixture.commit("old", &text("a"));
    fixture.git(&["checkout", "-q", "-b", "topic"]);
    fixture.git(&["mv", "old", "new"]);
    fixture.write("new", edited("a"));
    commit_all(&fixture);
    let branch = Comparison::Branch {
        target: OsString::from("main"),
    };

    let entries = list_at(fixture.path(), &branch);
    assert_eq!(rows_of(&entries), [moved("old", "new")]);
    assert_eq!(rows(&fixture), [row("new", Unchanged)]);

    rename(&fixture, "new", "newer");
    let entries = list_at(fixture.path(), &branch);
    assert_eq!(rows_of(&entries), [moved("old", "newer")]);
    assert_eq!(rows(&fixture), [moved("new", "newer")]);
}

#[test]
fn unrelated_and_empty_files_are_not_paired() {
    let fixture = Fixture::new();
    fixture.write("empty", "");
    fixture.write("gone", text("gone"));
    commit_all(&fixture);
    rename(&fixture, "empty", "empty-new");
    fs::remove_file(fixture.path().join("gone")).unwrap();
    fixture.write("other", text("other"));

    assert_eq!(
        rows(&fixture),
        [
            row("empty", Deleted),
            row("empty-new", New),
            row("gone", Deleted),
            row("other", New),
        ]
    );
}

#[test]
fn identical_files_keep_their_names() {
    let fixture = Fixture::new();
    fixture.write("a/one", text("same"));
    fixture.write("a/two", text("same"));
    commit_all(&fixture);
    // Listed first, so it must not take another's name.
    rename(&fixture, "a/two", "b/two");
    rename(&fixture, "a/one", "c/one");

    assert_eq!(
        rows(&fixture),
        [moved("a/two", "b/two"), moved("a/one", "c/one")]
    );
}

#[test]
fn symlinks_pair_only_with_symlinks() {
    let fixture = Fixture::new();
    symlink("target", fixture.path().join("link")).unwrap();
    symlink("elsewhere", fixture.path().join("other")).unwrap();
    commit_all(&fixture);
    rename(&fixture, "link", "moved");
    fs::remove_file(fixture.path().join("other")).unwrap();
    // The link's object, as a regular file.
    fixture.write("plain", "elsewhere");

    let entries = list_at(fixture.path(), &Comparison::Uncommitted);
    assert_eq!(
        rows_of(&entries),
        [
            moved("link", "moved"),
            row("other", Deleted),
            row("plain", New)
        ]
    );
    assert_eq!(entries[0].kind, Kind::Symlink);
}

#[test]
fn odd_names() {
    let fixture = Fixture::new();
    let mut names: Vec<&[u8]> = vec![b"-dash", b" a b ", b"new\nline", b"qu\"ote'", b"tab\there"];
    // Other systems refuse file names that are not UTF-8.
    if cfg!(target_os = "linux") {
        names.push(b"\xff\xfe");
    }
    names.sort_unstable();
    let path = |name: &[u8]| fixture.path().join(OsStr::from_bytes(name));
    let tag = |name: &[u8]| format!("{name:?}");
    for name in &names {
        fs::write(path(name), text(&tag(name))).unwrap();
    }
    commit_all(&fixture);
    fs::create_dir(path(b"to")).unwrap();
    for (index, name) in names.iter().enumerate() {
        let new = [b"to/", *name].concat();
        fs::rename(path(name), path(&new)).unwrap();
        // Every other one needs the comparison by similarity.
        if index % 2 == 0 {
            fs::write(path(&new), edited(&tag(name))).unwrap();
        }
    }

    let expected: Vec<Row> = names
        .iter()
        .map(|name| ([b"to/", *name].concat(), Moved, Some(name.to_vec())))
        .collect();
    assert_eq!(rows(&fixture), expected);
}

#[test]
fn large_files_pair_only_when_unchanged() {
    let fixture = Fixture::new();
    let large = |tag: &str| -> String { (0..200_000).map(|n| format!("{tag} {n}\n")).collect() };
    assert!(large("same").len() as u64 > MAX_FILE_BYTES);
    fixture.write("same", large("same"));
    fixture.write("edit", large("edit"));
    commit_all(&fixture);
    rename(&fixture, "same", "same-new");
    rename(&fixture, "edit", "edit-new");
    fixture.write("edit-new", large("edit") + "more\n");

    assert_eq!(
        rows(&fixture),
        [
            row("edit", Deleted),
            row("edit-new", New),
            moved("same", "same-new"),
        ]
    );
}

/// Every file and folder under `dir`, with its time and content.
fn snapshot(dir: &Path, into: &mut BTreeMap<PathBuf, (SystemTime, Vec<u8>)>) {
    for item in fs::read_dir(dir).unwrap() {
        let path = item.unwrap().path();
        let metadata = fs::symlink_metadata(&path).unwrap();
        let content = if metadata.is_file() {
            fs::read(&path).unwrap()
        } else {
            Vec::new()
        };
        into.insert(path.clone(), (metadata.modified().unwrap(), content));
        if metadata.is_dir() {
            snapshot(&path, into);
        }
    }
}

const ROOT: &str = "BRANCHPEEK_TEST_MOVES_ROOT";
const PAIRED: &str = "BRANCHPEEK_TEST_MOVES_PAIRED";

/// Runs itself again in a child process with its own temporary folder;
/// setting variables in this process would need `unsafe`.
#[test]
fn only_a_temporary_folder_is_written_and_it_is_removed() {
    if let Some(root) = std::env::var_os(ROOT) {
        let entries = list_at(Path::new(&root), &Comparison::Uncommitted);
        let expected = if std::env::var_os(PAIRED).is_some() {
            vec![moved("old", "new")]
        } else {
            vec![row("new", New), row("old", Deleted)]
        };
        assert_eq!(rows_of(&entries), expected);
        return;
    }

    let fixture = Fixture::new();
    fixture.commit("old", &text("a"));
    rename(&fixture, "old", "new");
    fixture.write("new", edited("a"));
    let outside = Temp::new();
    let inside = fixture.path().join("tmp");
    fs::create_dir(&inside).unwrap();

    for (temporary, paired) in [(outside.path(), true), (inside.as_path(), false)] {
        let mut before = BTreeMap::new();
        snapshot(fixture.path(), &mut before);
        let mut command = Command::new(std::env::current_exe().unwrap());
        command
            .args([
                "--exact",
                "moves::only_a_temporary_folder_is_written_and_it_is_removed",
            ])
            .env(ROOT, fixture.path())
            .env("TMPDIR", temporary);
        if paired {
            command.env(PAIRED, "1");
        }
        let output = command.output().unwrap();
        let report = String::from_utf8_lossy(&output.stdout);
        assert!(output.status.success(), "{report}");
        assert!(report.contains("1 passed"), "{report}");

        let mut after = BTreeMap::new();
        snapshot(fixture.path(), &mut after);
        // Times too: nothing was made and removed again.
        assert_eq!(before, after);
        assert_eq!(fs::read_dir(temporary).unwrap().count(), 0);
    }
}
