// The pure rules of drawing an HTML file: the messages between the page and the
// frame, what is checked in them, and what the frame takes out of a file. Used
// by the page and the frame.

/** A file with more elements is not drawn. */
export const MAX_ELEMENTS = 50_000;
export const MIN_HEIGHT = 20;
export const MAX_HEIGHT = 4000;

export type Mode = "page" | "fit";
export type Place = { top: number; left: number };

export type Draw = {
  type: "draw";
  html: string;
  mode: Mode;
  dark: boolean;
  scroll: Place;
};
/** The page's colour scheme, when it changes under a "fit" frame. */
export type Theme = { type: "theme"; dark: boolean };
/** A stylesheet or a picture that the file names. */
export type Named = { id: number; href: string };
/** A `style` element's text, or a `style` attribute's. */
export type Styled = { id: number; text: string };
export type Want = {
  type: "want";
  sheets: Named[];
  pictures: Named[];
  styles: Styled[];
};
export type Have = {
  type: "have";
  sheets: { id: number; css: string | null }[];
  /** A `url` is a `data:` URL. */
  pictures: { id: number; url: string | null }[];
  styles: Styled[];
};
/** Move the frame to a share of its scroll range. */
export type Follow = { type: "follow"; share: number };
/** What the page sends the frame. */
export type ToFrame = Draw | Theme | Have | Follow;
export type FromFrame =
  | Want
  | { type: "failed" }
  | { type: "ok"; height: number }
  | { type: "link"; href: string }
  | ({ type: "scroll" } & Place & { lead: number | null })
  | { type: "key"; key: string };

type Fields = Record<string, unknown>;

function fields(data: unknown): Fields | null {
  return typeof data === "object" && data !== null ? (data as Fields) : null;
}

/** The items, each as `read` gives it, or null if one is not as it must be. */
function list<T>(
  data: unknown,
  read: (item: Fields, id: number) => T | null,
): T[] | null {
  if (!Array.isArray(data)) return null;
  const items: T[] = [];
  for (const entry of data) {
    const item = fields(entry);
    const id = item?.id;
    if (!item || typeof id !== "number" || !Number.isInteger(id) || id < 0) {
      return null;
    }
    const value = read(item, id);
    if (value === null) return null;
    items.push(value);
  }
  return items;
}

const named = ({ href }: Fields, id: number): Named | null =>
  typeof href === "string" ? { id, href } : null;
const styled = ({ text }: Fields, id: number): Styled | null =>
  typeof text === "string" ? { id, text } : null;

function place(data: unknown): Place | null {
  const { top, left } = fields(data) ?? {};
  return Number.isFinite(top) && Number.isFinite(left)
    ? { top: top as number, left: left as number }
    : null;
}

/** A share of the scroll range, or null when it is out of range. */
function inShare(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
    ? value
    : null;
}

export function readDraw(data: unknown): Draw | null {
  const { type, html, mode, dark, scroll } = fields(data) ?? {};
  const at = place(scroll);
  if (type !== "draw" || typeof html !== "string" || !at) return null;
  if ((mode !== "page" && mode !== "fit") || typeof dark !== "boolean") {
    return null;
  }
  return { type, html, mode, dark, scroll: at };
}

export function readFollow(data: unknown): Follow | null {
  const { type, share } = fields(data) ?? {};
  const where = inShare(share);
  return type === "follow" && where !== null ? { type, share: where } : null;
}

export function readTheme(data: unknown): Theme | null {
  const { type, dark } = fields(data) ?? {};
  return type === "theme" && typeof dark === "boolean" ? { type, dark } : null;
}

export function readHave(data: unknown): Have | null {
  const message = fields(data);
  if (message?.type !== "have") return null;
  const sheets = list(message.sheets, ({ css }, id) =>
    css === null || typeof css === "string" ? { id, css } : null,
  );
  const pictures = list(message.pictures, ({ url }, id) =>
    url === null || (typeof url === "string" && isData(url))
      ? { id, url }
      : null,
  );
  const styles = list(message.styles, styled);
  if (!sheets || !pictures || !styles) return null;
  return { type: "have", sheets, pictures, styles };
}

/** What a frame said, or null for anything it may not say. */
export function readFromFrame(data: unknown): FromFrame | null {
  const message = fields(data);
  if (!message) return null;
  switch (message.type) {
    case "want": {
      const sheets = list(message.sheets, named);
      const pictures = list(message.pictures, named);
      const styles = list(message.styles, styled);
      if (!sheets || !pictures || !styles) return null;
      return { type: "want", sheets, pictures, styles };
    }
    case "failed":
      return { type: "failed" };
    case "ok": {
      const { height } = message;
      if (typeof height !== "number" || !Number.isFinite(height)) return null;
      const clamped = Math.max(MIN_HEIGHT, Math.ceil(height));
      return { type: "ok", height: Math.min(MAX_HEIGHT, clamped) };
    }
    case "link":
      return typeof message.href === "string"
        ? { type: "link", href: message.href }
        : null;
    case "scroll": {
      const at = place(message);
      if (!at) return null;
      const { lead } = message;
      if (lead === undefined || lead === null) {
        return { type: "scroll", ...at, lead: null };
      }
      const where = inShare(lead);
      return where !== null ? { type: "scroll", ...at, lead: where } : null;
    }
    case "key":
      return typeof message.key === "string" && isPageKey(message.key)
        ? { type: "key", key: message.key }
        : null;
    default:
      return null;
  }
}

/** Changes of a "fit" frame's height within `LOOP_TIME` before it is kept. */
const LOOP_CHANGES = 8;
const LOOP_TIME = 2000;

/**
 * Whether a "fit" frame may say its new height. A file whose layout follows its
 * own frame's height would have it resize for ever. A new width starts over.
 */
export function createSteady(): (now: number, width: number) => boolean {
  let times: number[] = [];
  let wide = 0;
  return (now, width) => {
    if (width !== wide) times = [];
    wide = width;
    times = times.filter((time) => now - time < LOOP_TIME);
    if (times.length >= LOOP_CHANGES) return false;
    times.push(now);
    return true;
  };
}

/** The share of the scroll range that `top` pixels are, or null without one. */
export function shareOf(top: number, max: number): number | null {
  if (max <= 0) return null;
  return Math.min(1, Math.max(0, top / max));
}

/**
 * The position the page last told the frame to take. A report from there is
 * the frame's own echo, not a move of the reader. `layout` names the sizes the
 * position was taken in: a move that comes with other sizes is the layout's
 * doing, such as a clamp at the end, and is not the reader either.
 */
export function createHold(): {
  hold(y: number, layout: string): void;
  leads(y: number, layout: string): boolean;
} {
  let held: { y: number; layout: string } | null = null;
  return {
    hold(y, layout) {
      held = { y, layout };
    },
    leads(y, layout) {
      if (held === null) return true;
      if (held.layout !== layout) {
        held = { y, layout };
        return false;
      }
      if (Math.abs(y - held.y) <= 1) return false;
      held = null;
      return true;
    },
  };
}

/** A key that the page may answer: one character, or Escape. */
export function isPageKey(key: string): boolean {
  return key === "Escape" || [...key].length === 1;
}

export function isData(url: string): boolean {
  return /^\s*data:/i.test(url);
}

const DROPPED = new Set(
  (
    "script meta link base iframe frame frameset object embed applet portal " +
    "fencedframe template"
  ).split(" "),
);

/**
 * Whether an element is left out. `target` is its `attributeName`, which says
 * what an SVG animation changes.
 */
export function isDropped(localName: string, target: string | null): boolean {
  const name = localName.toLowerCase();
  if (name === "animate" || name === "set") {
    return /^(xlink:)?href$/.test((target ?? "").trim().toLowerCase());
  }
  return DROPPED.has(name);
}

const DROPPED_ATTRIBUTES = new Set([
  "target",
  "ping",
  "formaction",
  "action",
  "autofocus",
  "srcdoc",
]);

/** Whether an attribute is left out. `math` says that its element is MathML. */
export function isDroppedAttribute(
  localName: string,
  attribute: string,
  math = false,
): boolean {
  const name = attribute.toLowerCase();
  if (name.startsWith("on") || DROPPED_ATTRIBUTES.has(name)) return true;
  if (name !== "href" && name !== "xlink:href") return false;
  const element = localName.toLowerCase();
  // Some browsers follow the address of any MathML element.
  return math || element === "a" || element === "area";
}

/** The address of the first candidate of a `srcset`, or "". */
export function firstCandidate(srcset: string): string {
  const [first = ""] = srcset.replace(/^[\s,]+/, "").split(/\s/);
  // Not `/,+$/`, which takes each comma of a long run to the end.
  let end = first.length;
  while (first[end - 1] === ",") end--;
  return first.slice(0, end);
}
