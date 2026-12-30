use std::hint::black_box;

fn main() {
    // Nothing serves the page yet; this keeps it inside the program.
    black_box((branchpeek::INDEX_HTML, branchpeek::MAIN_JS));
    println!("branchpeek {}", env!("CARGO_PKG_VERSION"));
}
