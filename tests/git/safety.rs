//! What must never happen: a change to the repository, a program started by
//! its settings, a read of something that is not part of it.

use std::collections::BTreeMap;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{MetadataExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime};

use branchpeek::git::{Comparison, Entry, Error, RepoPath, Repository, State, Version, Versions};

use crate::fixture::{Fixture, Temp, git_output};

#[derive(Debug, PartialEq, Eq)]
struct Stat {
    mode: u32,
    size: u64,
    mtime: (i64, i64),
    ctime: (i64, i64),
    content: u64,
    target: Option<PathBuf>,
}

type Snapshot = BTreeMap<PathBuf, Stat>;

/// Everything at and under `path`. Access times are left out: reading is
/// allowed to move them.
fn snapshot(path: &Path, into: &mut Snapshot) {
    let metadata = fs::symlink_metadata(path).unwrap();
    let mut hasher = DefaultHasher::new();
    if metadata.is_file() {
        fs::read(path).unwrap().hash(&mut hasher);
    }
    let stat = Stat {
        mode: metadata.mode(),
        size: metadata.len(),
        mtime: (metadata.mtime(), metadata.mtime_nsec()),
        ctime: (metadata.ctime(), metadata.ctime_nsec()),
        content: hasher.finish(),
        target: fs::read_link(path).ok(),
    };
    into.insert(path.to_owned(), stat);
    if metadata.is_dir() {
        for child in fs::read_dir(path).unwrap() {
            snapshot(&child.unwrap().path(), into);
        }
    }
}

fn snapshot_of(roots: &[&Path]) -> Snapshot {
    let mut all = Snapshot::new();
    for root in roots {
        snapshot(root, &mut all);
    }
    all
}

#[track_caller]
fn assert_same(before: &Snapshot, after: &Snapshot) {
    let mut differences = Vec::new();
    for (path, old) in before {
        match after.get(path) {
            None => differences.push(format!("removed: {}", path.display())),
            Some(new) if new != old => differences.push(format!(
                "changed: {}\n  before {old:?}\n  after  {new:?}",
                path.display()
            )),
            Some(_) => {}
        }
    }
    for path in after.keys().filter(|path| !before.contains_key(*path)) {
        differences.push(format!("added: {}", path.display()));
    }
    assert!(differences.is_empty(), "{}", differences.join("\n"));
}

/// Every public call, for both comparisons. Reads may fail; what failed is
/// returned.
fn use_everything(root: &Path, target: &str) -> (Vec<Entry>, Vec<Error>) {
    let repository = Repository::open(root).unwrap();
    repository.facts().unwrap();
    let branch = Comparison::Branch {
        target: target.into(),
    };
    let (mut entries, mut errors) = (Vec::new(), Vec::new());
    for comparison in [Comparison::Uncommitted, branch] {
        let base = repository.resolve(&comparison).unwrap();
        match repository.files(&base) {
            Ok(files) => {
                for entry in &files {
                    let read = repository.read(&base, &entry.path, entry.old_path.as_ref());
                    errors.extend(read.err());
                }
                entries.extend(files);
            }
            Err(error) => errors.push(error),
        }
    }
    (entries, errors)
}

fn run(dir: &Path, args: &[&str]) {
    let output = git_output(dir, args);
    let errors = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "git {args:?}: {errors}");
}

fn commit_all(dir: &Path) {
    run(dir, &["add", "-A"]);
    run(dir, &["commit", "-q", "-m", "change"]);
}

fn set_time(path: &Path, time: SystemTime) {
    let file = File::options().write(true).open(path).unwrap();
    file.set_modified(time).unwrap();
}

/// A time that no recorded one equals.
fn long_ago() -> SystemTime {
    SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000)
}

/// A repository to add as a submodule.
fn submodule_source() -> Fixture {
    let source = Fixture::new();
    source.write(".gitattributes", "inside filter=s\n");
    source.write("inside", "one\n");
    commit_all(source.path());
    source
}

fn add_submodule(fixture: &Fixture, source: &Fixture) {
    fixture.git(&[
        OsStr::new("-c"),
        OsStr::new("protocol.file.allow=always"),
        OsStr::new("submodule"),
        OsStr::new("add"),
        OsStr::new("-q"),
        source.path().as_os_str(),
        OsStr::new("sub"),
    ]);
}

fn lines(word: &str) -> String {
    (0..40).map(|n| format!("{word} line {n}\n")).collect()
}

#[test]
fn nothing_changes() {
    let fixture = Fixture::new();
    let root = fixture.path();
    let source = submodule_source();
    for name in ["conflict", "staged", "unstaged", "touched", "racy"] {
        fixture.write(name, format!("{name}\n"));
    }
    fixture.write("dir/moved", lines("moved"));
    commit_all(root);
    add_submodule(&fixture, &source);
    commit_all(root);

    let temp = Temp::new();
    let linked = temp.path().join("linked");
    fixture.git(&[
        OsStr::new("worktree"),
        OsStr::new("add"),
        OsStr::new("-q"),
        linked.as_os_str(),
    ]);
    fs::write(linked.join("unstaged"), "linked\n").unwrap();

    fixture.git(&["checkout", "-q", "-b", "other"]);
    fixture.commit("conflict", "theirs\n");
    fixture.git(&["checkout", "-q", "main"]);
    fixture.commit("conflict", "ours\n");
    fixture.git(&["config", "core.splitIndex", "true"]);
    fixture.git(&["config", "core.untrackedCache", "true"]);
    assert!(!git_output(root, &["merge", "other"]).status.success());

    fixture.write("staged", "staged change\n");
    fixture.git(&["add", "staged"]);
    fixture.write("unstaged", "unstaged change\n");
    // An untracked file with an edit, so that similarity has to be measured.
    fs::remove_file(root.join("dir/moved")).unwrap();
    fixture.write("elsewhere", lines("moved") + "one more\n");
    fixture.git(&["status", "--porcelain"]);
    run(&linked, &["update-index", "--split-index"]);
    for git_dir in [".git", ".git/worktrees/linked"] {
        let mut files = fs::read_dir(root.join(git_dir)).unwrap();
        let split = |name: &OsStr| name.as_bytes().starts_with(b"sharedindex.");
        assert!(
            files.any(|file| split(&file.unwrap().file_name())),
            "{git_dir}"
        );
    }

    let marker = temp.path().join("fsmonitor-ran");
    let monitor = format!(": > '{}'; false #", marker.display());
    fixture.git(&["config", "core.fsmonitor", &monitor]);
    // Stale: the file no longer has the time the index recorded.
    set_time(&root.join("touched"), long_ago());
    set_time(&linked.join("touched"), long_ago());
    // Racy: an index no newer than its files cannot vouch for them.
    set_time(&root.join(".git/index"), long_ago());
    set_time(&root.join(".git/worktrees/linked/index"), long_ago());
    let _ = fs::remove_file(&marker);

    let before = snapshot_of(&[root, &linked]);
    let (entries, errors) = use_everything(root, "other");
    let (_, linked_errors) = use_everything(&linked, "other");
    assert_same(&before, &snapshot_of(&[root, &linked]));
    assert!(errors.is_empty(), "{errors:?}");
    assert!(linked_errors.is_empty(), "{linked_errors:?}");
    assert!(!marker.exists());
    // The fixture holds what it is meant to.
    let moved = |e: &Entry| e.state == State::Moved && e.path.as_bytes() == b"elsewhere";
    assert!(entries.iter().any(moved), "{entries:?}");
    assert!(entries.iter().any(|e| e.conflicted), "{entries:?}");
}

/// Programs that leave a marker, all outside the repository.
struct Traps(Temp);

impl Traps {
    fn new() -> Traps {
        let temp = Temp::new();
        fs::create_dir(temp.path().join("markers")).unwrap();
        Traps(temp)
    }

    fn marker(&self, name: &str) -> PathBuf {
        self.0.path().join("markers").join(name)
    }

    /// A shell command; the arguments git appends end up in a comment.
    fn command(&self, name: &str) -> String {
        format!(": > '{}'; cat #", self.marker(name).display())
    }

    fn script(&self, path: &Path, name: &str) {
        let content = format!("#!/bin/sh\n: > '{}'\nexit 1\n", self.marker(name).display());
        fs::write(path, content).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn hooks(&self, folder: &Path, prefix: &str) {
        fs::create_dir_all(folder).unwrap();
        for hook in [
            "post-index-change",
            "reference-transaction",
            "post-checkout",
            "pre-auto-gc",
            "fsmonitor-watchman",
        ] {
            self.script(&folder.join(hook), &format!("{prefix}-{hook}"));
        }
    }

    fn sprung(&self) -> Vec<String> {
        let markers = fs::read_dir(self.0.path().join("markers")).unwrap();
        let mut names: Vec<String> = markers
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    /// Plain git must spring the trap, or the trap proves nothing.
    fn control(&self, dir: &Path, args: &[&str], name: &str) {
        git_output(dir, args);
        assert!(
            self.marker(name).exists(),
            "git {args:?}: {:?}",
            self.sprung()
        );
        for name in self.sprung() {
            fs::remove_file(self.marker(&name)).unwrap();
        }
    }

    fn set(&self, dir: &Path, key: &str, value: &str) {
        run(dir, &["config", key, value]);
    }
}

#[test]
fn no_program_runs() {
    let traps = Traps::new();
    let fixture = Fixture::new();
    let root = fixture.path();
    let source = submodule_source();
    fixture.write(
        ".gitattributes",
        "filtered filter=f diff=d\nprocessed filter=p diff=d\n",
    );
    for name in ["filtered", "processed", "gone", "lost"] {
        fixture.write(name, lines(name));
    }
    commit_all(root);
    add_submodule(&fixture, &source);
    commit_all(root);

    // Changes, so that every call has contents to look at.
    fixture.write("filtered", lines("filtered") + "more\n");
    fixture.write("processed", lines("processed") + "more\n");
    fixture.write("sub/inside", "two\n");
    fs::remove_file(root.join("gone")).unwrap();
    fixture.write("arrived", lines("gone") + "more\n");
    let lost = fixture.git(&["rev-parse", "HEAD:lost"]);
    fixture.write("lost", "changed\n");

    let sub = root.join("sub");
    traps.hooks(&root.join(".git/modules/sub/hooks"), "sub");
    traps.set(&sub, "core.fsmonitor", &traps.command("sub-fsmonitor"));
    for kind in ["clean", "smudge", "process"] {
        let key = format!("filter.s.{kind}");
        traps.set(&sub, &key, &traps.command(&format!("sub-{kind}")));
    }
    traps.set(&sub, "filter.s.required", "true");

    traps.hooks(&root.join(".git/hooks"), "hook");
    let hooks = traps.0.path().join("hooks");
    traps.hooks(&hooks, "hooks-path");
    let lazy = traps.0.path().join("lazy");
    traps.script(&lazy, "lazy-fetch");
    let url = format!("ext::{}", lazy.display());
    for (key, value) in [
        ("core.hooksPath", hooks.to_str().unwrap()),
        ("core.repositoryFormatVersion", "1"),
        ("extensions.partialClone", "origin"),
        ("remote.origin.url", &url),
        ("remote.origin.promisor", "true"),
        ("protocol.ext.allow", "always"),
        ("filter.f.required", "true"),
        ("filter.p.required", "true"),
        ("submodule.recurse", "true"),
    ] {
        traps.set(root, key, value);
    }
    for (key, name) in [
        ("core.fsmonitor", "fsmonitor"),
        ("core.pager", "pager"),
        ("pager.config", "pager-config"),
        ("pager.ls-files", "pager-ls-files"),
        ("core.sshCommand", "ssh"),
        ("core.askPass", "askpass"),
        ("diff.external", "diff-external"),
        ("diff.d.command", "diff-driver"),
        ("diff.d.textconv", "textconv"),
        ("filter.f.clean", "clean"),
        ("filter.f.smudge", "smudge"),
        ("filter.p.process", "process"),
    ] {
        traps.set(root, key, &traps.command(name));
    }
    let object = root.join(".git/objects").join(&lost[..2]).join(&lost[2..]);
    fs::remove_file(object).unwrap();

    traps.control(root, &["diff", "--no-ext-diff", "--", "filtered"], "clean");
    traps.control(root, &["status"], "fsmonitor");
    traps.control(root, &["show", "HEAD:lost"], "lazy-fetch");
    traps.control(&sub, &["status"], "sub-fsmonitor");
    set_time(&root.join("filtered"), long_ago());

    let before = snapshot_of(&[root]);
    let (entries, errors) = use_everything(root, "main");
    assert_eq!(traps.sprung(), Vec::<String>::new());
    assert_same(&before, &snapshot_of(&[root]));
    // Only the file whose old content is gone cannot be read, once for each
    // comparison.
    assert!(
        matches!(errors[..], [Error::Git(_), Error::Git(_)]),
        "{errors:?}"
    );
    assert!(
        entries.iter().any(|e| e.state == State::Moved),
        "{entries:?}"
    );
}

#[test]
fn odd_names_from_listing_to_reading() {
    let fixture = Fixture::new();
    let root = fixture.path();
    let at = |name: &[u8]| root.join(OsStr::from_bytes(name));
    let changed: [&[u8]; 8] = [
        b"a b",
        b"new\nline",
        b"\"quoted\" 'name'",
        b"-dash",
        b"--",
        b":(exclude)x",
        b"*",
        b"\xff\xfe",
    ];
    for name in changed {
        fs::write(at(name), "old\n").unwrap();
    }
    fs::write(at(b"from\n\xff*"), "moved\n").unwrap();
    fs::write(at(b":!gone?"), "gone\n").unwrap();
    fixture.write(".gitignore", "secret\n");
    commit_all(root);
    for name in changed {
        fs::write(at(name), "new\n").unwrap();
    }
    fs::rename(at(b"from\n\xff*"), at(b"-to \n\xfe[a]")).unwrap();
    fs::remove_file(at(b":!gone?")).unwrap();
    fs::write(at(b":(glob)**"), "untracked\n").unwrap();
    fixture.write("secret", "hush\n");

    let repository = Repository::open(root).unwrap();
    let base = repository.resolve(&Comparison::Uncommitted).unwrap();
    let entries = repository.files(&base).unwrap();
    let text = |content: &str| Version::Text(content.to_owned());
    let mut seen = BTreeMap::new();
    for entry in &entries {
        let versions = repository
            .read(&base, &entry.path, entry.old_path.as_ref())
            .unwrap();
        seen.insert(entry.path.as_bytes().to_vec(), (entry.state, versions));
    }
    let mut expect = BTreeMap::new();
    let mut add = |name: &[u8], state, old, new| {
        expect.insert(name.to_vec(), (state, Versions { old, new }));
    };
    for name in changed {
        add(name, State::Modified, text("old\n"), text("new\n"));
    }
    add(
        b"-to \n\xfe[a]",
        State::Moved,
        text("moved\n"),
        text("moved\n"),
    );
    add(b":!gone?", State::Deleted, text("gone\n"), Version::Missing);
    add(
        b":(glob)**",
        State::New,
        Version::Missing,
        text("untracked\n"),
    );
    let ignore = text("secret\n");
    add(b".gitignore", State::Unchanged, ignore.clone(), ignore);
    assert_eq!(seen, expect);

    // Patterns are names like any other: none of these matches a file.
    for pattern in ["sec*", "secre?", ":(top)secret", "[s]ecret", "**"] {
        let result = repository.read(&base, &RepoPath::new(pattern).unwrap(), None);
        assert!(
            matches!(result, Err(Error::NotFound)),
            "{pattern}: {result:?}"
        );
    }
}

#[test]
fn git_folder_in_the_working_folder_is_not_listed() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    fs::create_dir_all(fixture.path().join("deep/er")).unwrap();
    fixture.git(&["init", "-q", "--separate-git-dir", "deep/er/store"]);
    fixture.write("deep/er/beside", "one\n");

    let repository = Repository::open(fixture.path()).unwrap();
    let base = repository.resolve(&Comparison::Uncommitted).unwrap();
    let entries = repository.files(&base).unwrap();
    let paths: Vec<&[u8]> = entries.iter().map(|e| e.path.as_bytes()).collect();
    assert_eq!(paths, [&b"deep/er/beside"[..], b"file"]);
}

/// Settings that depend on where the git folder is keep their meaning when the
/// index is split.
#[test]
fn a_split_index_keeps_the_settings() {
    let traps = Traps::new();
    let fixture = Fixture::new();
    let root = fixture.path();
    fixture.write(".gitattributes", "filtered filter=f\n");
    fixture.commit("filtered", "one\n");
    commit_all(root);
    let ignore = traps.0.path().join("ignore");
    fs::write(&ignore, "secret\n").unwrap();
    traps.set(root, "core.splitIndex", "true");
    run(root, &["update-index", "--split-index"]);
    let evil = format!("[filter \"f\"]\n\tclean = \"{}\"\n", traps.command("clean"));
    fixture.write(".git/evil.cfg", evil);
    let good = format!("[core]\n\texcludesFile = {}\n", ignore.display());
    fixture.write(".git/good.cfg", good);
    traps.set(root, "includeIf.gitdir:**/branchpeek-*.path", "evil.cfg");
    let here = format!("includeIf.gitdir:{}/.git.path", root.display());
    traps.set(root, &here, "good.cfg");
    fixture.write("secret", "hush\n");
    fixture.write("filtered", "two\n");
    set_time(&root.join("filtered"), long_ago());

    let before = snapshot_of(&[root]);
    let (entries, errors) = use_everything(root, "main");
    assert_eq!(traps.sprung(), Vec::<String>::new());
    assert_same(&before, &snapshot_of(&[root]));
    assert!(errors.is_empty(), "{errors:?}");
    let listed = |name: &[u8]| entries.iter().any(|e| e.path.as_bytes() == name);
    assert!(listed(b"filtered"), "{entries:?}");
    assert!(!listed(b"secret"), "{entries:?}");
}

#[test]
fn targets_that_are_not_commit_names() {
    let fixture = Fixture::new();
    let root = fixture.path();
    fixture.commit("file", "one\n");
    run(root, &["update-index", "--split-index"]);
    let repository = Repository::open(root).unwrap();

    let before = snapshot_of(&[root]);
    for target in [":0:file", ":file", ":/change", "^main"] {
        let comparison = Comparison::Branch {
            target: target.into(),
        };
        let result = repository.resolve(&comparison);
        assert!(
            matches!(result, Err(Error::UnknownTarget)),
            "{target}: {result:?}"
        );
    }
    assert_same(&before, &snapshot_of(&[root]));
}

const LINKED: &str = "BRANCHPEEK_TEST_SAFETY_LINKED";

/// Runs itself again in a child process whose temporary folder is inside the
/// main worktree; setting variables in this process would need `unsafe`.
#[test]
fn no_temporary_folder_in_another_worktree() {
    another_worktree("safety::no_temporary_folder_in_another_worktree", false);
}

#[test]
fn no_temporary_folder_beside_a_separate_git_folder() {
    let name = "safety::no_temporary_folder_beside_a_separate_git_folder";
    another_worktree(name, true);
}

fn another_worktree(test: &str, separate: bool) {
    if let Some(linked) = std::env::var_os(LINKED) {
        let (entries, errors) = use_everything(Path::new(&linked), "main");
        assert!(errors.is_empty(), "{errors:?}");
        // Without a temporary folder, an edited move is not paired.
        assert!(
            entries.iter().all(|e| e.state != State::Moved),
            "{entries:?}"
        );
        return;
    }

    let fixture = Fixture::new();
    let root = fixture.path();
    fixture.commit("old", &lines("old"));
    let temp = Temp::new();
    if separate {
        let git_dir = temp.path().join("git-dir");
        fixture.git(&[
            OsStr::new("init"),
            OsStr::new("-q"),
            OsStr::new("--separate-git-dir"),
            git_dir.as_os_str(),
        ]);
    }
    let linked = temp.path().join("linked");
    fixture.git(&[
        OsStr::new("worktree"),
        OsStr::new("add"),
        OsStr::new("-q"),
        linked.as_os_str(),
    ]);
    fs::remove_file(linked.join("old")).unwrap();
    fs::write(linked.join("new"), lines("old") + "more\n").unwrap();
    let inside = root.join("tmp");
    fs::create_dir(&inside).unwrap();

    let before = snapshot_of(&[root, &linked]);
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", test])
        .env(LINKED, &linked)
        .env("TMPDIR", &inside)
        .output()
        .unwrap();
    let report = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{report}");
    assert!(report.contains("1 passed"), "{report}");
    assert_same(&before, &snapshot_of(&[root, &linked]));
}

#[test]
fn a_shared_index_left_behind() {
    let fixture = Fixture::new();
    let root = fixture.path();
    fixture.commit("file", "one\n");
    run(root, &["update-index", "--split-index"]);
    run(root, &["update-index", "--no-split-index"]);
    let index = root.join(".git/index");

    fs::set_permissions(&index, fs::Permissions::from_mode(0o444)).unwrap();
    let before = snapshot_of(&[root]);
    let (_, errors) = use_everything(root, "main");
    assert!(errors.is_empty(), "read-only index: {errors:?}");
    assert_same(&before, &snapshot_of(&[root]));

    fs::remove_file(index).unwrap();
    let (entries, errors) = use_everything(root, "main");
    assert!(errors.is_empty(), "no index: {errors:?}");
    assert!(!entries.is_empty());
}

const HARDENED: &str = "BRANCHPEEK_TEST_SAFETY_HARDENED";

/// Runs itself again with a home folder whose settings forbid finding a bare
/// repository.
#[test]
fn a_split_index_where_bare_repositories_must_be_named() {
    if let Some(root) = std::env::var_os(HARDENED) {
        let (entries, errors) = use_everything(Path::new(&root), "main");
        assert!(errors.is_empty(), "{errors:?}");
        assert!(!entries.is_empty());
        return;
    }

    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    run(fixture.path(), &["update-index", "--split-index"]);
    let home = Temp::new();
    let settings = "[safe]\n\tbareRepository = explicit\n";
    fs::write(home.path().join(".gitconfig"), settings).unwrap();
    let test = "safety::a_split_index_where_bare_repositories_must_be_named";
    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", test])
        .env(HARDENED, fixture.path())
        .env("HOME", home.path())
        .env("XDG_CONFIG_HOME", home.path())
        .output()
        .unwrap();
    let report = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{report}");
    assert!(report.contains("1 passed"), "{report}");
}
