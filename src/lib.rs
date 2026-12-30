//! Branchpeek as a library, so another front end can use it later.

/// The built page, embedded at compile time. Run `npm run build:page` first.
pub const INDEX_HTML: &str = include_str!("../page/dist/index.html");
/// The script that [`INDEX_HTML`] loads.
pub const MAIN_JS: &str = include_str!("../page/dist/main.js");

pub mod git;
pub mod server;
