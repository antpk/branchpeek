// Draws one HTML file inside `iframe sandbox="allow-scripts"`. The frame has an
// opaque origin and a policy that allows this script and no other. The file is
// parsed where nothing in it runs or loads, cleaned, and then put in the place
// of this document. See page/src/html-rules.ts for the messages.
//
// The file's ids and names can stand in for properties of the document, of a
// form and of the window. So everything of the DOM that is used after the file
// is in place is taken here, first.
import {
  createHold,
  createSteady,
  type Draw,
  type FromFrame,
  firstCandidate,
  type Have,
  isData,
  isDropped,
  isDroppedAttribute,
  isPageKey,
  MAX_ELEMENTS,
  type Named,
  readDraw,
  readFollow,
  readHave,
  readTheme,
  type Styled,
  shareOf,
} from "../src/html-rules.ts";

/** A method of a prototype, to be called on a node whatever its names are. */
function method<T, A extends unknown[], R>(
  prototype: object,
  name: string,
): (on: T, ...args: A) => R {
  const own = Reflect.get(prototype, name) as (this: T, ...args: A) => R;
  return (on, ...args) => Reflect.apply(own, on, args);
}

/** A property's getter of a prototype, in the same way. */
function getter<T, R>(prototype: object, name: string): (on: T) => R {
  const own = Object.getOwnPropertyDescriptor(prototype, name)?.get;
  return (on) => Reflect.apply(own as () => R, on, []);
}

const own = document;
const host = window.parent;
const scrollTo = window.scrollTo.bind(window);
const raf = window.requestAnimationFrame.bind(window);
const styleOf = window.getComputedStyle.bind(window);
const Observer = ResizeObserver;

const listen = method<EventTarget, [string, (event: never) => void], void>(
  EventTarget.prototype,
  "addEventListener",
);
const rootOf = getter<Document, Element>(Document.prototype, "documentElement");
const all = method<Document, [string], NodeListOf<Element>>(
  Document.prototype,
  "querySelectorAll",
);
const create = method<Document, [string], HTMLElement>(
  Document.prototype,
  "createElement",
);
const importNode = method<Document, [Node, boolean], Node>(
  Document.prototype,
  "importNode",
);
const replaceChild = method<Node, [Node, Node], Node>(
  Node.prototype,
  "replaceChild",
);
const insertBefore = method<Node, [Node, Node | null], Node>(
  Node.prototype,
  "insertBefore",
);
const removeChild = method<Node, [Node], Node>(Node.prototype, "removeChild");
const parentOf = getter<Node, Node | null>(Node.prototype, "parentNode");
const firstChildOf = getter<Node, Node | null>(Node.prototype, "firstChild");
const textOf = getter<Node, string>(Node.prototype, "textContent");
const setText = (node: Node, text: string) => {
  Reflect.set(Node.prototype, "textContent", text, node);
};
const localName = getter<Element, string>(Element.prototype, "localName");
const namespace = getter<Element, string | null>(
  Element.prototype,
  "namespaceURI",
);
const names = method<Element, [], string[]>(
  Element.prototype,
  "getAttributeNames",
);
const get = method<Element, [string], string | null>(
  Element.prototype,
  "getAttribute",
);
const set = method<Element, [string, string], void>(
  Element.prototype,
  "setAttribute",
);
const remove = method<Element, [string], void>(
  Element.prototype,
  "removeAttribute",
);
const box = method<Element, [], DOMRect>(
  Element.prototype,
  "getBoundingClientRect",
);
const intoView = method<Element, [], void>(Element.prototype, "scrollIntoView");

const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";
const MATH = "http://www.w3.org/1998/Math/MathML";

// Marks what was a link and holds its address. The file cannot know the name.
const LINK = `data-link-${Array.from(crypto.getRandomValues(new Uint32Array(3)), (part) => part.toString(36)).join("")}`;

/** What the page is asked for, and where each answer goes. */
type Wanted = {
  draw: Draw;
  root: Element;
  head: Element;
  sheets: Element[];
  pictures: { element: Element; attribute: string }[];
  styles: { element: Element; attribute: boolean }[];
};

let drawn = false;
let wanted: Wanted | null = null;
/** What was drawn, and the style that follows the colour scheme. */
let current: { draw: Draw; base: Element | null } | null = null;
/** The other side's share of the scroll range, until the reader moves. */
let target: number | null = null;
/** The place the page last set, so that its echo does not lead. */
const hold = createHold();

/** The element that fills the frame: the file's root once it is in. */
const filling = () => rootOf(own);
/** How far the document scrolls; a share of it is the target. */
const max = () => filling().scrollHeight - innerHeight;

listen(window, "message", (event: MessageEvent) => {
  if (event.source !== host) return;
  const follow = readFollow(event.data);
  if (follow) {
    // Only a drawn "page" frame links; a "fit" frame is as high as it is.
    if (drawn && current?.draw.mode === "page") {
      target = follow.share;
      // A new follow overrides what this side has not reported yet. Without a
      // held place, `apply` would take where the view is for the reader's move.
      hold.hold(scrollY);
      apply();
    }
    return;
  }
  const theme = readTheme(event.data);
  if (theme) {
    if (current?.draw.mode !== "fit") return;
    current.draw.dark = theme.dark;
    if (current.base) setText(current.base, defaults(current.draw));
    return;
  }
  if (!drawn) {
    const draw = readDraw(event.data);
    if (!draw) return;
    drawn = true;
    current = { draw, base: null };
    try {
      wanted = prepare(draw);
    } catch {
      reply({ type: "failed" });
    }
  } else if (wanted) {
    const have = readHave(event.data);
    if (!have) return;
    const asked = wanted;
    wanted = null;
    try {
      show(asked, have);
    } catch {
      reply({ type: "failed" });
    }
  }
});

// The parent's origin cannot be named from an opaque one.
function reply(message: FromFrame): void {
  host.postMessage(message, "*");
}

const drop = (element: Element) => {
  const parent = parentOf(element);
  if (parent) removeChild(parent, element);
};

/** Parses and cleans the file, and asks for what it names. */
function prepare(draw: Draw): Wanted | null {
  // Scripting is off in such a document: nothing runs and nothing loads.
  const parsed = new DOMParser().parseFromString(draw.html, "text/html");
  const elements = () => Array.from(all(parsed, "*"));
  if (elements().length > MAX_ELEMENTS) {
    reply({ type: "failed" });
    return null;
  }
  // What is for a browser without scripts is shown, as one without them would.
  for (const element of elements()) {
    if (localName(element) !== "noscript") continue;
    const parent = parentOf(element) as Node;
    for (let child = firstChildOf(element); child; ) {
      insertBefore(parent, child, element);
      child = firstChildOf(element);
    }
    drop(element);
  }
  const sheets: Element[] = [];
  const sheetNames: Named[] = [];
  // Stylesheet links first become empty `style` elements, in their places.
  const placeholders = new Set<Element>();
  for (const element of elements()) {
    if (localName(element) !== "link" || namespace(element) !== HTML) continue;
    const rel = (get(element, "rel") ?? "").toLowerCase().split(/\s+/);
    const href = (get(element, "href") ?? "").trim();
    if (!rel.includes("stylesheet") || rel.includes("alternate")) continue;
    if (!href || isData(href)) continue;
    const style = create(parsed, "style");
    const media = get(element, "media");
    if (media !== null) set(style, "media", media);
    insertBefore(parentOf(element) as Node, style, element);
    placeholders.add(style);
    sheetNames.push({ id: sheets.length, href });
    sheets.push(style);
  }
  for (const element of elements()) {
    const name = localName(element);
    const parent = parentOf(element);
    const inPicture =
      name === "source" &&
      parent !== null &&
      localName(parent as Element) === "picture";
    if (isDropped(name, get(element, "attributeName")) || inPicture) {
      drop(element);
    }
  }

  const pictures: Wanted["pictures"] = [];
  const pictureNames: Named[] = [];
  const styles: Wanted["styles"] = [];
  const texts: Styled[] = [];
  const picture = (element: Element, attribute: string) => {
    const href = (get(element, attribute) ?? "").trim();
    if (!href || isData(href) || href.startsWith("#")) return;
    pictureNames.push({ id: pictures.length, href });
    pictures.push({ element, attribute });
  };
  const style = (element: Element, attribute: boolean, text: string) => {
    texts.push({ id: styles.length, text });
    styles.push({ element, attribute });
  };
  for (const element of elements()) {
    const name = localName(element);
    const space = namespace(element);
    const link = name === "a" || name === "area";
    const address = link
      ? (get(element, "href") ?? get(element, "xlink:href"))
      : null;
    for (const attribute of names(element)) {
      if (isDroppedAttribute(name, attribute, space === MATH)) {
        remove(element, attribute);
      }
    }
    if (address !== null) {
      set(element, LINK, address.trim());
      if (get(element, "tabindex") === null) set(element, "tabindex", "0");
      if (get(element, "role") === null) set(element, "role", "link");
    }
    if (space === HTML) {
      if (name === "img") {
        const srcset = get(element, "srcset");
        if (srcset !== null) {
          const first = firstCandidate(srcset);
          if (first) set(element, "src", first);
          remove(element, "srcset");
          remove(element, "sizes");
        }
        picture(element, "src");
      } else if (
        name === "input" &&
        get(element, "type")?.toLowerCase() === "image"
      ) {
        picture(element, "src");
      } else if (name === "video") {
        picture(element, "poster");
      }
    } else if (space === SVG && name === "image") {
      picture(element, "href");
      picture(element, "xlink:href");
    }
    if (name === "style" && !placeholders.has(element)) {
      style(element, false, textOf(element));
    }
    const inline = get(element, "style");
    if (inline !== null && /url\(|@import/i.test(inline)) {
      style(element, true, inline);
    }
  }

  const root = rootOf(parsed);
  let head = Array.from(all(parsed, "head"))[0];
  if (!head) {
    head = create(parsed, "head");
    insertBefore(root, head, firstChildOf(root));
  }
  reply({
    type: "want",
    sheets: sheetNames,
    pictures: pictureNames,
    styles: texts,
  });
  return { draw, root, head, sheets, pictures, styles };
}

/**
 * The defaults, each of no specificity, so that any rule of the file wins. A
 * former link has lost the browser's own style for one.
 */
function defaults({ mode, dark }: Draw): string {
  const night = mode === "fit" && dark;
  return (
    `:where([${LINK}]){color:${night ? "#9e9eff" : "#0000ee"};` +
    "text-decoration:underline;cursor:pointer}" +
    `:where(html){color-scheme:${night ? "dark" : "light"};color:CanvasText}` +
    // The frame is as high as what it holds, which must not follow the frame.
    (mode === "fit"
      ? ":where(html){display:flow-root;font:14px system-ui,sans-serif}" +
        "html,body{height:auto!important;min-height:0!important}"
      : "")
  );
}

/** Puts the answers in, and the file in the place of this document. */
function show(asked: Wanted, have: Have): void {
  const { draw, sheets, pictures, styles } = asked;
  for (const { id, css } of have.sheets) {
    const style = sheets[id];
    if (style && css !== null) setText(style, css);
  }
  for (const { id, url } of have.pictures) {
    const at = pictures[id];
    if (at && url !== null) set(at.element, at.attribute, url);
  }
  // What was asked for and not given is taken out.
  for (const { element, attribute } of pictures) {
    if (!isData(get(element, attribute) ?? "data:")) remove(element, attribute);
  }
  for (const { id, text } of have.styles) {
    const at = styles[id];
    if (!at) continue;
    if (at.attribute) set(at.element, "style", text);
    else setText(at.element, text);
  }
  const base = create(own, "style");
  setText(base, defaults(draw));
  if (current) current.base = base;
  const root = importNode(own, asked.root, true) as Element;
  replaceChild(own, root, rootOf(own));
  const head = Array.from(all(own, "head"))[0] as Element;
  insertBefore(head, base, firstChildOf(head));

  if (draw.mode === "page") {
    // As a browser shows a page that gives no background. On the root only
    // then, so that a background of the body still fills the frame.
    const bare = [root, ...Array.from(all(own, "body"))].every((element) => {
      const style = styleOf(element);
      return (
        style.backgroundImage === "none" &&
        style.backgroundColor === "rgba(0, 0, 0, 0)"
      );
    });
    if (bare) setText(base, `${textOf(base)}:where(html){background:#fff}`);
  }
  watch();
  const height = () => Math.ceil(box(root).height);
  let last = height();
  reply({ type: "ok", height: last });
  if (draw.mode === "fit") {
    const steady = createSteady();
    new Observer(() => {
      const next = height();
      if (next === last || !steady(performance.now(), window.innerWidth))
        return;
      last = next;
      reply({ type: "ok", height: next });
    }).observe(root);
  } else {
    restore(draw);
  }
}

/** Scrolls to the target, once the document is there and the frame has a size. */
function apply(): void {
  if (target === null || innerWidth === 0 || innerHeight === 0) return;
  const span = max();
  if (span <= 0) return;
  // The reader moved the view away from the place the page last put it: the
  // target is done, and putting the view back would hide that move.
  if (hold.leads(scrollY, max())) {
    target = null;
    return;
  }
  // The file's CSS may ask for a smooth scroll: the place is set at once.
  scrollTo({ top: target * span, left: scrollX, behavior: "instant" });
  hold.hold(scrollY);
}

/** Goes back to where the reader was, again once the pictures have a size. */
function restore({ scroll: { top, left } }: Draw): void {
  // The browser's own anchoring would move the view as pictures get a size,
  // and only the reader and the page may move it.
  (filling() as HTMLElement).style.setProperty(
    "overflow-anchor",
    "none",
    "important",
  );
  scrollTo({ top, left, behavior: "instant" });
  hold.hold(scrollY);
  const across = scrollX;
  const images = Array.from(all(own, "img")) as HTMLImageElement[];
  const decode = method<Element, [], Promise<void>>(
    HTMLImageElement.prototype,
    "decode",
  );
  void Promise.allSettled(images.map((image) => decode(image))).then(() => {
    // Not after the reader has moved.
    if (scrollX !== across || hold.leads(scrollY, max())) return;
    // The pictures have their size now, so the range may have changed: the
    // place the page wants, or the other side's share, is taken again.
    if (target !== null) apply();
    else {
      scrollTo({ top, left, behavior: "instant" });
      hold.hold(scrollY);
    }
  });
}

// A frame that is hidden has no size; the place it lands on when it is shown
// again is not the reader's. It is taken as held at once, so that a target
// that arrived while the frame had no size is not dropped as a move, and is
// then put where the page wants it.
function rest(): void {
  if (innerWidth === 0 || innerHeight === 0) return;
  hold.hold(scrollY);
  if (target !== null) apply();
}
listen(window, "resize", rest);

/** The former link that holds `node`, if one does. */
function linkAt(node: Node | null): Element | null {
  for (let at = node; at && at !== own; at = parentOf(at)) {
    // Text and the like have no attributes.
    if (at.nodeType === 1 && get(at as Element, LINK) !== null) {
      return at as Element;
    }
  }
  return null;
}

function follow(href: string): void {
  if (!href.startsWith("#")) {
    reply({ type: "link", href });
    return;
  }
  let name = href.slice(1);
  try {
    name = decodeURIComponent(name);
  } catch {
    // Kept as written.
  }
  const elements = Array.from(all(own, "*"));
  const found =
    elements.find((element) => get(element, "id") === name) ??
    elements.find(
      (element) => localName(element) === "a" && get(element, "name") === name,
    );
  if (name && found) intoView(found);
  else if (!name || name.toLowerCase() === "top") scrollTo(0, 0);
}

/** Tells the page of clicks on links, of keys and of scrolling. */
function watch(): void {
  const activate = (event: Event) => {
    const link = linkAt(event.target as Node);
    if (!link) return;
    event.preventDefault();
    follow(get(link, LINK) as string);
  };
  listen(own, "click", activate);
  listen(own, "keydown", (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "Enter") {
      activate(event);
      return;
    }
    const target = event.target as Element;
    if (/^(input|textarea|select)$/.test(localName(target))) return;
    if (isPageKey(event.key)) reply({ type: "key", key: event.key });
  });
  let waiting = false;
  listen(window, "scroll", () => {
    // The reader moved: the target is done. Seen here and now, so a picture
    // still loading cannot put the view back at the target and keep it alive
    // past the move that ended it.
    if (target !== null && hold.leads(scrollY, max())) target = null;
    if (waiting) return;
    waiting = true;
    // One report per frame, from the place at the end of it, so the last one
    // is never lost.
    raf(() => {
      waiting = false;
      // A frame with no size has no view of its own: its place is the one the
      // page gives it, and its scroll event is the landing, not the reader.
      const span = max();
      const lead =
        innerWidth > 0 && innerHeight > 0 && hold.leads(scrollY, max())
          ? shareOf(scrollY, span)
          : null;
      // The reader moved: the target is done, and the place they moved to is
      // now the place at rest, so the next report from it is an echo.
      if (lead !== null) {
        target = null;
        hold.hold(scrollY);
      }
      reply({ type: "scroll", top: scrollY, left: scrollX, lead });
    });
  });
}
