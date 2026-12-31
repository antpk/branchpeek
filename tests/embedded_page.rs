use std::fs;
use std::process::Command;

const BINARY: &str = env!("CARGO_BIN_EXE_branchpeek");

fn contains(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|window| window == needle)
}

#[test]
fn the_built_page_is_inside_the_program() {
    let program = fs::read(BINARY).expect("read the program");
    for name in [
        "index.html",
        "main.js",
        "open.js",
        "lex-worker.js",
        "style.css",
        "notices.txt",
        "diagram.html.gz",
        "diagram.csp",
        "html.html.gz",
        "html.csp",
        "pdf.html.gz",
        "pdf.csp",
    ] {
        let path = format!("{}/page/dist/{name}", env!("CARGO_MANIFEST_DIR"));
        let file = fs::read(path).expect("read the built page; run `npm run build:page`");
        assert!(!file.is_empty(), "{name} is empty");
        assert!(contains(&program, &file), "{name} is not in the program");
    }
}

#[test]
fn prints_its_version() {
    let output = Command::new(BINARY)
        .arg("--version")
        .output()
        .expect("run the program");
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8_lossy(&output.stdout),
        format!("branchpeek {}\n", env!("CARGO_PKG_VERSION"))
    );
}

#[test]
fn prints_the_licence_notices() {
    let output = Command::new(BINARY)
        .arg("licenses")
        .env_clear()
        .output()
        .expect("run the program");
    assert!(output.status.success());
    let path = format!("{}/page/dist/notices.txt", env!("CARGO_MANIFEST_DIR"));
    assert_eq!(output.stdout, fs::read(path).expect("read the notices"));
}
