//! Which page an address asks for, and the pages made here. Pure.

use std::os::unix::ffi::OsStrExt;
use std::path::{Path, PathBuf};

use super::entrance::FolderId;
use super::state::{Key, id_hex};
use crate::git::identify;

/// What a request target asks for.
#[derive(Debug, PartialEq, Eq)]
pub enum Route<'a> {
    Script,
    Style,
    Licences,
    Entrance,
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
}

/// The route of a target, and whether the target holds the right key.
pub fn route<'a>(target: &'a str, key: &Key) -> (Route<'a>, bool) {
    let path = target.split_once('?').map_or(target, |(path, _)| path);
    let open = match path {
        "/main.js" => Some(Route::Script),
        "/style.css" => Some(Route::Style),
        "/licenses.txt" => Some(Route::Licences),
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
        Some("open") => Route::Entrance,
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

/// The list of open folders, the `clicked` ones first in their order. It reads
/// their repositories' files, so call it without holding the state.
pub fn list(key: &Key, open: &[(FolderId, PathBuf)], clicked: &[FolderId]) -> String {
    let mut others: Vec<(&Path, FolderId)> = open
        .iter()
        .filter(|(id, _)| !clicked.contains(id))
        .map(|(id, path)| (path.as_path(), *id))
        .collect();
    others.sort();
    let top = clicked.iter().filter_map(|&id| {
        let (_, path) = open.iter().find(|(open, _)| *open == id)?;
        Some((path.as_path(), id, " (just clicked)"))
    });
    let items: String = top
        .chain(others.into_iter().map(|(path, id)| (path, id, "")))
        .map(|(path, id, note)| {
            let named = identify(path).map_or_else(String::new, |named| {
                let repository = named.repository.to_string_lossy();
                let branch = named.branch.to_string_lossy();
                format!(" — {}", escape_html(&format!("{repository} · {branch}")))
            });
            format!(
                "<li><a href=\"{}\">{}</a>{named}{note}</li>\n",
                folder_address(key, id),
                escape_html(&shown(path))
            )
        })
        .collect();
    let content = if items.is_empty() {
        "<p>No folder is open. Run <code>branchpeek</code> in one, then reload.</p>\n".to_owned()
    } else {
        format!("<ul>\n{items}</ul>\n")
    };
    format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n\
         <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n\
         <title>Branchpeek: open folders</title>\n</head>\n<body>\n\
         <h1>Open folders</h1>\n{content}</body>\n</html>\n"
    )
}

/// A path as text; bytes that are not UTF-8 are replaced.
fn shown(path: &Path) -> String {
    String::from_utf8_lossy(path.as_os_str().as_bytes()).into_owned()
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
        for (rest, expected) in [
            ("/", Route::List),
            ("/?a=/b", Route::List),
            ("/open", Route::Entrance),
            ("/open?x", Route::Entrance),
            ("/f/ab", Route::Bare("ab")),
            ("/f/ab/", Route::Page("ab")),
            ("/f/ab/facts?x", Route::Data("ab", Data::Facts)),
            ("/f/ab/list", Route::Data("ab", Data::List(None))),
            ("/f/ab/list/6d", Route::Data("ab", Data::List(Some("6d")))),
            ("/f/ab/file/1/2", Route::Data("ab", Data::File("1", "2"))),
            ("/f/ab/file/1", Route::Missing),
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
        for target in ["/", "/open", "/x/open", "//open", "/main.js/"] {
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
    fn the_list_escapes_paths_and_puts_clicks_on_top() {
        let temp = Temp::new("list");
        let key = &temp.1;
        let mut folders = Folders::default();
        assert!(list(key, &[], &[]).contains("No folder is open"));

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
        let page = list(key, &open, &[c, b]);
        assert!(page.contains("/c</a> — c · &lt;i&gt;&amp; (just clicked)</li>"));
        let at = |id| page.find(&folder_address(key, id)).unwrap();
        assert!(at(c) < at(b) && at(b) < at(a));
        assert_eq!(page.matches("<li>").count(), 3);
        assert!(page.contains("/a&lt;&amp;&quot;&#39;&gt;</a>"));
        assert!(page.contains("<title>"));
    }
}
