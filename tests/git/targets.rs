use branchpeek::git::Repository;

use crate::fixture::Fixture;

fn default_target(fixture: &Fixture) -> Option<String> {
    let facts = Repository::open(fixture.path()).unwrap().facts().unwrap();
    facts
        .default_target
        .map(|branch| branch.name.into_string().unwrap())
}

/// Adds a remote and its branches without any other repository.
fn remote(fixture: &Fixture, name: &str, branches: &[&str]) {
    fixture.git(&["remote", "add", name, "../missing"]);
    for branch in branches {
        let full = format!("refs/remotes/{name}/{branch}");
        fixture.git(&["update-ref", &full, "HEAD"]);
    }
}

fn remote_head(fixture: &Fixture, name: &str, branch: &str) {
    fixture.git(&[
        "symbolic-ref",
        &format!("refs/remotes/{name}/HEAD"),
        &format!("refs/remotes/{name}/{branch}"),
    ]);
}

#[test]
fn without_a_remote() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    assert_eq!(default_target(&fixture).as_deref(), Some("main"));
    fixture.git(&["branch", "-m", "master"]);
    assert_eq!(default_target(&fixture).as_deref(), Some("master"));
    fixture.git(&["branch", "-m", "trunk"]);
    assert_eq!(default_target(&fixture), None);
}

#[test]
fn the_remote_head_comes_first() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    remote(&fixture, "origin", &["main", "next"]);
    remote_head(&fixture, "origin", "next");
    assert_eq!(default_target(&fixture).as_deref(), Some("origin/next"));

    let facts = Repository::open(fixture.path()).unwrap().facts().unwrap();
    let targets: Vec<_> = facts
        .targets
        .iter()
        .map(|t| (t.name.to_str().unwrap(), t.remote))
        .collect();
    assert_eq!(
        targets,
        [
            ("main", false),
            ("origin/main", true),
            ("origin/next", true)
        ]
    );

    // A remote HEAD that names a branch which is gone.
    fixture.git(&["update-ref", "-d", "refs/remotes/origin/next"]);
    assert_eq!(default_target(&fixture).as_deref(), Some("origin/main"));
}

#[test]
fn chooses_the_remote() {
    let fixture = Fixture::new();
    fixture.commit("file", "one\n");
    remote(&fixture, "upstream", &["master"]);
    assert_eq!(default_target(&fixture).as_deref(), Some("upstream/master"));

    // Two remotes and none is origin.
    remote(&fixture, "fork", &["main"]);
    assert_eq!(default_target(&fixture).as_deref(), Some("main"));

    remote(&fixture, "origin", &["main"]);
    assert_eq!(default_target(&fixture).as_deref(), Some("origin/main"));
}
