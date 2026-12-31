//! Which page an address asks for, and the pages made here. Pure.

use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use super::api::{Text, visible};
use super::entrance::FolderId;
use super::state::{Key, id_hex};
use crate::git::{Named, identify};

/// What a request target asks for.
#[derive(Debug, PartialEq, Eq)]
pub enum Route<'a> {
    Script,
    Style,
    Licences,
    OpenScript,
    /// The script of the page's worker.
    Worker,
    /// The frame that draws a diagram. It holds no secret.
    Diagram,
    /// The frame that draws an HTML file. It holds no secret.
    Html,
    /// The frame that draws a PDF. It holds no secret.
    Pdf,
    /// The entrance: the page that says it is opening, then what its script
    /// asks: where to go, and, after a list, the next click. The number is as
    /// sent.
    Opening,
    Enter,
    Listen(&'a str),
    List,
    /// The folder address without its trailing slash, the folder page, and its
    /// data. The id is as sent.
    Bare(&'a str),
    Page(&'a str),
    Data(&'a str, Data<'a>),
    /// Nothing, or no right key.
    Missing,
}

/// What of a folder's data is asked for. All parts are as sent.
#[derive(Debug, PartialEq, Eq)]
pub enum Data<'a> {
    Facts,
    /// The files, compared with `HEAD` or with the branch of this target.
    List(Option<&'a str>),
    /// One file of a list: the list's number and the file's position in it.
    File(&'a str, &'a str),
    /// The bytes of one side of such a file.
    Bytes(&'a str, &'a str, Side),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Old,
    New,
}

/// The route of a target, and whether the target holds the right key.
pub fn route<'a>(target: &'a str, key: &Key) -> (Route<'a>, bool) {
    let path = target.split_once('?').map_or(target, |(path, _)| path);
    let open = match path {
        "/main.js" => Some(Route::Script),
        "/style.css" => Some(Route::Style),
        "/licenses.txt" => Some(Route::Licences),
        "/open.js" => Some(Route::OpenScript),
        "/lex-worker.js" => Some(Route::Worker),
        "/diagram" => Some(Route::Diagram),
        "/html" => Some(Route::Html),
        "/pdf" => Some(Route::Pdf),
        _ => None,
    };
    if let Some(route) = open {
        return (route, false);
    }
    let after_slash = path.strip_prefix('/').unwrap_or(path);
    let (candidate, rest) = match after_slash.split_once('/') {
        Some((candidate, rest)) => (candidate, Some(rest)),
        None => (after_slash, None),
    };
    if !key.matches(candidate.as_bytes()) {
        return (Route::Missing, false);
    }
    let route = match rest {
        Some("") => Route::List,
        Some("open") => Route::Opening,
        Some("enter") => Route::Enter,
        Some(rest) if rest.starts_with("listen/") => Route::Listen(&rest[7..]),
        Some(rest) => match rest.strip_prefix("f/").map(|f| f.split_once('/')) {
            Some(Some((id, ""))) => Route::Page(id),
            Some(Some((id, data))) => match self::data(data) {
                Some(data) => Route::Data(id, data),
                None => Route::Missing,
            },
            Some(None) => Route::Bare(&rest[2..]),
            _ => Route::Missing,
        },
        None => Route::Missing,
    };
    (route, true)
}

fn data(rest: &str) -> Option<Data<'_>> {
    let parts: Vec<&str> = rest.split('/').collect();
    match parts[..] {
        ["facts"] => Some(Data::Facts),
        ["list"] => Some(Data::List(None)),
        ["list", target] => Some(Data::List(Some(target))),
        ["file", list, file] => Some(Data::File(list, file)),
        ["bytes", list, file, "old"] => Some(Data::Bytes(list, file, Side::Old)),
        ["bytes", list, file, "new"] => Some(Data::Bytes(list, file, Side::New)),
        _ => None,
    }
}

/// The id written as [`id_hex`] writes it, and only so.
pub fn parse_id(text: &str) -> Option<FolderId> {
    let id = FolderId::from_str_radix(text, 16).ok()?;
    (id_hex(id) == text).then_some(id)
}

/// The path of one folder's own address.
pub fn folder_address(key: &Key, id: FolderId) -> String {
    format!("/{}/f/{}/", key.as_str(), id_hex(id))
}

/// One open folder, as a list shows it.
struct Entry {
    url: String,
    named: Option<Named>,
    path: String,
    clicked: bool,
}

/// The open folders, the `clicked` ones first in their order. It reads their
/// repositories' files, so call it without holding the state.
fn entries(key: &Key, open: &[(FolderId, PathBuf)], clicked: &[FolderId]) -> Vec<Entry> {
    let mut others: Vec<(&Path, FolderId)> = open
        .iter()
        .filter(|(id, _)| !clicked.contains(id))
        .map(|(id, path)| (path.as_path(), *id))
        .collect();
    others.sort();
    let top = clicked.iter().filter_map(|&id| {
        let (_, path) = open.iter().find(|(open, _)| *open == id)?;
        Some((path.as_path(), id, true))
    });
    top.chain(others.into_iter().map(|(path, id)| (path, id, false)))
        .map(|(path, id, clicked)| Entry {
            url: folder_address(key, id),
            named: identify(path),
            path: visible(path.as_os_str().as_bytes()),
            clicked,
        })
        .collect()
}

/// A whole page with our style sheet. `head` and `body` are ready HTML.
fn document(title: &str, head: &str, body: &str) -> String {
    format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
         <title>{title}</title>\n<link rel=\"stylesheet\" href=\"/style.css\">\n{head}</head>\n\
         <body class=\"plain\">\n{body}</body>\n</html>\n"
    )
}

/// The page at the entrance, the same for everyone: its script does the rest.
pub fn opening() -> String {
    document(
        "Branchpeek: opening",
        "<script type=\"module\" src=\"/open.js\"></script>\n",
        "<p id=\"opening\" role=\"status\">Opening\u{2026}</p>\n",
    )
}

/// The list of open folders as a page. Call it without holding the state.
pub fn list(key: &Key, open: &[(FolderId, PathBuf)]) -> String {
    let items: String = entries(key, open, &[])
        .into_iter()
        .map(|entry| {
            let path = escape_html(&entry.path);
            let text = match entry.named {
                Some(named) => {
                    let repository = visible(named.repository.as_bytes());
                    let branch = visible(named.branch.as_bytes());
                    format!(
                        "<span class=\"folder-name\">{}</span><span class=\"folder-path\">{path}</span>",
                        escape_html(&format!("{repository} \u{b7} {branch}"))
                    )
                }
                None => format!("<span class=\"folder-name\">{path}</span>"),
            };
            format!("<li><a href=\"{}\">{text}</a></li>\n", entry.url)
        })
        .collect();
    let content = if items.is_empty() {
        "<p>No folder is open. Run <code>branchpeek</code> in one, then reload.</p>\n".to_owned()
    } else {
        format!("<ul class=\"folders\">\n{items}</ul>\n")
    };
    document(
        "Branchpeek: open folders",
        "",
        &format!("<h1>Open folders</h1>\n{content}"),
    )
}

/// The list for the entrance's script, the `clicked` folders first. `since` is
/// what the script listens from. Call it without holding the state.
pub fn list_json(
    key: &Key,
    open: &[(FolderId, PathBuf)],
    clicked: &[FolderId],
    since: u64,
) -> String {
    let text = |text: &[u8]| Text(text).to_string();
    let items: Vec<String> = entries(key, open, clicked)
        .into_iter()
        .map(|entry| {
            let (repository, branch) = entry
                .named
                .map(|named| (named.repository, named.branch))
                .unwrap_or_default();
            format!(
                "{{\"url\":{},\"repository\":{},\"branch\":{},\"path\":{},\"clicked\":{}}}",
                text(entry.url.as_bytes()),
                text(visible(repository.as_bytes()).as_bytes()),
                text(visible(branch.as_bytes()).as_bytes()),
                text(entry.path.as_bytes()),
                entry.clicked,
            )
        })
        .collect();
    format!("{{\"list\":[{}],\"since\":{since}}}", items.join(","))
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

#[cfg(test)]
mod tests {
    use std::fs;

    use super::super::state::{Folders, StateDir};
    use super::*;

    /// A temporary folder with a state folder and its key, removed when dropped.
    struct Temp(std::path::PathBuf, Key);

    impl Temp {
        fn new(name: &str) -> Self {
            let path = std::env::temp_dir().join(format!("bp-pages-{name}-{}", std::process::id()));
            let key = StateDir::prepare(path.join("s")).unwrap().key().unwrap();
            Self(fs::canonicalize(path).unwrap(), key)
        }
    }

    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn routes_need_the_key_except_the_page_files() {
        let temp = Temp::new("route");
        let key = &temp.1;
        let k = key.as_str();
        assert_eq!(route("/main.js?v=1", key), (Route::Script, false));
        assert_eq!(route("/style.css", key), (Route::Style, false));
        assert_eq!(route("/licenses.txt", key), (Route::Licences, false));
        assert_eq!(route("/open.js", key), (Route::OpenScript, false));
        assert_eq!(route("/lex-worker.js", key), (Route::Worker, false));
        assert_eq!(route("/diagram", key), (Route::Diagram, false));
        assert_eq!(route("/html", key), (Route::Html, false));
        assert_eq!(route("/pdf", key), (Route::Pdf, false));
        for (rest, expected) in [
            ("/", Route::List),
            ("/?a=/b", Route::List),
            ("/open", Route::Opening),
            ("/open?x", Route::Opening),
            ("/enter", Route::Enter),
            ("/listen/12", Route::Listen("12")),
            ("/listen", Route::Missing),
            ("/f/ab", Route::Bare("ab")),
            ("/f/ab/", Route::Page("ab")),
            ("/f/ab/facts?x", Route::Data("ab", Data::Facts)),
            ("/f/ab/list", Route::Data("ab", Data::List(None))),
            ("/f/ab/list/6d", Route::Data("ab", Data::List(Some("6d")))),
            ("/f/ab/file/1/2", Route::Data("ab", Data::File("1", "2"))),
            ("/f/ab/file/1", Route::Missing),
            (
                "/f/ab/bytes/1/2/old",
                Route::Data("ab", Data::Bytes("1", "2", Side::Old)),
            ),
            (
                "/f/ab/bytes/1/2/new",
                Route::Data("ab", Data::Bytes("1", "2", Side::New)),
            ),
            ("/f/ab/bytes/1/2", Route::Missing),
            ("/f/ab/bytes/1/2/both", Route::Missing),
            ("/f/ab/bytes/1/2/new/", Route::Missing),
            ("/f/ab/list/6d/x", Route::Missing),
            ("", Route::Missing),
            ("/open/", Route::Missing),
            ("/f", Route::Missing),
            ("/f/ab/other", Route::Missing),
            ("/f/ab/facts/", Route::Missing),
        ] {
            let target = format!("/{k}{rest}");
            assert_eq!(route(&target, key), (expected, true), "{rest}");
        }
        for target in [
            "/",
            "/open",
            "/x/open",
            "/x/enter",
            "//open",
            "/main.js/",
            "/diagram/",
            "/html/",
            "/pdf/",
        ] {
            assert_eq!(route(target, key), (Route::Missing, false), "{target}");
        }
    }

    #[test]
    fn ids_are_read_only_as_written() {
        assert_eq!(parse_id(&id_hex(0xab)), Some(0xab));
        for text in ["ab", "", &id_hex(0xab).to_uppercase(), &"g".repeat(32)] {
            assert_eq!(parse_id(text), None, "{text}");
        }
    }

    #[test]
    fn both_lists_show_what_could_disguise_a_name() {
        let temp = Temp::new("disguise");
        let key = &temp.1;
        let folder = temp.0.join("a\u{202e}b");
        fs::create_dir_all(folder.join(".git")).unwrap();
        fs::write(folder.join(".git/HEAD"), "ref: refs/heads/c\u{2066}d\n").unwrap();
        let mut folders = Folders::default();
        let id = folders.open(&folder).unwrap();
        let open = [(id, folder)];
        let page = list(key, &open);
        assert!(
            page.contains("a\\u{202e}b \u{b7} c\\u{2066}d</span>"),
            "{page}"
        );
        let json = list_json(key, &open, &[], 0);
        assert!(
            json.contains(r#""repository":"a\\u{202e}b","branch":"c\\u{2066}d""#),
            "{json}"
        );
        for shown in [page, json] {
            assert!(!shown.contains(['\u{202e}', '\u{2066}']), "{shown}");
        }
    }

    #[test]
    fn the_list_escapes_paths_and_puts_clicks_on_top() {
        let temp = Temp::new("list");
        let key = &temp.1;
        let mut folders = Folders::default();
        assert!(list(key, &[]).contains("No folder is open"));

        for name in ["a<&\"'>", "b", "c"] {
            fs::create_dir(temp.0.join(name)).unwrap();
        }
        let a = folders.open(&temp.0.join("a<&\"'>")).unwrap();
        let b = folders.open(&temp.0.join("b")).unwrap();
        let c = folders.open(&temp.0.join("c")).unwrap();
        let git = temp.0.join("c/.git");
        fs::create_dir(&git).unwrap();
        fs::write(git.join("HEAD"), "ref: refs/heads/<i>&\n").unwrap();
        let open: Vec<_> = folders
            .iter()
            .map(|(id, path)| (id, path.to_owned()))
            .collect();
        let page = list(key, &open);
        assert!(page.contains("<span class=\"folder-name\">c \u{b7} &lt;i&gt;&amp;</span>"));
        assert_eq!(page.matches("<li>").count(), 3);
        assert!(page.contains("/a&lt;&amp;&quot;&#39;&gt;</span></a>"));

        let json = list_json(key, &open, &[c, b], 7);
        let at = |id| json.find(&folder_address(key, id)).unwrap();
        assert!(at(c) < at(b) && at(b) < at(a));
        assert!(
            json.contains("\"repository\":\"c\",\"branch\":\"\\u003ci>&\""),
            "{json}"
        );
        assert!(json.contains("a\\u003c&\\\"'>\""), "{json}");
        assert_eq!(json.matches("\"clicked\":true").count(), 2);
        assert!(json.ends_with("\"since\":7}"));
        assert!(page.contains("<title>"));
    }
}
