//! The server's lock, in a test binary of its own. A process started by
//! another test holds a copy of the lock's descriptor until it runs its
//! program, so nothing here may start one.

#![cfg(unix)]

use std::fs;

use branchpeek::server::state::StateDir;

#[test]
fn only_one_holds_the_lock() {
    let dir = std::env::temp_dir().join(format!("bp-lock-{}", std::process::id()));
    fs::create_dir(&dir).unwrap();
    let state = StateDir::prepare(fs::canonicalize(&dir).unwrap().join("s")).unwrap();
    let held = state.try_lock().unwrap();
    assert!(held.is_some());
    assert!(state.try_lock().unwrap().is_none());
    drop(held);
    assert!(state.try_lock().unwrap().is_some());
    fs::remove_dir_all(&dir).unwrap();
}
