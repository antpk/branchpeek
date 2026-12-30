use std::fs;
use std::path::Path;
use std::process::Command;

use branchpeek::git::{Named, identify};

use crate::fixture::{Fixture, Temp, git_output, init};

fn named(repository: &str, branch: &str) -> Option<Named> {
    Some(Named {
        repository: repository.into(),
        branch: branch.into(),
    })
}

fn git(dir: &Path, args: &[&str]) {
    let output = git_output(dir, args);
    assert!(output.status.success(), "git {args:?}");
}

/// A repository in `dir` with one commit.
fn with_commit(dir: &Path) {
    fs::create_dir(dir).unwrap();
    init(dir);
    git(dir, &["commit", "-q", "--allow-empty", "-m", "change"]);
}

#[test]
fn a_linked_worktree_has_the_repositorys_name_and_its_own_branch() {
    let temp = Temp::new();
    let main = temp.path().join("sample");
    with_commit(&main);
    git(
        &main,
        &["worktree", "add", "-q", "-b", "topic/a", "../part"],
    );
    let linked = temp.path().join("part");

    assert_eq!(identify(&main), named("sample", "main"));
    assert_eq!(identify(&linked), named("sample", "topic/a"));
    fs::create_dir_all(linked.join("sub/deeper")).unwrap();
    assert_eq!(
        identify(&linked.join("sub/deeper")),
        named("sample", "topic/a")
    );

    git(&linked, &["checkout", "-q", "--detach"]);
    let head = git_output(&linked, &["rev-parse", "HEAD"]).stdout;
    let short = String::from_utf8(head[..7].to_vec()).unwrap();
    assert_eq!(identify(&linked), named("sample", &short));
}

#[test]
fn a_bare_main_repository_names_its_worktrees() {
    let temp = Temp::new();
    let source = temp.path().join("source");
    with_commit(&source);
    fs::create_dir(temp.path().join("holder")).unwrap();
    for (bare, repository) in [("tool.git", "tool"), ("holder/.bare", "holder")] {
        git(temp.path(), &["clone", "-q", "--bare", "source", bare]);
        let linked = temp.path().join(format!("part-{repository}"));
        let path = linked.to_str().unwrap();
        git(
            &temp.path().join(bare),
            &["worktree", "add", "-q", "-b", "topic", path],
        );
        assert_eq!(identify(&linked), named(repository, "topic"));
    }
}

#[test]
fn a_separate_git_dir_keeps_the_working_folders_name() {
    let temp = Temp::new();
    git(
        temp.path(),
        &[
            "init",
            "-q",
            "-b",
            "main",
            "--separate-git-dir",
            "store",
            "work",
        ],
    );
    assert_eq!(identify(&temp.path().join("work")), named("work", "main"));
}

#[test]
fn odd_or_missing_git_files_give_no_name() {
    let temp = Temp::new();
    assert_eq!(identify(temp.path()), None);

    // An odd `.git` does not let a repository further up answer.
    let outer = Fixture::new();
    let inner = outer.path().join("inner");
    fs::create_dir(&inner).unwrap();
    let dot_git = inner.join(".git");
    let long = format!("gitdir: {}", "a/".repeat(8000));
    for content in [
        "",
        "garbage",
        "gitdir: ",
        "gitdir: nowhere",
        "gitdir: \0",
        &long,
    ] {
        fs::write(&dot_git, content).unwrap();
        assert_eq!(identify(&inner), None, "{content:.20}");
    }

    let fifo = |path: &Path| {
        let made = Command::new("mkfifo").arg(path).status().unwrap();
        assert!(made.success());
    };
    fs::remove_file(&dot_git).unwrap();
    fifo(&dot_git);
    assert_eq!(identify(&inner), None);

    let other = Fixture::new();
    let git_dir = other.path().join(".git");
    for name in ["commondir", "HEAD"] {
        let _ = fs::remove_file(git_dir.join(name));
        fifo(&git_dir.join(name));
        assert_eq!(identify(other.path()), None, "{name}");
        fs::remove_file(git_dir.join(name)).unwrap();
    }
    for head in [
        "",
        "nonsense",
        "ref: refs/heads/",
        "ref: refs/heads/.invalid",
    ] {
        fs::write(git_dir.join("HEAD"), head).unwrap();
        assert_eq!(identify(other.path()), None, "{head}");
    }
}
