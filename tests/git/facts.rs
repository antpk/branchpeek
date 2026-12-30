use std::ffi::OsString;

use branchpeek::git::{Comparison, Error, Head, Operation, Repository};

use crate::fixture::{Fixture, Temp, git_output};

fn branch(target: &str) -> Comparison {
    Comparison::Branch {
        target: OsString::from(target),
    }
}

#[test]
fn facts_of_a_repository_and_a_linked_worktree() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    let temp = Temp::new();
    let linked = temp.path().join("linked tree");
    fixture.git(&[
        "worktree",
        "add",
        "-q",
        "-b",
        "topic",
        linked.to_str().unwrap(),
    ]);

    let facts = Repository::open(fixture.path()).unwrap().facts().unwrap();
    assert_eq!(facts.root, fixture.path());
    assert_eq!(facts.head, Head::Branch("main".into()));
    assert_eq!(facts.operation, None);
    let names: Vec<_> = facts.targets.iter().map(|t| t.name.clone()).collect();
    assert_eq!(names, ["main", "topic"]);

    let facts = Repository::open(&linked).unwrap().facts().unwrap();
    assert_eq!(facts.root, linked);
    assert_eq!(facts.head, Head::Branch("topic".into()));
}

#[test]
fn detached_head() {
    let fixture = Fixture::new();
    let first = fixture.commit("file", "one\n");
    fixture.commit("file", "two\n");
    fixture.git(&["checkout", "-q", &first]);
    let facts = Repository::open(fixture.path()).unwrap().facts().unwrap();
    assert_eq!(facts.head, Head::Detached(first));
}

#[test]
fn unborn_head() {
    let fixture = Fixture::new();
    let repository = Repository::open(fixture.path()).unwrap();
    let facts = repository.facts().unwrap();
    assert_eq!(facts.head, Head::Unborn("main".into()));
    assert_eq!(facts.default_target, None);
    assert!(facts.targets.is_empty());
    let base = repository.resolve(&Comparison::Uncommitted).unwrap();
    assert_eq!(base.commit(), None);
    assert!(matches!(
        repository.resolve(&branch("main")),
        Err(Error::UnknownTarget)
    ));

    fixture.commit("file", "one\n");
    fixture.git(&["checkout", "-q", "--orphan", "fresh"]);
    assert!(matches!(
        repository.resolve(&branch("main")),
        Err(Error::NoCommits)
    ));
}

#[test]
fn resolves_head_and_the_merge_base() {
    let fixture = Fixture::new();
    let fork = fixture.commit("file", "one\n");
    fixture.git(&["checkout", "-q", "-b", "topic"]);
    let topic = fixture.commit("topic", "two\n");
    fixture.git(&["checkout", "-q", "main"]);
    fixture.commit("main", "three\n");
    fixture.git(&["checkout", "-q", "topic"]);
    // A tag must not shadow the branch of the same name.
    fixture.git(&["tag", "main", &topic]);

    let repository = Repository::open(fixture.path()).unwrap();
    let base = repository.resolve(&Comparison::Uncommitted).unwrap();
    assert_eq!(base.commit(), Some(topic.as_str()));
    let target = repository.facts().unwrap().default_target.unwrap();
    let base = repository
        .resolve(&Comparison::Branch {
            target: target.full_ref,
        })
        .unwrap();
    assert_eq!(base.commit(), Some(fork.as_str()));
}

#[test]
fn unknown_target_and_unrelated_histories() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    fixture.git(&["checkout", "-q", "--orphan", "other"]);
    fixture.commit("file", "two\n");

    let repository = Repository::open(fixture.path()).unwrap();
    for target in ["", "missing", "--all", "HEAD:file"] {
        assert!(
            matches!(
                repository.resolve(&branch(target)),
                Err(Error::UnknownTarget)
            ),
            "{target}"
        );
    }
    assert!(matches!(
        repository.resolve(&branch("main")),
        Err(Error::UnrelatedHistories)
    ));
}

#[test]
fn operation_in_progress() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    fixture.git(&["checkout", "-q", "-b", "topic"]);
    let topic = fixture.commit("file", "topic\n");
    fixture.git(&["checkout", "-q", "main"]);
    fixture.commit("file", "main\n");
    let repository = Repository::open(fixture.path()).unwrap();

    for (args, operation) in [
        (&["merge", "topic"][..], Operation::Merge),
        (&["rebase", "topic"], Operation::Rebase),
        (&["rebase", "--apply", "topic"], Operation::Rebase),
        (&["cherry-pick", &topic], Operation::CherryPick),
    ] {
        assert!(!git_output(fixture.path(), args).status.success());
        let facts = repository.facts().unwrap();
        assert_eq!(facts.operation, Some(operation), "{args:?}");
        fixture.git(&[args[0], "--abort"]);
    }

    // `git am` stops in the folder a rebase uses, and is not one.
    let patch = fixture.git(&["format-patch", "-1", "--stdout", &topic]);
    fixture.write(".git/made-up.patch", patch + "\n");
    let args = ["am", "-3", ".git/made-up.patch"];
    assert!(!git_output(fixture.path(), &args).status.success());
    assert!(fixture.path().join(".git/rebase-apply/applying").exists());
    assert_eq!(repository.facts().unwrap().operation, None);
    fixture.git(&["am", "--abort"]);

    fixture.commit("file", "again\n");
    let args = ["revert", "--no-edit", "HEAD~1"];
    assert!(!git_output(fixture.path(), &args).status.success());
    assert_eq!(
        repository.facts().unwrap().operation,
        Some(Operation::Revert)
    );
}
