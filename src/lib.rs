//! Branchpeek as a library, so another front end can use it later.

/// The built page, embedded at compile time. Run `npm run build:page` first.
pub const INDEX_HTML: &str = include_str!("../page/dist/index.html");
/// The script that [`INDEX_HTML`] loads.
pub const MAIN_JS: &str = include_str!("../page/dist/main.js");
/// The script of the page at the entrance.
pub const OPEN_JS: &str = include_str!("../page/dist/open.js");
/// The style sheet that [`INDEX_HTML`] and the server's own pages load.
pub const STYLE_CSS: &str = include_str!("../page/dist/style.css");
/// The licence notices of the program and of what is inside it.
pub const NOTICES: &str = include_str!("../page/dist/notices.txt");

pub mod git;
pub mod server;
