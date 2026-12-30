use std::ffi::OsString;
use std::process::Command;

use branchpeek::git::{Comparison, Head, Repository};

use crate::fixture::Fixture;

const ROOT: &str = "BRANCHPEEK_TEST_ROOT";
const COMMIT: &str = "BRANCHPEEK_TEST_COMMIT";

/// Runs itself again in a child process whose environment points at another
/// repository; setting variables in this process would need `unsafe`.
#[test]
fn inherited_git_variables_are_ignored() {
    if let Some(root) = std::env::var_os(ROOT) {
        let repository = Repository::open(&root).unwrap();
        let facts = repository.facts().unwrap();
        assert_eq!(facts.root.as_os_str(), root);
        assert_eq!(facts.head, Head::Branch(OsString::from("main")));
        let base = repository.resolve(&Comparison::Uncommitted).unwrap();
        assert_eq!(base.commit(), std::env::var(COMMIT).ok().as_deref());
        return;
    }

    let real = Fixture::new();
    let commit = real.commit("file", "real\n");
    let decoy = Fixture::new();
    decoy.git(&["checkout", "-q", "-b", "decoy"]);
    decoy.commit("file", "decoy\n");
    let git_dir = decoy.path().join(".git");

    let output = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "env::inherited_git_variables_are_ignored"])
        .env(ROOT, real.path())
        .env(COMMIT, &commit)
        .env("GIT_DIR", &git_dir)
        .env("GIT_WORK_TREE", decoy.path())
        .env("GIT_INDEX_FILE", git_dir.join("index"))
        .env("GIT_CONFIG_PARAMETERS", "not valid")
        .env("GIT_CONFIG_GLOBAL", decoy.path().join("file"))
        .output()
        .unwrap();
    let report = String::from_utf8_lossy(&output.stdout);
    assert!(output.status.success(), "{report}");
    assert!(report.contains("1 passed"), "{report}");
}
