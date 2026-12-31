//! Whether drawing an SVG would take the browser too long. Pure.
//!
//! A `use`, a pattern, a mask, a clip path or a marker draws other elements
//! again, so a few lines can stand for billions of shapes and stop the page.
//! The count here errs upwards: each element is one, plus everything it draws
//! again. Linear in the size of the file, and nothing recurses.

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
    /// Through a custom property: the worst of the last two.
    Any,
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

/// Whether the drawing is small enough to show. A file that declares entities
/// or attributes of its own is not: they can stand for anything.
pub(super) fn drawable(bytes: &[u8]) -> bool {
    if find(bytes, b"<!ENTITY").is_some() || find(bytes, b"<!ATTLIST").is_some() {
        return false;
    }
    let Some((elements, style)) = scan(bytes) else {
        return false;
    };
    let Some(rules) = style_rules(&style) else {
        return false;
    };
    links(&elements, &rules).is_some_and(|links| total(&elements, &links) <= LIMIT)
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

/// What follows `mark`, and what came before it. Without one, everything.
fn until<'a>(bytes: &'a [u8], mark: &[u8]) -> (&'a [u8], &'a [u8]) {
    match find(bytes, mark) {
        Some(at) => (&bytes[..at], &bytes[at + mark.len()..]),
        None => (bytes, &[]),
    }
}

/// The elements in the order they begin, and the text of the style sheets.
/// `None` when there are more elements than may be drawn.
fn scan(bytes: &[u8]) -> Option<(Vec<Element<'_>>, Vec<u8>)> {
    let mut elements: Vec<Element> = Vec::new();
    let mut open: Vec<usize> = Vec::new();
    let mut style = Vec::new();
    let mut rest = bytes;
    while !rest.is_empty() {
        let styling = open.last().is_some_and(|&e| elements[e].name == b"style");
        let (text, after) = until(rest, b"<");
        if styling {
            style.extend(decoded(text));
        }
        rest = after;
        if let Some(comment) = rest.strip_prefix(b"!--") {
            rest = until(comment, b"-->").1;
        } else if let Some(data) = rest.strip_prefix(b"![CDATA[") {
            let (data, after) = until(data, b"]]>");
            if styling {
                style.extend_from_slice(data);
            }
            rest = after;
        } else if let Some(instruction) = rest.strip_prefix(b"?") {
            rest = until(instruction, b"?>").1;
        } else if rest.starts_with(b"!") {
            // A document type: its inner declarations are met as tags.
            let stop = rest.iter().position(|&b| b == b'[' || b == b'>');
            rest = stop.map_or(&[][..], |at| &rest[at + 1..]);
        } else if rest.starts_with(b"/") {
            if let Some(element) = open.pop() {
                elements[element].end = elements.len();
            }
            rest = until(rest, b">").1;
        } else if !rest.is_empty() {
            let (element, closed, after) = tag(rest);
            rest = after;
            let number = elements.len();
            if number as u64 >= LIMIT {
                return None;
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
    Some((elements, style))
}

/// The name without its namespace prefix.
fn local(name: &[u8]) -> &[u8] {
    name.rsplit(|&b| b == b':').next().unwrap_or(name)
}

/// A start tag from after its `<`: the element, whether it ends itself, and
/// what follows.
fn tag(bytes: &[u8]) -> (Element<'_>, bool, &[u8]) {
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
            None => return (element, false, rest),
            Some(b'>') => return (element, false, &rest[1..]),
            Some(b'/') if rest.starts_with(b"/>") => return (element, true, &rest[2..]),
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
        let (value, after) = until(value, &[quote]);
        rest = after;
        attribute(&mut element, name, &decoded(value));
    }
}

fn attribute(element: &mut Element, name: &[u8], value: &[u8]) {
    match local(name) {
        b"id" => element.id = Some(value.to_vec()),
        b"class" => {
            let mut classes: Vec<_> = words(value).map(<[u8]>::to_vec).collect();
            classes.sort_unstable();
            classes.dedup();
            element.classes = classes;
        }
        b"href" if matches!(element.name, b"use" | b"pattern") => {
            if let Some(id) = fragment(value) {
                element.refs.push((Kind::Copy, id));
            }
        }
        b"d" | b"points" => element.vertices = element.vertices.max(corners(value)),
        b"style" => {
            for declaration in uncommented(value).split(|&b| b == b';') {
                references(declaration, &mut element.refs);
            }
        }
        property => {
            if let Some(kind) = kind_of(property) {
                element
                    .refs
                    .extend(urls(value).into_iter().map(|id| (kind, id)));
            }
        }
    }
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

/// Character references and the five named entities, as XML reads them.
fn decoded(value: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(value.len());
    let mut rest = value;
    while let Some(&first) = rest.first() {
        rest = &rest[1..];
        let found = (first == b'&').then(|| reference(rest)).flatten();
        match found {
            Some((c, at)) => {
                out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes());
                rest = &rest[at + 1..];
            }
            _ => out.push(first),
        }
    }
    out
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

/// The id a reference within the file names.
fn fragment(address: &[u8]) -> Option<Vec<u8>> {
    let kept: Vec<u8> = address
        .iter()
        .copied()
        .filter(|b| !matches!(b, b'\t' | b'\n' | b'\r'))
        .collect();
    let id = kept.trim_ascii().strip_prefix(b"#")?;
    Some(id.to_vec())
}

/// The ids of the `url(#...)` in a value.
fn urls(value: &[u8]) -> Vec<Vec<u8>> {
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
        let (address, after) = until(inside, &[close]);
        found.extend(fragment(address));
        rest = after;
    }
    found
}

fn kind_of(property: &[u8]) -> Option<Kind> {
    let property = property.to_ascii_lowercase();
    let property = property.strip_prefix(b"-webkit-").unwrap_or(&property);
    match property {
        b"fill" | b"stroke" => Some(Kind::Shape),
        b"mask" | b"mask-image" | b"clip-path" => Some(Kind::Once),
        b"marker" | b"marker-mid" => Some(Kind::Vertex),
        b"marker-start" | b"marker-end" => Some(Kind::Shape),
        custom if custom.starts_with(b"--") => Some(Kind::Any),
        _ => None,
    }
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

/// The references one `property: value` makes.
fn references(declaration: &[u8], into: &mut Vec<(Kind, Vec<u8>)>) {
    let declaration = unescaped(declaration);
    let (property, value) = until(&declaration, b":");
    if let Some(kind) = kind_of(property.trim_ascii()) {
        into.extend(urls(value).into_iter().map(|id| (kind, id)));
    }
}

/// CSS with a space for each comment. A string ends at its quote or, broken,
/// at the end of its line.
fn uncommented(css: &[u8]) -> Vec<u8> {
    let mut clean = Vec::with_capacity(css.len());
    let (mut rest, mut quote) = (css, None);
    while let Some(&first) = rest.first() {
        if quote.is_none() && rest.starts_with(b"/*") {
            rest = until(&rest[2..], b"*/").1;
            clean.push(b' ');
            continue;
        }
        let length = if first == b'\\' { 2 } else { 1 };
        let (taken, after) = rest.split_at(length.min(rest.len()));
        clean.extend_from_slice(taken);
        rest = after;
        match quote {
            Some(q) if first == q || first == b'\n' => quote = None,
            None if matches!(first, b'"' | b'\'') => quote = Some(first),
            _ => {}
        }
    }
    clean
}

/// The references of each rule, found by what the rule selects. Braces in
/// strings do not count. `None` when there are too many.
fn style_rules(css: &[u8]) -> Option<Rules> {
    let clean = uncommented(css);
    let mut rules = Rules::new();
    // The selectors of the rules that are open, innermost last.
    let mut open: Vec<Vec<Key>> = Vec::new();
    let (mut from, mut at, mut quote, mut count) = (0, 0, None, 0);
    while at <= clean.len() {
        let byte = clean.get(at).copied().unwrap_or(b'}');
        match (quote, byte) {
            (_, b'\\') => at += 1,
            (Some(q), _) if q == byte || byte == b'\n' => quote = None,
            (Some(_), _) => {}
            (None, b'"' | b'\'') => quote = Some(byte),
            (None, b'{') => {
                open.push(keys(&clean[from.min(at)..at]));
                from = at + 1;
            }
            (None, b';' | b'}') => {
                let mut found = Vec::new();
                references(&clean[from.min(at)..at.min(clean.len())], &mut found);
                for key in open.last().into_iter().flatten() {
                    count += found.len();
                    if count > REFERENCES {
                        return None;
                    }
                    for reference in &found {
                        let those: &mut HashSet<_> = rules.entry(key.clone()).or_default();
                        those.insert(reference.clone());
                    }
                }
                if byte == b'}' {
                    open.pop();
                }
                from = at + 1;
            }
            (None, _) => {}
        }
        at += 1;
    }
    Some(rules)
}

/// What each selector of a list is found by.
fn keys(selectors: &[u8]) -> Vec<Key> {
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
    let selector = unescaped(selector);
    let last = selector
        .split(|&b| b.is_ascii_whitespace() || matches!(b, b'>' | b'+' | b'~' | b'|'))
        .rfind(|part| !part.is_empty())
        .unwrap_or_default();
    if last.iter().any(|b| matches!(b, b'(' | b')' | b'&')) {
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
                    Some(Kind::Any) => size.shapes.max(size.vertices).max(1),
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
    fn an_escape_takes_a_whole_line_end() {
        assert_eq!(unescaped(b"u\\72\r\nl"), b"url");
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
            |n, b| format!("<![CDATA[.c{n}{{--p:url(#a{b});fill:var(--p)}}]]>"),
            |n, b| format!(".c\\{:x} {{ f\\69ll: u\\72l(#a{b}) }}", 0x30 + n),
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
