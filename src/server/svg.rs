//! Whether drawing an SVG would take the browser too long. Pure.
//!
//! A `use`, a pattern, a mask, a clip path or a marker draws other elements
//! again, so a few lines can stand for billions of shapes and stop the page.
//! The count here errs upwards: each element is one, plus everything it draws
//! again. Linear in the size of the file, and nothing recurses.
//!
//! What the count does not model is refused, not guessed at. Only a pattern, a
//! mask, a clip path or a marker is drawn again by CSS, so in a file without
//! one its CSS is only kept from fetching another drawing.

use std::collections::{HashMap, HashSet};

/// The most elements a drawing may expand to.
const LIMIT: u64 = 200_000;
/// What applying a mask costs over its content: the browser draws it apart and
/// lays it on, which takes as long as many shapes.
const MASK: u64 = 20;
/// The most references one file may make.
const REFERENCES: usize = 400_000;
/// A count that is over every limit. Sums and products stop here.
const HUGE: u64 = 1 << 40;

/// How a reference draws its target again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum Kind {
    /// The target's content in this element's place: `use`, a pattern's `href`.
    Copy,
    /// Once for the element: masks and clip paths.
    Once,
    /// Once for each shape that inherits it: fills and strokes.
    Shape,
    /// Once for each corner: markers.
    Vertex,
}

#[derive(Default)]
struct Element<'a> {
    name: &'a [u8],
    id: Option<Vec<u8>>,
    classes: Vec<Vec<u8>>,
    /// The number of the first element after this one's content.
    end: usize,
    children: Vec<usize>,
    refs: Vec<(Kind, Vec<u8>)>,
    shapes: u64,
    vertices: u64,
    /// For an animation: what it changes, and to what.
    animates: Vec<u8>,
    values: Vec<u8>,
}

/// What a rule of a style sheet is found by: the last part of its selector,
/// by one of its names only, so more elements match than would.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum Key {
    All,
    Name(Vec<u8>),
    Class(Vec<u8>),
    Id(Vec<u8>),
}

type Rules = HashMap<Key, HashSet<(Kind, Vec<u8>)>>;

/// Whether the drawing is small enough to show.
pub(super) fn drawable(bytes: &[u8]) -> bool {
    counted(bytes).is_some_and(|count| count <= LIMIT)
}

/// What the drawing expands to. `None` when it holds what is not modelled.
fn counted(bytes: &[u8]) -> Option<u64> {
    let strict = repeats(bytes);
    let (elements, sheets) = scan(bytes, strict)?;
    let rules = style_rules(&sheets, strict)?;
    // A shape that changes may gain corners, and a marker is drawn at each.
    let marked = |(kind, _): &(Kind, Vec<u8>)| *kind == Kind::Vertex;
    if elements.iter().any(morphs)
        && (elements.iter().any(|e| e.refs.iter().any(marked))
            || rules.values().any(|those| those.iter().any(marked)))
    {
        return None;
    }
    Some(total(&elements, &links(&elements, &rules)?))
}

/// Whether a tag, even one in a comment, names what a reference draws again.
fn repeats(bytes: &[u8]) -> bool {
    bytes.split(|&b| b == b'<').any(|tag| {
        let name = tag.split(|&b| b.is_ascii_whitespace() || matches!(b, b'/' | b'>'));
        let name = name.into_iter().next().unwrap_or_default();
        matches!(local(name), b"pattern" | b"mask" | b"clipPath" | b"marker")
    })
}

/// Whether CSS fetches no drawing of its own, however its letters are escaped.
fn fetches_no_drawing(css: &[u8]) -> bool {
    let css = unescaped(css);
    !has(&css, b"@import")
        && !has(&css, b"image-set(")
        && (0..css.len())
            .filter(|&at| begins(&css[at..], b"url("))
            .all(|at| {
                let address = css[at + 4..].trim_ascii_start();
                let quoted = matches!(address.first(), Some(b'"' | b'\''));
                inline_allowed(&address[usize::from(quoted)..])
            })
}

fn animation(element: &Element) -> bool {
    element.name == b"set" || element.name.starts_with(b"animate")
}

fn morphs(element: &Element) -> bool {
    animation(element) && matches!(element.animates.as_slice(), b"d" | b"points")
}

/// Whether an animation leaves alone what is drawn again.
fn animates_plainly(element: &Element) -> bool {
    let name = local(element.animates.trim_ascii());
    let values = &element.values;
    !animation(element)
        || !(matches!(name, b"href" | b"class" | b"style")
            || kind_of(name).is_some()
                && (has(values, b"url(") || has(values, b"inherit") || values.contains(&b'\\')))
}

fn has(bytes: &[u8], mark: &[u8]) -> bool {
    bytes
        .windows(mark.len())
        .any(|w| w.eq_ignore_ascii_case(mark))
}

fn begins(bytes: &[u8], mark: &[u8]) -> bool {
    bytes
        .get(..mark.len())
        .is_some_and(|b| b.eq_ignore_ascii_case(mark))
}

/// Whether an address is no drawing of its own, which would not be counted:
/// of the `data:` addresses only pictures of points and fonts.
fn inline_allowed(address: &[u8]) -> bool {
    let mut kept = address
        .iter()
        .copied()
        .skip_while(|&b| b <= b' ')
        .filter(|b| !matches!(b, b'\t' | b'\n' | b'\r' | 0x0c));
    let start: Vec<u8> = kept.by_ref().take(64).collect();
    if !begins(&start, b"data:") {
        return true;
    }
    let kind = start[5..].trim_ascii_start();
    [
        &b"image/png"[..],
        b"image/jpeg",
        b"image/jpg",
        b"image/gif",
        b"image/webp",
        b"font/",
        b"application/font",
        b"application/x-font",
        b"application/octet-stream",
    ]
    .iter()
    .any(|allowed| begins(kind, allowed))
}

fn find(bytes: &[u8], mark: &[u8]) -> Option<usize> {
    let first = *mark.first()?;
    let mut from = 0;
    loop {
        from += bytes.get(from..)?.iter().position(|&b| b == first)?;
        if bytes[from..].starts_with(mark) {
            return Some(from);
        }
        from += 1;
    }
}

/// What came before `mark`, and what follows it. `None` without one.
fn until<'a>(bytes: &'a [u8], mark: &[u8]) -> Option<(&'a [u8], &'a [u8])> {
    let at = find(bytes, mark)?;
    Some((&bytes[..at], &bytes[at + mark.len()..]))
}

/// The elements in the order they begin, and the text of each style sheet.
/// `None` when there are more elements than may be drawn, when something does
/// not end, or for what is not modelled.
fn scan(bytes: &[u8], strict: bool) -> Option<(Vec<Element<'_>>, Vec<Vec<u8>>)> {
    let mut elements: Vec<Element> = Vec::new();
    let mut open: Vec<usize> = Vec::new();
    let mut sheets: Vec<Vec<u8>> = Vec::new();
    let mut rest = bytes;
    // Text after the last tag is in no element that has ended.
    while let Some((text, after)) = until(rest, b"<") {
        let styling = open.last().is_some_and(|&e| elements[e].name == b"style");
        if styling {
            sheets.last_mut()?.extend(decoded(text)?);
        }
        rest = after;
        if let Some(comment) = rest.strip_prefix(b"!--") {
            rest = until(comment, b"-->")?.1;
        } else if let Some(data) = rest.strip_prefix(b"![CDATA[") {
            let (data, after) = until(data, b"]]>")?;
            if styling {
                sheets.last_mut()?.extend_from_slice(data);
            }
            rest = after;
        } else if let Some(instruction) = rest.strip_prefix(b"?") {
            let (instruction, after) = until(instruction, b"?>")?;
            if !instruction_allowed(instruction) {
                return None;
            }
            rest = after;
        } else if let Some(doctype) = rest.strip_prefix(b"!DOCTYPE") {
            rest = after_doctype(doctype)?;
        } else if rest.starts_with(b"!") {
            return None;
        } else if rest.starts_with(b"/") {
            if let Some(element) = open.pop() {
                elements[element].end = elements.len();
            }
            rest = until(rest, b">")?.1;
        } else {
            let (element, closed, after) = tag(rest, strict)?;
            rest = after;
            let number = elements.len();
            // An element inside a style sheet would cut its text in two, and
            // what an HTML `template` holds has ids no reference finds.
            if number as u64 >= LIMIT
                || styling
                || element.name == b"template"
                || !animates_plainly(&element)
            {
                return None;
            }
            if element.name == b"style" && !closed {
                sheets.push(Vec::new());
            }
            if let Some(&parent) = open.last() {
                elements[parent].children.push(number);
            }
            elements.push(element);
            if closed {
                elements[number].end = number + 1;
            } else {
                open.push(number);
            }
        }
    }
    for element in open {
        elements[element].end = elements.len();
    }
    Some((elements, sheets))
}

/// Not a style sheet from elsewhere, and not an encoding in which the bytes
/// read here stand for other characters.
fn instruction_allowed(instruction: &[u8]) -> bool {
    if begins(instruction, b"xml-stylesheet") {
        return false;
    }
    let declaration =
        begins(instruction, b"xml") && instruction.get(3).is_some_and(u8::is_ascii_whitespace);
    let Some((_, after)) = until(instruction, b"encoding").filter(|_| declaration) else {
        return true;
    };
    let Some(value) = after.trim_ascii_start().strip_prefix(b"=") else {
        return false;
    };
    let value = value.trim_ascii_start();
    let name = value.get(1..).unwrap_or_default();
    let name = name.split(|&b| b == b'"' || b == b'\'').next();
    [&b"utf-8"[..], b"us-ascii", b"iso-8859-1", b"windows-1252"]
        .iter()
        .any(|known| name.is_some_and(|n| n.eq_ignore_ascii_case(known)))
}

/// What follows a document type. Its quoted names may hold `>`; one that
/// declares anything of its own is refused.
fn after_doctype(mut rest: &[u8]) -> Option<&[u8]> {
    loop {
        let at = rest
            .iter()
            .position(|b| matches!(b, b'"' | b'\'' | b'[' | b'>'))?;
        let mark = rest[at];
        rest = &rest[at + 1..];
        match mark {
            b'>' => return Some(rest),
            b'[' => return None,
            quote => rest = until(rest, &[quote])?.1,
        }
    }
}

/// The name without its namespace prefix.
fn local(name: &[u8]) -> &[u8] {
    name.rsplit(|&b| b == b':').next().unwrap_or(name)
}

/// A start tag from after its `<`: the element, whether it ends itself, and
/// what follows.
fn tag(bytes: &[u8], strict: bool) -> Option<(Element<'_>, bool, &[u8])> {
    let ends = |b: &u8| b.is_ascii_whitespace() || matches!(b, b'/' | b'>' | b'=');
    let word = |from: &[u8]| from.iter().position(ends).unwrap_or(from.len());
    let length = word(bytes);
    let mut element = Element {
        name: local(&bytes[..length]),
        ..Element::default()
    };
    let shape = matches!(
        element.name,
        b"path" | b"rect" | b"circle" | b"ellipse" | b"line" | b"polyline" | b"polygon" | b"text"
    );
    element.shapes = u64::from(shape);
    element.vertices = match element.name {
        b"line" => 2,
        b"rect" | b"circle" | b"ellipse" => 5,
        _ => u64::from(shape),
    };
    let mut rest = &bytes[length..];
    loop {
        rest = rest.trim_ascii_start();
        match rest.first() {
            None => return None,
            Some(b'>') => return Some((element, false, &rest[1..])),
            Some(b'/') if rest.starts_with(b"/>") => return Some((element, true, &rest[2..])),
            Some(b'/' | b'=') => {
                rest = &rest[1..];
                continue;
            }
            Some(_) => {}
        }
        let length = word(rest);
        let name = &rest[..length];
        rest = rest[length..].trim_ascii_start();
        let Some(value) = rest.strip_prefix(b"=") else {
            continue;
        };
        let value = value.trim_ascii_start();
        let Some((&quote @ (b'"' | b'\''), value)) = value.split_first() else {
            rest = value;
            continue;
        };
        let (value, after) = until(value, &[quote])?;
        rest = after;
        // XML reads a line's end or a tab written in a value as a space.
        let value: Vec<u8> = value
            .iter()
            .map(|&b| if b.is_ascii_whitespace() { b' ' } else { b })
            .collect();
        attribute(&mut element, name, &decoded(&value)?, strict)?;
    }
}

fn attribute(element: &mut Element, name: &[u8], value: &[u8], strict: bool) -> Option<()> {
    if !inline_allowed(value) || local(name) == b"srcset" {
        return None;
    }
    // A name in another namespace must not stand in for these.
    match name {
        // Not `xml:id`: Chromium does not find an element by it.
        b"id" => element.id = Some(value.to_vec()),
        b"class" => {
            let mut classes: Vec<_> = words(value).map(<[u8]>::to_vec).collect();
            classes.sort_unstable();
            classes.dedup();
            element.classes = classes;
        }
        b"attributeName" => element.animates = value.trim_ascii().to_vec(),
        b"to" | b"from" | b"by" | b"values" => {
            element.values.extend_from_slice(value);
            element.values.push(b';');
        }
        _ => match local(name) {
            b"href" if matches!(element.name, b"use" | b"pattern") => {
                if let Some(id) = fragment(value)? {
                    element.refs.push((Kind::Copy, id));
                }
            }
            // It draws an element again inside a filter, which is not followed.
            b"href" if element.name == b"feImage" && value.contains(&b'#') => return None,
            b"d" | b"points" => element.vertices = element.vertices.max(corners(value)),
            property if !strict && (property == b"style" || kind_of(property).is_some()) => {
                return fetches_no_drawing(value).then_some(());
            }
            b"style" => {
                if !plain(value) {
                    return None;
                }
                for (statement, _) in statements(&uncommented(value)) {
                    references(statement, &mut element.refs)?;
                }
            }
            property if kind_of(property).is_some() => {
                if !plain(value) {
                    return None;
                }
                declaration(property, &uncommented(value), &mut element.refs)?;
            }
            _ => {}
        },
    }
    Some(())
}

fn words(value: &[u8]) -> impl Iterator<Item = &[u8]> {
    value
        .split(u8::is_ascii_whitespace)
        .filter(|word| !word.is_empty())
}

/// At least as many as the corners of a path or of a list of points.
fn corners(value: &[u8]) -> u64 {
    let (mut numbers, mut commands, mut inside) = (0_u64, 0_u64, false);
    for &b in value {
        let digit = b.is_ascii_digit() || b == b'.';
        // A sign or a second point may begin the next number unseparated:
        // counting a command's letters as well makes up for it.
        numbers += u64::from((digit && !inside) || b == b'-');
        commands += u64::from(b.is_ascii_alphabetic() && !matches!(b, b'e' | b'E'));
        inside = digit;
    }
    commands.max(numbers / 2 + 1)
}

/// Character references and the five named entities, as XML reads them. `None`
/// for any other: some document types give a browser many more.
fn decoded(value: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(value.len());
    let mut rest = value;
    while let Some(&first) = rest.first() {
        rest = &rest[1..];
        if first == b'&' {
            let (c, at) = reference(rest)?;
            out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
            rest = &rest[at + 1..];
        } else {
            out.push(first);
        }
    }
    Some(out)
}

/// The character a reference names, from after its `&`, and where its `;` is.
fn reference(rest: &[u8]) -> Option<(char, usize)> {
    // A number may have any count of leading zeros, so they are passed over.
    let prefix = match rest {
        [b'#', b'x', ..] => 2,
        [b'#', ..] => 1,
        _ => 0,
    };
    let zeros = match prefix {
        0 => 0,
        _ => rest[prefix..].iter().take_while(|&&b| b == b'0').count(),
    };
    let from = prefix + zeros;
    let at = from + rest[from..].iter().take(12).position(|&b| b == b';')?;
    Some((character(&rest[..at])?, at))
}

fn character(name: &[u8]) -> Option<char> {
    Some(match name {
        b"amp" => '&',
        b"lt" => '<',
        b"gt" => '>',
        b"quot" => '"',
        b"apos" => '\'',
        _ => {
            let number = name.strip_prefix(b"#")?;
            let (digits, radix) = match number.strip_prefix(b"x") {
                Some(hex) => (hex, 16),
                None => (number, 10),
            };
            let digits = std::str::from_utf8(digits).ok()?;
            char::from_u32(u32::from_str_radix(digits, radix).ok()?)?
        }
    })
}

/// The id a reference within the file names. `None` for one that a browser
/// might read as another id than the bytes here.
fn fragment(address: &[u8]) -> Option<Option<Vec<u8>>> {
    let kept: Vec<u8> = address
        .iter()
        .copied()
        .filter(|b| !matches!(b, b'\t' | b'\n' | b'\r'))
        .collect();
    let Some(id) = kept.trim_ascii().strip_prefix(b"#") else {
        return Some(None);
    };
    let known = |&b: &u8| b.is_ascii_alphanumeric() || !b.is_ascii() || b"_-.:".contains(&b);
    id.iter().all(known).then(|| Some(id.to_vec()))
}

/// The ids of the `url(#...)` in a value.
fn urls(value: &[u8]) -> Option<Vec<Vec<u8>>> {
    let mut found = Vec::new();
    let mut rest = value;
    while let Some(at) = rest
        .windows(4)
        .position(|w| w.eq_ignore_ascii_case(b"url("))
    {
        let inside = rest[at + 4..].trim_ascii_start();
        let (inside, close) = match inside.first() {
            Some(&quote @ (b'"' | b'\'')) => (&inside[1..], quote),
            _ => (inside, b')'),
        };
        let (address, after) = until(inside, &[close])?;
        if !inline_allowed(address) {
            return None;
        }
        found.extend(fragment(address)?);
        rest = after;
    }
    Some(found)
}

/// Whether CSS holds only what is read here: no escapes, nothing fetched in
/// other ways, and no `url(` without quotes that hides a comment or a string.
fn plain(css: &[u8]) -> bool {
    if css.contains(&b'\\') || has(css, b"@import") || has(css, b"image-set(") {
        return false;
    }
    (0..css.len())
        .filter(|&at| begins(&css[at..], b"url("))
        .all(|at| {
            let inside = css[at + 4..].trim_ascii_start();
            matches!(inside.first(), Some(b'"' | b'\''))
                || until(inside, b")").is_some_and(|(address, _)| {
                    find(address, b"/*").is_none() && !address.iter().any(|b| b"\"'{}".contains(b))
                })
        })
}

/// CSS with its backslash escapes read.
fn unescaped(css: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(css.len());
    let mut rest = css;
    while let Some(&first) = rest.first() {
        rest = &rest[1..];
        if first != b'\\' {
            out.push(first);
            continue;
        }
        let hex = rest.iter().take(6).take_while(|b| b.is_ascii_hexdigit());
        let hex = hex.count();
        if hex == 0 {
            continue;
        }
        let digits = std::str::from_utf8(&rest[..hex]).unwrap_or_default();
        let c = u32::from_str_radix(digits, 16)
            .ok()
            .and_then(char::from_u32);
        out.extend_from_slice(c.unwrap_or('\u{fffd}').encode_utf8(&mut [0; 4]).as_bytes());
        rest = &rest[hex..];
        // One space ends the escape, and a line's end counts as one.
        if rest.starts_with(b"\r\n") {
            rest = &rest[2..];
        } else if rest.first().is_some_and(u8::is_ascii_whitespace) {
            rest = &rest[1..];
        }
    }
    out
}

fn kind_of(property: &[u8]) -> Option<Kind> {
    let property = property.to_ascii_lowercase();
    let property = property.strip_prefix(b"-webkit-").unwrap_or(&property);
    match property {
        b"fill" | b"stroke" => Some(Kind::Shape),
        b"mask" | b"mask-image" | b"clip-path" => Some(Kind::Once),
        b"marker" | b"marker-mid" => Some(Kind::Vertex),
        b"marker-start" | b"marker-end" => Some(Kind::Shape),
        _ => None,
    }
}

/// The references one property and its value make.
fn declaration(property: &[u8], value: &[u8], into: &mut Vec<(Kind, Vec<u8>)>) -> Option<()> {
    let property = property.trim_ascii().to_ascii_lowercase();
    // A custom property, its first value or a CSS function's result would
    // carry a reference to where `var()` puts it, which is not followed.
    if property.starts_with(b"--") || matches!(&property[..], b"initial-value" | b"result") {
        return (!has(value, b"url(")).then_some(());
    }
    let found = urls(value)?;
    let kind = kind_of(&property);
    // These hand on a reference from an element to what it holds or marks.
    if (kind.is_some() || property == b"all") && (has(value, b"inherit") || has(value, b"context-"))
    {
        return None;
    }
    if let Some(kind) = kind {
        into.extend(found.into_iter().map(|id| (kind, id)));
    }
    Some(())
}

/// The references one `property: value` of a style sheet or attribute makes.
fn references(statement: &[u8], into: &mut Vec<(Kind, Vec<u8>)>) -> Option<()> {
    let (property, value) = until(statement, b":").unwrap_or((statement, &[]));
    // `d` changes the corners of a shape.
    if property.trim_ascii().eq_ignore_ascii_case(b"d") {
        return None;
    }
    declaration(property, value, into)
}

fn line_end(byte: u8) -> bool {
    matches!(byte, b'\n' | b'\r' | 0x0c)
}

/// CSS with a space for each comment. A string ends at its quote or, broken,
/// at the end of its line.
fn uncommented(css: &[u8]) -> Vec<u8> {
    let mut clean = Vec::with_capacity(css.len());
    let (mut rest, mut quote) = (css, None);
    while let Some(&first) = rest.first() {
        if quote.is_none() && rest.starts_with(b"/*") {
            rest = until(&rest[2..], b"*/").map_or(&[][..], |(_, after)| after);
            clean.push(b' ');
            continue;
        }
        clean.push(first);
        rest = &rest[1..];
        match quote {
            Some(q) if first == q || line_end(first) => quote = None,
            None if matches!(first, b'"' | b'\'') => quote = Some(first),
            _ => {}
        }
    }
    clean
}

/// CSS cut at each `{`, `;` and `}`, with the mark that ends each piece. Marks
/// in strings and in a `url(` without quotes do not count.
fn statements(css: &[u8]) -> Vec<(&[u8], u8)> {
    let mut found = Vec::new();
    let (mut from, mut at, mut quote) = (0, 0, None);
    while let Some(&byte) = css.get(at) {
        match quote {
            Some(q) if q == byte || line_end(byte) => quote = None,
            Some(_) => {}
            None if matches!(byte, b'"' | b'\'') => quote = Some(byte),
            None if matches!(byte, b'{' | b';' | b'}') => {
                found.push((&css[from..at], byte));
                from = at + 1;
            }
            None if begins(&css[at..], b"url(") => {
                let inside = css[at + 4..].trim_ascii_start();
                if !matches!(inside.first(), Some(b'"' | b'\'')) {
                    let end = css[at..].iter().position(|&b| b == b')');
                    at = end.map_or(css.len(), |end| at + end);
                }
            }
            None => {}
        }
        at += 1;
    }
    found.push((&css[from..], b'}'));
    found
}

/// The references of each rule, found by what the rule selects. `None` when
/// there are too many, or a sheet holds what is not modelled.
fn style_rules(sheets: &[Vec<u8>], strict: bool) -> Option<Rules> {
    let mut rules = Rules::new();
    if !strict {
        let harmless = sheets.iter().all(|css| fetches_no_drawing(css));
        return harmless.then_some(rules);
    }
    let mut count = 0;
    let all = [Key::All];
    for css in sheets {
        if !plain(css) {
            return None;
        }
        let clean = uncommented(css);
        // The selectors of the rules that are open, innermost last.
        let mut open: Vec<Vec<Key>> = Vec::new();
        for (statement, mark) in statements(&clean) {
            if mark == b'{' {
                open.push(keys(statement));
                continue;
            }
            let mut found = Vec::new();
            references(statement, &mut found)?;
            // Outside every rule here may still be inside one for the browser.
            for key in open.last().map_or(&all[..], Vec::as_slice) {
                count += found.len();
                if count > REFERENCES {
                    return None;
                }
                for reference in &found {
                    let those: &mut HashSet<_> = rules.entry(key.clone()).or_default();
                    those.insert(reference.clone());
                }
            }
            if mark == b'}' {
                open.pop();
            }
        }
    }
    Some(rules)
}

/// What each selector of a list is found by.
fn keys(selectors: &[u8]) -> Vec<Key> {
    // What an at-rule holds directly is for the rule around it, and an
    // attribute selector may hold what would be taken for a selector.
    if selectors.trim_ascii_start().starts_with(b"@") || selectors.contains(&b'[') {
        return vec![Key::All];
    }
    let mut keys: Vec<Key> = selectors.split(|&b| b == b',').map(key).collect();
    let mut seen = HashSet::new();
    keys.retain(|key| seen.insert(key.clone()));
    // More than a style sheet written by hand or by a program has.
    if keys.len() > 16 {
        return vec![Key::All];
    }
    keys
}

fn key(selector: &[u8]) -> Key {
    let last = selector
        .split(|&b| b.is_ascii_whitespace() || matches!(b, b'>' | b'+' | b'~' | b'|'))
        .rfind(|part| !part.is_empty())
        .unwrap_or_default();
    // `from`, `to` and percentages are the steps of an animation, which any
    // element may run.
    // And a browser passes over a `<!--` before a selector.
    if last.iter().any(|b| matches!(b, b'(' | b')' | b'&' | b'<'))
        || last.ends_with(b"%")
        || last.eq_ignore_ascii_case(b"from")
        || last.eq_ignore_ascii_case(b"to")
    {
        return Key::All;
    }
    let ends = |b: &u8| matches!(b, b'.' | b'#' | b':' | b'[');
    // A very long name is not kept: its rule counts for every element.
    let named = |mark: u8| {
        let at = last.iter().position(|&b| b == mark)?;
        let name = last[at + 1..].split(ends).next()?;
        (name.len() <= 256).then(|| name.to_vec())
    };
    if let Some(id) = named(b'#') {
        Key::Id(id)
    } else if let Some(class) = named(b'.') {
        Key::Class(class)
    } else {
        match last.split(ends).next() {
            Some(name) if !name.is_empty() && name != b"*" && name.len() <= 256 => {
                Key::Name(name.to_vec())
            }
            _ => Key::All,
        }
    }
}

/// An element another one draws: as its child (`None`), or by a reference.
type Link = (Option<Kind>, usize);

/// What each element draws again: its children and its references. `None`
/// when there are too many to follow.
fn links(elements: &[Element], rules: &Rules) -> Option<Vec<Vec<Link>>> {
    let mut ids = HashMap::new();
    for (number, element) in elements.iter().enumerate() {
        if let Some(id) = &element.id {
            ids.entry(id.as_slice()).or_insert(number);
        }
    }
    // Each rule's targets are looked up once, however many elements it matches.
    let targets: HashMap<&Key, Vec<(Kind, Option<usize>)>> = rules
        .iter()
        .map(|(key, those)| {
            let found = |(kind, id): &(Kind, Vec<u8>)| (*kind, ids.get(id.as_slice()).copied());
            (key, those.iter().map(found).collect())
        })
        .collect();
    let mut count = 0;
    let mut all = Vec::with_capacity(elements.len());
    for (number, element) in elements.iter().enumerate() {
        let mut links: Vec<_> = element.children.iter().map(|&c| (None, c)).collect();
        let mut link = |kind: Kind, target: Option<usize>, styled: bool| {
            count += 1;
            let Some(target) = target else {
                return count;
            };
            let drawn = kind == Kind::Copy
                || matches!(
                    elements[target].name,
                    b"pattern" | b"mask" | b"clipPath" | b"marker"
                );
            // A rule that matches inside its own target makes a circle the
            // browser does not follow.
            let circle = styled && (target..elements[target].end).contains(&number);
            if drawn && !circle {
                links.push((Some(kind), target));
            }
            count
        };
        for (kind, id) in &element.refs {
            link(*kind, ids.get(id.as_slice()).copied(), false);
        }
        if !rules.is_empty() {
            let keys = [Some(Key::All), Some(Key::Name(element.name.to_vec()))]
                .into_iter()
                .chain([element.id.clone().map(Key::Id)])
                .flatten()
                .chain(element.classes.iter().cloned().map(Key::Class));
            for key in keys {
                for &(kind, target) in targets.get(&key).into_iter().flatten() {
                    if link(kind, target, true) > REFERENCES {
                        return None;
                    }
                }
            }
        }
        if count > REFERENCES {
            return None;
        }
        all.push(links);
    }
    Some(all)
}

#[derive(Clone, Copy, Default)]
struct Size {
    elements: u64,
    shapes: u64,
    vertices: u64,
}

fn add(a: u64, b: u64) -> u64 {
    a.saturating_add(b).min(HUGE)
}

/// How many elements the whole document expands to. A circle of references
/// counts as huge.
fn total(elements: &[Element], links: &[Vec<Link>]) -> u64 {
    let huge = Size {
        elements: HUGE,
        shapes: HUGE,
        vertices: HUGE,
    };
    let mut sizes: Vec<Option<Size>> = vec![None; elements.len()];
    let mut entered = vec![false; elements.len()];
    let mut all = 0;
    // The path walked: an element, and how many of its links are done.
    let mut path: Vec<(usize, usize)> = Vec::new();
    let mut top = 0;
    while top < elements.len() {
        path.push((top, 0));
        entered[top] = true;
        while let Some((number, done)) = path.last_mut() {
            let number = *number;
            if let Some(&(_, target)) = links[number].get(*done) {
                *done += 1;
                if !entered[target] {
                    entered[target] = true;
                    path.push((target, 0));
                }
                continue;
            }
            path.pop();
            // Entered but without a size: it is on the path, so in a circle.
            let of = |target: usize| sizes[target].unwrap_or(huge);
            let mut size = Size {
                elements: 1,
                shapes: elements[number].shapes,
                vertices: elements[number].vertices,
            };
            for &(kind, target) in &links[number] {
                if matches!(kind, None | Some(Kind::Copy)) {
                    size.elements = add(size.elements, of(target).elements);
                    size.shapes = add(size.shapes, of(target).shapes);
                    size.vertices = add(size.vertices, of(target).vertices);
                }
            }
            let mut again = 0;
            for &(kind, target) in &links[number] {
                let times = match kind {
                    None | Some(Kind::Copy) => continue,
                    Some(Kind::Once) => 1,
                    Some(Kind::Shape) => size.shapes.max(1),
                    Some(Kind::Vertex) => size.vertices.max(1),
                };
                let apart = if elements[target].name == b"mask" {
                    MASK
                } else {
                    0
                };
                let one = add(of(target).elements, apart);
                again = add(again, one.saturating_mul(times));
            }
            size.elements = add(size.elements, again);
            sizes[number] = Some(size);
        }
        all = add(all, sizes[top].unwrap_or(huge).elements);
        top = elements[top].end.max(top + 1);
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drawn(body: &str) -> bool {
        drawable(format!("<svg>{body}</svg>").as_bytes())
    }

    /// Levels of `level(number, one below)`, then `last` of the top one.
    fn chain(levels: usize, level: impl Fn(usize, usize) -> String, last: &str) -> String {
        let all: String = (1..=levels).map(|n| level(n, n - 1)).collect();
        format!("<g id=\"a0\"><rect/></g>{all}{last}")
    }

    fn uses(levels: usize, one: impl Fn(usize) -> String) -> String {
        chain(
            levels,
            |n, below| format!("<g id=\"a{n}\">{}</g>", one(below).repeat(10)),
            &format!("<use href=\"#a{levels}\"/>"),
        )
    }

    #[test]
    fn uses_of_uses_are_refused() {
        for one in [
            |n| format!("<use href=\"#a{n}\"/>"),
            |n| format!("<use xlink:href='#a{n}'/>"),
            |n| format!("<svg:use href=\"&#35;a{n}\"/>"),
            |n| format!("<use href=\"&#x23;&#x61;{n}\"/>"),
            |n| format!("<use data-x=\"a>b\" href = \" #a{n} \"></use>"),
            |n| format!("<use href=\"&#000000000000035;&#x0000000000000061;{n}\"/>"),
        ] {
            assert!(!drawn(&uses(9, one)), "{}", one(0));
            assert!(drawn(&uses(3, one)), "{}", one(0));
        }
    }

    /// `levels` of a definition that draws the one below ten times.
    fn nested(levels: usize, level: impl Fn(usize, usize) -> String) -> String {
        let all: String = (1..=levels).map(|n| level(n, n - 1)).collect();
        format!(
            "<pattern id=\"a0\"><rect/></pattern><mask id=\"a0m\"/>{all}<rect fill=\"url(#a{levels})\"/>"
        )
    }

    #[test]
    fn patterns_masks_clips_and_markers_of_each_other_are_refused() {
        let kinds: [(&str, &str); 7] = [
            ("pattern", "<rect fill=\"url(#aN)\"/>"),
            ("pattern", "<rect style=\"stroke: URL( '#aN' )\"/>"),
            ("mask", "<rect mask=\"url(#aN)\"/>"),
            ("clipPath", "<rect clip-path=\"url(&#35;aN)\"/>"),
            (
                "marker",
                "<path d=\"M0 0L1 1 2 2\" marker-mid=\"url(#aN)\"/>",
            ),
            ("marker", "<line style=\"marker:url(#aN)\"/>"),
            ("pattern", "<g fill=\"url(#aN)\"><rect/><rect/></g>"),
        ];
        for (element, one) in kinds {
            let bomb = |levels| {
                nested(levels, |n, below| {
                    let inside = one.replace("aN", &format!("a{below}")).repeat(10);
                    format!("<{element} id=\"a{n}\">{inside}</{element}>")
                })
            };
            assert!(!drawn(&bomb(9)), "{one}");
            assert!(drawn(&bomb(2)), "{one}");
        }
    }

    #[test]
    fn the_longer_of_a_path_and_its_points_counts() {
        let path = format!("M0 0{}", " L1 1".repeat(1000));
        let body = format!(
            "<marker id=\"m\">{}</marker><path d=\"{path}\" points=\"\" marker-mid=\"url(#m)\"/>",
            "<rect/>".repeat(1000)
        );
        assert!(!drawn(&body));
    }

    #[test]
    fn a_mask_counts_for_more_than_its_content() {
        let masked = |n| {
            let rects = "<rect mask=\"url(#m)\"/>".repeat(n);
            format!("<mask id=\"m\"><rect/></mask>{rects}")
        };
        assert!(drawn(&masked(5000)));
        assert!(!drawn(&masked(10_000)));
    }

    #[test]
    fn style_sheets_and_copied_patterns_count() {
        let bomb = |levels, sheet: &dyn Fn(usize, usize) -> String| {
            let rules: String = (1..=levels).map(|n| sheet(n, n - 1)).collect();
            let patterns = nested(levels, |n, _| {
                let inside = format!("<rect class=\"x c{n}\"/>").repeat(10);
                format!("<pattern id=\"a{n}\">{inside}</pattern>")
            });
            format!("<style>{rules}</style>{patterns}")
        };
        for sheet in [
            |n, b| format!("/* {{ */ g rect.c{n} {{ fill: url(#a{b}) }}"),
            |n, b| format!("@media screen {{ .c{n}:hover, text {{ fill:url(\"#a{b}\") }} }}"),
            |n, b| format!("<![CDATA[.c{n}{{fill:url(#a{b})}}]]>"),
        ] {
            assert!(!drawn(&bomb(9, &sheet)), "{}", sheet(1, 0));
            assert!(drawn(&bomb(2, &sheet)), "{}", sheet(1, 0));
        }
        let copied = nested(9, |n, below| {
            let inside = format!("<rect fill=\"url(#b{below})\"/>").repeat(10);
            format!("<pattern id=\"a{n}\">{inside}</pattern><pattern id=\"b{n}\" href=\"#a{n}\"/>")
        })
        .replace("url(#b0)", "url(#a0)");
        assert!(!drawn(&copied));
        // Neither a string nor a comment hides the rules after it.
        for before in ["a{content:\"/*\"}", "a{content:\"}\n}", "/*\"*/"] {
            let hidden = |n, b| format!("{before} .c{n}{{/*;*/fill:url(#a{b})}}");
            assert!(!drawn(&bomb(9, &hidden)), "{before}");
        }
    }

    #[test]
    fn circles_and_declarations_are_refused() {
        assert!(!drawn("<g id=\"a\"><use href=\"#a\"/></g>"));
        assert!(!drawn(
            "<g id=\"a\"><use href=\"#b\"/></g><g id=\"b\"><use href=\"#a\"/></g>"
        ));
        assert!(!drawable(
            b"<!DOCTYPE svg [<!ENTITY a \"aaaa\">]><svg>&a;</svg>"
        ));
        assert!(!drawable(
            b"<!DOCTYPE svg [<!ATTLIST use href CDATA \"#a\">]><svg/>"
        ));
    }

    #[test]
    fn deep_and_long_files_are_counted_without_recursion() {
        let deep = |n| format!("{}{}", "<g>".repeat(n), "</g>".repeat(n));
        assert!(drawn(&deep(150_000)));
        assert!(!drawn(&deep(300_000)));
        assert!(!drawn(&"<g>".repeat(600_000)));
        // Two megabytes of what could be slow to scan.
        for piece in ["<", "&", "url(", "<a x=", "\\", "<!--", "{", "."] {
            let long = piece.repeat(2 * 1024 * 1024 / piece.len());
            drawn(&long);
            drawn(&format!("<style>{long}</style>"));
            drawn(&format!("<rect style=\"{long}\" class='{long}'/>"));
        }
        let rules: String = (0..20_000)
            .map(|n| format!("rect{{fill:url(#p{n})}}"))
            .collect();
        let patterns: String = (0..20_000)
            .map(|n| format!("<pattern id=\"p{n}\"/><rect/>"))
            .collect();
        assert!(!drawn(&format!("<style>{rules}</style>{patterns}")));
        // Long names met again and again.
        let long = "n".repeat(500_000);
        let again = "fill:url(#p);".repeat(50_000);
        let styled = format!("<style>.{long},rect{{{again}}}rect{{fill:url(#{long})}}</style>");
        let rects = "<rect/>".repeat(50_000);
        drawn(&format!("{styled}<pattern id=\"p\"/>{rects}"));
    }

    /// Nine levels of masks, which froze the browser, after `before` and with
    /// `level` making each level's one reference.
    fn masks(before: &str, level: impl Fn(usize) -> String) -> String {
        let all: String = (1..=9)
            .map(|n| {
                let inside = level(n - 1).repeat(10);
                format!("<mask id=\"m{n}\">{inside}</mask>")
            })
            .collect();
        format!("{before}<svg><mask id=\"m0\"><rect/></mask>{all}<rect mask=\"url(#m9)\"/></svg>")
    }

    fn masked(n: usize) -> String {
        format!("<rect mask=\"url(#m{n})\"/>")
    }

    fn refused(file: &str) {
        assert!(!drawable(file.as_bytes()), "{file:.300}");
    }

    fn shown(body: &str) {
        assert!(drawn(body), "{body}");
    }

    #[test]
    fn what_the_count_would_not_read_is_refused() {
        for before in [
            "<!DOCTYPE svg SYSTEM \"x><!--\">",
            "<!DOCTYPE svg PUBLIC 'a' 'x><![CDATA['>",
            "<!DOCTYPE svg []>",
            "<?xml version=\"1.0\" encoding=\"ISO-2022-JP\"?>",
            "<?xml-stylesheet href=\"data:text/css,rect{}\"?>",
        ] {
            refused(&masks(before, masked));
        }
        for end in [
            "<!--",
            "<![CDATA[",
            "<?a",
            "<!DOCTYPE a \"",
            "<rect",
            "<a x=\"",
            "</a",
            "<",
        ] {
            refused(&format!("<svg><rect/>{end}"));
        }
        shown("<?xpacket begin=''?><rect/>");
        assert!(drawable(
            b"<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"no\"?><svg/>"
        ));
    }

    #[test]
    fn what_a_browser_reads_otherwise_is_refused() {
        // An entity of the XHTML types, and a newline that XML makes a space.
        refused(&masks(
            "<!DOCTYPE svg PUBLIC \"-//W3C//DTD XHTML 1.0 Strict//EN\" \"x\">",
            |n| format!("<rect mask=\"url(&num;m{n})\"/>"),
        ));
        refused(&masks("", |n| {
            format!("<rect style=\"a:'\n';mask:url(#m{n})\"/>")
        }));
        let classed = |n| format!("<rect class=\"c{n}\"/>");
        let rules =
            |one: &str| -> String { (0..9).map(|n| one.replace('N', &n.to_string())).collect() };
        for styles in [
            format!(
                "<style>/*</style><style>{}</style>",
                rules(".cN{mask:url(#mN)}")
            ),
            format!(
                "<style><![CDATA[{}]]></style>",
                rules("<!--.cN{mask:url(#mN)}")
            ),
        ] {
            refused(&masks("", classed).replace("<svg>", &format!("<svg>{styles}")));
        }
        refused("<svg><style>a{}<g/></style></svg>");
        // Ids that are not found where they stand.
        refused("<svg><foreignObject><template><i id=\"a\"/></template></foreignObject></svg>");
        let decoys: String = (0..10).map(|n| format!("<g xml:id=\"m{n}\"/>")).collect();
        refused(&masks("", masked).replace("<svg>", &format!("<svg>{decoys}")));
        shown("<style>.a{}</style><style/><style>.b{}</style><text>&amp;&#65;&lt;</text>");
    }

    #[test]
    fn another_name_does_not_stand_in_for_an_id_or_class() {
        let renamed = masks("", masked).replace("\">", "\" x:id=\"z\" xmlns:x=\"u\">");
        refused(&renamed);
        let classed = masks("<style>.c{mask:url(#m9)}</style>", masked).replace(
            "<rect mask=\"url(#m9)\"/>",
            &"<rect class=\"c\" x:class=\"\"/>".repeat(2),
        );
        refused(&classed);
        shown(
            "<g xmlns:x=\"u\" x:id=\"a\" id=\"b\" xml:id=\"c\"><rect/></g><use href=\"#b\" x:class=\"d\"/>",
        );
    }

    #[test]
    fn css_that_hides_or_hands_on_a_reference_is_refused() {
        for one in [
            "<rect style=\"b:url(/*);mask:url(#mN)\"/>",
            "<rect style=\"b:url( x'y );mask:url(#mN)\"/>",
            "<rect mask=\"url(\\23 mN)\"/>",
            "<rect mask=\"u\\72l(#mN)\"/>",
            "<rect style=\"mask:url(&quot;#mN)\"/>",
            "<rect mask=\"url(#%6dN)\"/>",
            "<rect style=\"a:'&#13;;mask:url(#mN)\"/>",
            "<rect style=\"mask:var(--aN)\"/>",
            "<rect style=\"d:path('M0 0')\"/>",
        ] {
            let bomb = masks("", |n| one.replace('N', &n.to_string()));
            // What a `var()` finds is set far from where it is used.
            let set: String = (0..9).map(|n| format!("--a{n}:url(#m{n});")).collect();
            refused(&bomb.replace("<svg>", &format!("<svg style=\"{set}\">")));
        }
        for sheet in [
            "@import 'data:text/css,a{}';",
            "@property --a{syntax:'*';inherits:true;initial-value:url(#m)}",
            "@function --f(){result:url(#m)}",
            "rect{--a:url(#m)}",
            "rect{mask:inherit}",
            "rect{all:inherit}",
            "rect{mask:var(--none, inherit)}",
            "rect{fill:context-stroke}",
            "rect{mask-image:url(data:image/svg+xml,a)}",
            "rect{mask-image:url(\"DATA: image/svg+xml,a\")}",
            "rect{mask-image:image-set('data:image/svg+xml,a' 1x)}",
        ] {
            refused(&format!("<svg><mask/><style>{sheet}</style><rect/></svg>"));
        }
        for property in [
            "mask",
            "clip-path",
            "marker",
            "marker-mid",
            "fill",
            "stroke",
        ] {
            refused(&format!("<svg><mask/><rect {property}=\"inherit\"/></svg>"));
            refused(&format!(
                "<svg><mask/><rect style=\"{property}: INHERIT !important\"/></svg>"
            ));
        }
        shown(
            "<style>@font-face{font-family:'a';src:url(data:font/woff2;base64,d09G) format('woff2')}
            .a{font:inherit;fill:var(--c, #fff);--c:#000;background:url(\"data:image/png;base64,iV\")}</style>
            <rect class=\"a\" style=\"color:inherit;mask:url(&quot;#m&quot;)\"/><mask id=\"m\"/>",
        );
    }

    #[test]
    fn a_picture_with_nothing_to_repeat_may_use_any_css() {
        let icon = "<path fill=\"inherit\" stroke=\"context-stroke\" d=\"M0 0\"/>
            <style>.a{font-family:My\\ Font,'Caf\\E9';--i:url(#g);fill:context-fill}</style>
            <text style=\"font-family:'A\\42';mask:inherit\" fill=\"url(\\23 g)\">a</text>";
        shown(icon);
        for element in ["mask", "x:pattern", "marker", "clipPath"] {
            refused(&format!("<svg><{element}/>{icon}</svg>"));
        }
        // An escape does not hide another drawing.
        for one in [
            "<style>a{mask-image:u\\72l(data:image/svg+xml,a)}</style>",
            "<style>@\\69mport 'data:text/css,a{}';</style>",
            "<style>a{mask-image:ima\\67 e-set('a' 1x)}</style>",
            "<rect style=\"mask-image:url('\\64 ata:image/svg+xml,a')\"/>",
            "<rect mask=\"url(da\\&#12;ta:image/svg+xml,a)\"/>",
        ] {
            refused(&format!("<svg>{one}</svg>"));
        }
    }

    #[test]
    fn rules_that_apply_from_elsewhere_count_for_every_element() {
        // The steps of an animation, a rule after a stray `}`, one inside an
        // at-rule inside a rule, and a selector with a space in brackets.
        type Sheet = fn(&str) -> String;
        let sheets: [Sheet; 5] = [
            |d| format!("@keyframes k{{0%,100%{{{d}}}}} rect{{animation:k 1s infinite}}"),
            |d| format!("@keyframes k{{from{{{d}}}to{{{d}}}}} rect{{animation:k 1s infinite}}"),
            |d| format!("rect{{x:(}});{d}}}"),
            |d| format!("rect{{@media screen{{{d}}}}}"),
            |d| format!("rect[data-a=\"b c\"]{{{d}}}"),
        ];
        for sheet in sheets {
            let rules: String = (0..9)
                .map(|n| sheet(&format!("mask:url(#m{n})")).replace("rect", &format!(".c{n}")))
                .collect();
            let bomb = masks("", |n| format!("<rect class=\"c{n}\" data-a=\"b c\"/>"));
            refused(&bomb.replace("<svg>", &format!("<svg><style>{rules}</style>")));
        }
        shown("<style>@keyframes k{from{opacity:0}50%{fill:red}to{opacity:1}}</style><rect/>");
    }

    #[test]
    fn references_that_are_not_followed_are_refused() {
        refused("<svg><filter><feImage href=\"#a\"/></filter></svg>");
        refused("<svg><filter><feImage xlink:href=\"#a\"/></filter></svg>");
        for one in [
            "<image href=\"data:image/svg+xml,a\"/>",
            "<image xlink:href=\" Da&#10;ta:image/svg+xml;base64,a\"/>",
            "<use href=\"data:text/xml,a#b\"/>",
            "<g xml:base=\"data:image/svg+xml,a\"/>",
            "<foreignObject><img src=\"data:image/svg+xml,a\"/></foreignObject>",
            "<foreignObject><img srcset=\"a 1x, data:image/svg+xml,a 2x\"/></foreignObject>",
            "<rect mask=\"url(data:image/svg+xml,a)\"/>",
        ] {
            refused(&format!("<svg>{one}</svg>"));
        }
        shown("<image href=\"data:image/png;base64,iV\"/><image href=\"a.svg\"/>");
    }

    #[test]
    fn animations_of_what_is_drawn_again_are_refused() {
        for one in [
            "<set attributeName=\"href\" to=\"#a\"/>",
            "<animate attributeName=\"xlink:href\" values=\"#a;#b\"/>",
            "<set attributeName=\"class\" to=\"c\"/>",
            "<set attributeName=\"mask\" to=\"url(#a)\"/>",
            "<animate attributeName=\"clip-path\" values=\"none;URL(#a)\"/>",
            "<set attributeName=\"marker-mid\" to=\"url(#a)\"/>",
            "<set attributeName=\"fill\" to=\"url(#a)\"/>",
            "<animate attributeName=\"stroke\" from=\"url(#a)\" to=\"red\"/>",
            "<set attributeName=\"mask\" to=\"inherit\"/>",
            "<set attributeName=\"mask\" to=\"u\\72l(#a)\"/>",
        ] {
            refused(&format!("<svg><rect>{one}</rect></svg>"));
        }
        let morph = "<path d=\"M0 0\"><animate attributeName=\"d\" to=\"M0 0L1 1\"/></path>";
        refused(&format!(
            "<svg><marker id=\"m\"/><g marker-mid=\"url(#m)\"/>{morph}</svg>"
        ));
        shown(morph);
        shown(
            "<rect><animate attributeName=\"opacity\" values=\"0;1\" repeatCount=\"indefinite\"/>
            <animate attributeName=\"fill\" values=\"#f00;#00f\" fill=\"freeze\"/>
            <animateTransform attributeName=\"transform\" type=\"rotate\" from=\"0\" to=\"360\"/>
            <set attributeName=\"visibility\" to=\"hidden\"/></rect>",
        );
    }

    #[test]
    fn ordinary_files_are_drawn() {
        // A large flat drawing, inheriting a gradient and a small pattern.
        let flat = "<path d=\"M0 0L9 9\"/>".repeat(60_000);
        assert!(drawn(&format!(
            "<linearGradient id=\"g\"><stop/><stop/></linearGradient><g fill=\"url(#g)\">{flat}</g>"
        )));
        assert!(drawn(&format!(
            "<pattern id=\"p\"><rect/></pattern><g fill=\"url(#p)\">{flat}</g>"
        )));
        // A sprite sheet, and icons used many times.
        let symbols: String = (0..500)
            .map(|n| format!("<symbol id=\"i{n}\"><path/><path/><circle/></symbol>"))
            .collect();
        let shown = "<use href=\"#i1\"/>".repeat(5000);
        assert!(drawn(&format!("<defs>{symbols}</defs>{shown}")));
        // What drawing programs write.
        assert!(drawable(
            br##"<?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd">
            <svg><!-- <use href="#a"/> --><defs><style>rect{fill:url(#p)} .c{clip-path:url(#k)}</style>
            <clipPath id="k"><rect/></clipPath><pattern id="p"><rect/></pattern></defs>
            <marker id="m"><path/></marker><line marker-end="url(#m)"/>
            <g class="c"><rect/><use href="other.svg#a"/><a href="#top"><text>a</text></a></g></svg>"##
        ));
    }
}
