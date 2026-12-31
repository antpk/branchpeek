//! Branchpeek as a library, so another front end can use it later.

/// The built page, embedded at compile time. Run `npm run build:page` first.
pub const INDEX_HTML: &str = include_str!("../page/dist/index.html");
/// The script that [`INDEX_HTML`] loads.
pub const MAIN_JS: &str = include_str!("../page/dist/main.js");
/// The script of the page at the entrance.
pub const OPEN_JS: &str = include_str!("../page/dist/open.js");
/// The worker that reads Markdown for [`MAIN_JS`].
pub const LEX_WORKER_JS: &str = include_str!("../page/dist/lex-worker.js");
/// The style sheet that [`INDEX_HTML`] and the server's own pages load.
pub const STYLE_CSS: &str = include_str!("../page/dist/style.css");
/// The page of the frame that draws a Mermaid diagram, its script inside,
/// compressed with gzip.
pub const DIAGRAM_HTML_GZ: &[u8] = include_bytes!("../page/dist/diagram.html.gz");
/// The content security policy of [`DIAGRAM_HTML_GZ`], which names its script.
pub const DIAGRAM_CSP: &str = include_str!("../page/dist/diagram.csp");
/// The page of the frame that draws an HTML file, its script inside, compressed
/// with gzip.
pub const HTML_FRAME_GZ: &[u8] = include_bytes!("../page/dist/html.html.gz");
/// The content security policy of [`HTML_FRAME_GZ`], which names its script.
pub const HTML_FRAME_CSP: &str = include_str!("../page/dist/html.csp");
/// The page of the frame that draws a PDF, pdf.js inside, compressed with gzip.
pub const PDF_FRAME_GZ: &[u8] = include_bytes!("../page/dist/pdf.html.gz");
/// The content security policy of [`PDF_FRAME_GZ`], which names its script.
pub const PDF_FRAME_CSP: &str = include_str!("../page/dist/pdf.csp");
/// The licence notices of the program and of what is inside it.
pub const NOTICES: &str = include_str!("../page/dist/notices.txt");

pub mod git;
pub mod server;
