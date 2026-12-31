//! The kinds of picture that are served as they are. Pure.

/// A kind of picture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum Image {
    Png,
    Jpeg,
    Gif,
    Webp,
    Avif,
    Ico,
    Svg,
}

impl Image {
    /// The kind a path's extension names, in any case of letters.
    pub(super) fn named(path: &[u8]) -> Option<Self> {
        let name = path.rsplit(|&byte| byte == b'/').next()?;
        let dot = name.iter().rposition(|&byte| byte == b'.')?;
        let kinds: [(&[u8], Self); 8] = [
            (b"png", Self::Png),
            (b"jpg", Self::Jpeg),
            (b"jpeg", Self::Jpeg),
            (b"gif", Self::Gif),
            (b"webp", Self::Webp),
            (b"avif", Self::Avif),
            (b"ico", Self::Ico),
            (b"svg", Self::Svg),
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
            ("a.png", Some(Image::Png)),
            ("d/A.JpEg", Some(Image::Jpeg)),
            ("a.b.jpg", Some(Image::Jpeg)),
            ("a.gif", Some(Image::Gif)),
            ("a.webp", Some(Image::Webp)),
            ("a.avif", Some(Image::Avif)),
            ("a.ico", Some(Image::Ico)),
            ("a.SVG", Some(Image::Svg)),
            ("png", None),
            ("a.png/b", None),
            ("a.png.txt", None),
            ("a.html", None),
            ("a.", None),
        ] {
            assert_eq!(Image::named(path.as_bytes()), kind, "{path}");
        }
    }

    #[test]
    fn content_must_begin_as_its_kind_does() {
        let good: [(Image, &[u8]); 10] = [
            (Image::Png, b"\x89PNG\r\n\x1a\nrest"),
            (Image::Jpeg, b"\xff\xd8\xff\xe0"),
            (Image::Gif, b"GIF87a"),
            (Image::Gif, b"GIF89a"),
            (Image::Webp, b"RIFF\x04\0\0\0WEBP"),
            (Image::Avif, b"\0\0\0\x1cftypavif"),
            (Image::Avif, b"\0\0\0\x1cftypavis"),
            (Image::Ico, b"\0\0\x01\0\x01\0"),
            (Image::Svg, b"<svg/>"),
            (Image::Svg, b"\xef\xbb\xbf \n<!-- a --> <!---->\t<?xml?>"),
        ];
        for (image, bytes) in good {
            assert!(image.begins(bytes), "{image:?} {bytes:?}");
            if image != Image::Svg {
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
            assert!(!Image::Svg.begins(bytes), "{bytes:?}");
        }
    }
}
