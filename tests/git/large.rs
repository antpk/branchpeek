//! Times the reader on a large made-up repository. Ignored by default:
//! `cargo test --release --locked --test git -- --ignored --nocapture`

use std::ffi::OsString;
use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::Write as _;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime};

use branchpeek::git::{Comparison, Entry, RepoPath, Repository, State, Version};

use crate::fixture::Fixture;

const FILES: usize = 50_000;

/// Changes committed on the branch.
const COMMITTED_MODIFIED: usize = 100;
const COMMITTED_NEW: usize = 30;
const COMMITTED_DELETED: usize = 10;
const COMMITTED_MOVED: usize = 10;

/// Changes left in the working folder.
const MODIFIED: usize = 200;
const NEW: usize = 50;
const DELETED: usize = 20;
const MOVED: usize = 20;
/// Of the moved files, those also edited, so that similarity pairs them.
const MOVED_EDITED: usize = 5;

/// 50 top folders of 20 folders of 50 files.
fn name(number: usize) -> String {
    let (top, sub) = (number / 1000 % 50, number / 50 % 20);
    format!("src/area{top:02}/part{sub:02}/file{number:06}.txt")
}

/// Lines no other file has, so that only true moves look alike.
fn content(number: usize) -> String {
    let mut text = String::new();
    for line in 0..12 {
        let value = (number * 31 + line).wrapping_mul(2_654_435_761);
        writeln!(text, "item {number} line {line} value {value:x}").unwrap();
    }
    text
}

fn add(stream: &mut String, path: &str, text: &str) {
    write!(
        stream,
        "M 100644 inline {path}\ndata {}\n{text}\n",
        text.len()
    )
    .unwrap();
}

fn start_commit(stream: &mut String, branch: &str) {
    let name = ["Test", "Person"].join(" ");
    let email = ["tester", "example.com"].join("@");
    write!(
        stream,
        "commit refs/heads/{branch}\ncommitter {name} <{email}> 1700000000 +0000\ndata 6\nchange\n"
    )
    .unwrap();
}

/// `main` with all the files, and `feature` off it, checked out.
fn generate() -> Fixture {
    let fixture = Fixture::new();
    let mut stream = String::new();
    start_commit(&mut stream, "main");
    for number in 0..FILES {
        add(&mut stream, &name(number), &content(number));
    }
    start_commit(&mut stream, "feature");
    stream.push_str("from refs/heads/main\n");
    // Numbers from the top, apart from those changed in the working folder.
    let mut top = (0..FILES).rev();
    for number in top.by_ref().take(COMMITTED_MODIFIED) {
        let text = content(number) + "committed\n";
        add(&mut stream, &name(number), &text);
    }
    for number in top.by_ref().take(COMMITTED_DELETED) {
        writeln!(stream, "D {}", name(number)).unwrap();
    }
    for number in top.by_ref().take(COMMITTED_MOVED) {
        writeln!(stream, "R {} moved/{number}.txt", name(number)).unwrap();
    }
    for number in FILES..FILES + COMMITTED_NEW {
        add(&mut stream, &name(number), &content(number));
    }

    let mut import = Command::new("git")
        .current_dir(fixture.path())
        .args(["fast-import", "--quiet"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap();
    import
        .stdin
        .take()
        .unwrap()
        .write_all(stream.as_bytes())
        .unwrap();
    assert!(import.wait().unwrap().success());
    fixture.git(&["checkout", "-q", "-f", "feature"]);
    fixture
}

/// Changes the working folder, touching neither the index nor any commit.
fn change(root: &Path) {
    // One in every hundred or so, to spread the changes over the folders.
    let mut spread = (0..).map(|n| n * 137);
    for number in spread.by_ref().take(MODIFIED) {
        let text = content(number) + "edited\n";
        fs::write(root.join(name(number)), text).unwrap();
    }
    for number in spread.by_ref().take(DELETED) {
        fs::remove_file(root.join(name(number))).unwrap();
    }
    fs::create_dir(root.join("renamed")).unwrap();
    for (at, number) in spread.by_ref().take(MOVED).enumerate() {
        let to = root.join(format!("renamed/{number}.txt"));
        fs::rename(root.join(name(number)), &to).unwrap();
        if at < MOVED_EDITED {
            fs::write(&to, content(number) + "edited\n").unwrap();
        }
    }
    assert!(spread.next().unwrap() < FILES - 200);
    for number in 2 * FILES..2 * FILES + NEW {
        let path = root.join(name(number));
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content(number)).unwrap();
    }
}

fn timed<T>(label: &str, work: impl FnOnce() -> T) -> T {
    let start = Instant::now();
    let result = work();
    report(label, start.elapsed());
    result
}

fn report(label: &str, time: Duration) {
    println!("{label:<40} {:>9.1} ms", time.as_secs_f64() * 1000.0);
}

/// Plain `git status`, which may not refresh the index, so that it leaves the
/// state as it was.
fn status(label: &str, root: &Path) -> usize {
    let output = timed(label, || {
        Command::new("git")
            .current_dir(root)
            .args(["status", "--porcelain"])
            .env("GIT_OPTIONAL_LOCKS", "0")
            .output()
            .unwrap()
    });
    assert!(output.status.success());
    output.stdout.iter().filter(|&&b| b == b'\n').count()
}

/// Unchanged, new, modified, moved and deleted.
fn counts(entries: &[Entry]) -> [usize; 5] {
    let mut counts = [0; 5];
    for entry in entries {
        counts[match entry.state {
            State::Unchanged => 0,
            State::New => 1,
            State::Modified => 2,
            State::Moved => 3,
            State::Deleted => 4,
        }] += 1;
    }
    counts
}

#[test]
#[ignore = "slow: makes a repository of 50,000 files"]
fn large_repository() {
    let fixture = timed("(setup) generate and check out", generate);
    let root = fixture.path();
    let tracked = FILES + COMMITTED_NEW - COMMITTED_DELETED;
    assert_eq!(fixture.git(&["ls-files"]).lines().count(), tracked);
    println!("tracked files: {tracked}");

    let repository = timed("open", || Repository::open(root).unwrap());
    let facts = timed("facts", || repository.facts().unwrap());
    let target: OsString = facts.default_target.unwrap().full_ref;
    assert_eq!(target, "refs/heads/main");

    let uncommitted = |label: &str| {
        timed(label, || {
            let base = repository.resolve(&Comparison::Uncommitted).unwrap();
            repository.files(&base).unwrap()
        })
    };

    let clean = uncommitted("files Uncommitted, clean");
    assert_eq!(counts(&clean), [tracked, 0, 0, 0, 0]);
    assert_eq!(status("git status, clean", root), 0);

    let old = SystemTime::now() - Duration::from_secs(3600);
    for path in fixture.git(&["ls-files"]).lines() {
        let file = File::options().write(true).open(root.join(path)).unwrap();
        file.set_modified(old).unwrap();
    }
    let touched = uncommitted("files Uncommitted, all touched");
    assert_eq!(counts(&touched), [tracked, 0, 0, 0, 0]);
    assert_eq!(status("git status, all touched", root), 0);

    fixture.git(&["update-index", "-q", "--refresh"]);
    change(root);

    let changed = uncommitted("files Uncommitted, changed");
    let unchanged = tracked - MODIFIED - DELETED - MOVED;
    assert_eq!(counts(&changed), [unchanged, NEW, MODIFIED, MOVED, DELETED]);
    // Git sees a plain `mv` as one deleted file and one untracked.
    let lines = status("git status, changed", root);
    assert!(lines > MODIFIED + DELETED + MOVED);

    let (base, branch) = timed("files Branch -> main, changed", || {
        let comparison = Comparison::Branch { target };
        let base = repository.resolve(&comparison).unwrap();
        let entries = repository.files(&base).unwrap();
        (base, entries)
    });
    let expected = [
        unchanged - COMMITTED_MODIFIED - COMMITTED_NEW - COMMITTED_MOVED,
        NEW + COMMITTED_NEW,
        MODIFIED + COMMITTED_MODIFIED,
        MOVED + COMMITTED_MOVED,
        DELETED + COMMITTED_DELETED,
    ];
    assert_eq!(counts(&branch), expected);

    // The first file that `change` modifies.
    let path = RepoPath::new(name(0).as_bytes()).unwrap();
    let versions = timed("read one modified file", || {
        repository.read(&base, &path, None).unwrap()
    });
    assert_eq!(versions.old, Version::Text(content(0)));
    assert_eq!(versions.new, Version::Text(content(0) + "edited\n"));
}
