use std::fs;
use std::process::Command;
use std::time::{Duration, Instant};

use branchpeek::git::{Comparison, Error, Repository};

use crate::fixture::Fixture;

fn soon() -> Instant {
    Instant::now() + Duration::from_secs(1)
}

#[test]
fn a_deadline_not_reached_changes_nothing() {
    let fixture = Fixture::new();
    fixture.commit("old", "one\ntwo\nthree\nfour\n");
    fs::remove_file(fixture.path().join("old")).unwrap();
    fixture.write("new", "one\ntwo\nthree\nfive\n");

    let later = Instant::now() + Duration::from_secs(600);
    let lists = [
        Repository::open(fixture.path()),
        Repository::open_until(fixture.path(), later),
    ]
    .map(|repository| {
        let repository = repository.unwrap();
        let base = repository.resolve(&Comparison::Uncommitted).unwrap();
        repository.files(&base).unwrap()
    });
    assert_eq!(lists[0], lists[1]);
}

#[test]
fn a_passed_deadline_stops_opening_and_later_calls() {
    let fixture = Fixture::new();
    let opened = Repository::open_until(fixture.path(), Instant::now());
    assert!(matches!(opened, Err(Error::Timeout)), "{opened:?}");

    let mut repository = Repository::open(fixture.path()).unwrap();
    repository.set_deadline(Instant::now());
    let facts = repository.facts();
    assert!(matches!(facts, Err(Error::Timeout)), "{facts:?}");
}

/// Git waits for ever to read a pipe in place of its index.
#[test]
fn a_pipe_for_an_index_does_not_hang() {
    for split in [false, true] {
        let fixture = Fixture::new();
        fixture.commit("file", "text\n");
        if split {
            fixture.git(&["update-index", "--split-index"]);
        }
        let mut repository = Repository::open(fixture.path()).unwrap();
        let base = repository.resolve(&Comparison::Uncommitted).unwrap();
        let index = fixture.path().join(".git/index");
        fs::remove_file(&index).unwrap();
        let made = Command::new("mkfifo").arg(&index).status().unwrap();
        assert!(made.success());

        let started = Instant::now();
        repository.set_deadline(soon());
        let result = repository.files(&base);
        assert!(started.elapsed() < Duration::from_secs(10));
        match result {
            // Copying a split index refuses the pipe before git is asked.
            Err(Error::Io(_)) if split => {}
            Err(Error::Timeout) if !split => {}
            other => panic!("split {split}: {other:?}"),
        }
    }
}
