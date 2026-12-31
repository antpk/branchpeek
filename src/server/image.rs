//! The kinds of file whose bytes are served as they are: pictures, fonts and
//! PDF. Pure.

use crate::git::MAX_FILE_BYTES;

/// The most bytes of a PDF's side.
pub(super) const MAX_PDF_BYTES: u64 = 20 * 1024 * 1024;

/// A PDF's mark begins within this many first bytes.
const PDF_PROBE: usize = 1024;

/// A kind of file that is served.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Served {
    Png,
    Jpeg,
    Gif,
    Webp,
    Avif,
    Ico,
    Svg,
    Woff,
    Woff2,
    Ttf,
    Otf,
    Pdf,
}

impl Served {
    /// The kind a path's extension names, in any case of letters.
    pub(super) fn named(path: &[u8]) -> Option<Self> {
        let name = path.rsplit(|&byte| byte == b'/').next()?;
        let dot = name.iter().rposition(|&byte| byte == b'.')?;
        let kinds: [(&[u8], Self); 13] = [
            (b"png", Self::Png),
            (b"jpg", Self::Jpeg),
            (b"jpeg", Self::Jpeg),
            (b"gif", Self::Gif),
            (b"webp", Self::Webp),
            (b"avif", Self::Avif),
            (b"ico", Self::Ico),
            (b"svg", Self::Svg),
            (b"woff", Self::Woff),
            (b"woff2", Self::Woff2),
            (b"ttf", Self::Ttf),
            (b"otf", Self::Otf),
            (b"pdf", Self::Pdf),
        ];
        let extension = &name[dot + 1..];
        let found = kinds
            .iter()
            .find(|(known, _)| extension.eq_ignore_ascii_case(known));
        found.map(|&(_, image)| image)
    }

    pub(super) fn content_type(self) -> &'static str {
        match self {
            Self::Png => "image/png",
            Self::Jpeg => "image/jpeg",
            Self::Gif => "image/gif",
            Self::Webp => "image/webp",
            Self::Avif => "image/avif",
            Self::Ico => "image/x-icon",
            Self::Svg => "image/svg+xml",
            Self::Woff => "font/woff",
            Self::Woff2 => "font/woff2",
            Self::Ttf => "font/ttf",
            Self::Otf => "font/otf",
            Self::Pdf => "application/pdf",
        }
    }

    /// The most bytes of one side that are served.
    pub(super) fn limit(self) -> u64 {
        match self {
            Self::Pdf => MAX_PDF_BYTES,
            _ => MAX_FILE_BYTES,
        }
    }

    /// Whether the content begins as this kind does: a name alone is not
    /// believed.
    pub(super) fn begins(self, bytes: &[u8]) -> bool {
        let at = |from: usize, mark: &[u8]| bytes.get(from..).is_some_and(|b| b.starts_with(mark));
        match self {
            Self::Png => at(0, b"\x89PNG\r\n\x1a\n"),
            Self::Jpeg => at(0, b"\xff\xd8\xff"),
            Self::Gif => at(0, b"GIF87a") || at(0, b"GIF89a"),
            Self::Webp => at(0, b"RIFF") && at(8, b"WEBP"),
            Self::Avif => at(4, b"ftyp") && (at(8, b"avif") || at(8, b"avis")),
            Self::Ico => at(0, b"\0\0\x01\0"),
            Self::Svg => markup(bytes),
            Self::Woff => at(0, b"wOFF"),
            Self::Woff2 => at(0, b"wOF2"),
            // Either kind of outline may be under either name.
            Self::Ttf | Self::Otf => at(0, b"\0\x01\0\0") || at(0, b"OTTO") || at(0, b"true"),
            Self::Pdf => bytes[..bytes.len().min(PDF_PROBE)]
                .windows(5)
                .any(|five| five == b"%PDF-"),
        }
    }
}

/// Text whose first thing, after a byte order mark, spaces and comments, is a
/// `<`.
fn markup(bytes: &[u8]) -> bool {
    if bytes.contains(&0) {
        return false;
    }
    let mut rest = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes);
    loop {
        rest = rest.trim_ascii_start();
        let Some(comment) = rest.strip_prefix(b"<!--") else {
            return rest.starts_with(b"<");
        };
        let Some(end) = comment.windows(3).position(|three| three == b"-->") else {
            return false;
        };
        rest = &comment[end + 3..];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_extension_names_the_kind() {
        for (path, kind) in [
            ("a.png", Some(Served::Png)),
            ("d/A.JpEg", Some(Served::Jpeg)),
            ("a.b.jpg", Some(Served::Jpeg)),
            ("a.gif", Some(Served::Gif)),
            ("a.webp", Some(Served::Webp)),
            ("a.avif", Some(Served::Avif)),
            ("a.ico", Some(Served::Ico)),
            ("a.SVG", Some(Served::Svg)),
            ("png", None),
            ("a.png/b", None),
            ("a.png.txt", None),
            ("a.html", None),
            ("a.WOFF", Some(Served::Woff)),
            ("a.woff2", Some(Served::Woff2)),
            ("a.ttf", Some(Served::Ttf)),
            ("d/a.otf", Some(Served::Otf)),
            ("a.PDF", Some(Served::Pdf)),
            ("a.eot", None),
            ("a.", None),
        ] {
            assert_eq!(Served::named(path.as_bytes()), kind, "{path}");
        }
    }

    #[test]
    fn fonts_and_pdf_must_begin_as_their_kinds_do() {
        for (kind, bytes) in [
            (Served::Woff, &b"wOFFrest"[..]),
            (Served::Woff2, b"wOF2rest"),
            (Served::Ttf, b"\0\x01\0\0rest"),
            (Served::Ttf, b"true"),
            (Served::Otf, b"OTTOrest"),
        ] {
            assert!(kind.begins(bytes), "{kind:?}");
            assert!(!kind.begins(b"<svg/>"), "{kind:?}");
        }
        assert!(!Served::Woff.begins(b"wOF2"));
        let pdf = |before: usize| [&vec![b' '; before][..], b"%PDF-1.7"].concat();
        assert!(Served::Pdf.begins(&pdf(0)));
        assert!(Served::Pdf.begins(&pdf(PDF_PROBE - 5)));
        assert!(!Served::Pdf.begins(&pdf(PDF_PROBE - 4)));
        assert!(!Served::Pdf.begins(b"%PDF"));
        assert_eq!(Served::Pdf.limit(), 20 * 1024 * 1024);
        assert_eq!(Served::Woff.limit(), MAX_FILE_BYTES);
    }

    #[test]
    fn content_must_begin_as_its_kind_does() {
        let good: [(Served, &[u8]); 10] = [
            (Served::Png, b"\x89PNG\r\n\x1a\nrest"),
            (Served::Jpeg, b"\xff\xd8\xff\xe0"),
            (Served::Gif, b"GIF87a"),
            (Served::Gif, b"GIF89a"),
            (Served::Webp, b"RIFF\x04\0\0\0WEBP"),
            (Served::Avif, b"\0\0\0\x1cftypavif"),
            (Served::Avif, b"\0\0\0\x1cftypavis"),
            (Served::Ico, b"\0\0\x01\0\x01\0"),
            (Served::Svg, b"<svg/>"),
            (Served::Svg, b"\xef\xbb\xbf \n<!-- a --> <!---->\t<?xml?>"),
        ];
        for (image, bytes) in good {
            assert!(image.begins(bytes), "{image:?} {bytes:?}");
            if image != Served::Svg {
                assert!(!image.begins(b"<!doctype html>"), "{image:?}");
                assert!(!image.begins(&bytes[..2]), "{image:?}");
            }
        }
        for bytes in [
            &b""[..],
            b"text <svg/>",
            b"<svg>\0",
            b"<!-- never ends <svg/>",
            b"<!-- a --> text",
        ] {
            assert!(!Served::Svg.begins(bytes), "{bytes:?}");
        }
    }
}
