// A terminal's colour codes, as spans of text. Pure.

export type AnsiSpan = {
  text: string;
  /** "ansi-red", "ansi-bright-red" and so on, "rgb(r,g,b)", or none. */
  fg: string | null;
  bg: string | null;
  bold: boolean;
};

/** How many spans are styled; what is left follows as one plain span. */
export const MAX_SPANS = 20_000;

// An escape sequence (CSI, OSC, the other strings, the short ones), or a line
// break of either kind. No two parts can take the same character, so one pass.
const TOKEN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: escape codes
  /\x1b(?:\[([0-?]*)[ -/]*([@-~])?|\][^\x07\x1b]*(?:\x07|\x1b\\)?|[PX^_][^\x1b]*(?:\x1b\\)?|[ -/]*[0-~])?|\r|\n/g;

const NAMES = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
];
const basic = (n: number) =>
  n < 8 ? `ansi-${NAMES[n]}` : `ansi-bright-${NAMES[n - 8]}`;

const LEVELS = [0, 95, 135, 175, 215, 255];

const isByte = (n: number) => Number.isInteger(n) && n >= 0 && n <= 255;

/** The colour of the 256 colour table. */
function indexed(n: number): string {
  if (n < 16) return basic(n);
  if (n >= 232) {
    const grey = 8 + 10 * (n - 232);
    return `rgb(${grey},${grey},${grey})`;
  }
  const cube = n - 16;
  const level = (step: number) => LEVELS[Math.floor(cube / step) % 6];
  return `rgb(${level(36)},${level(6)},${level(1)})`;
}

type Style = Omit<AnsiSpan, "text">;
const PLAIN: Style = { fg: null, bg: null, bold: false };

function styled(style: Style, params: string): Style {
  let { fg, bg, bold } = style;
  const codes = params.split(/[;:]/).map(Number);
  for (let at = 0; at < codes.length; at++) {
    const code = codes[at] as number;
    if (code === 0) ({ fg, bg, bold } = PLAIN);
    else if (code === 1) bold = true;
    else if (code === 22) bold = false;
    else if (code >= 30 && code <= 37) fg = basic(code - 30);
    else if (code >= 90 && code <= 97) fg = basic(code - 82);
    else if (code >= 40 && code <= 47) bg = basic(code - 40);
    else if (code >= 100 && code <= 107) bg = basic(code - 92);
    else if (code === 39) fg = null;
    else if (code === 49) bg = null;
    else if (code === 38 || code === 48) {
      let colour: string | null = null;
      const form = codes[at + 1];
      if (form === 5) {
        const n = codes[at + 2] ?? -1;
        if (isByte(n)) colour = indexed(n);
        at += 2;
      } else if (form === 2) {
        const rgb = codes.slice(at + 2, at + 5);
        if (rgb.length === 3 && rgb.every(isByte)) colour = `rgb(${rgb})`;
        at += 4;
      }
      if (colour !== null && code === 38) fg = colour;
      else if (colour !== null) bg = colour;
    }
  }
  return { fg, bg, bold };
}

function add(spans: AnsiSpan[], text: string, style: Style) {
  if (text === "") return;
  const last = spans.at(-1);
  if (
    last &&
    last.fg === style.fg &&
    last.bg === style.bg &&
    last.bold === style.bold
  ) {
    last.text += text;
  } else spans.push({ text, ...style });
}

/**
 * The text without its escape sequences, in spans of one style. After a
 * carriage return, what follows on the line replaces the line, as a progress
 * bar expects.
 */
export function ansiSpans(text: string): AnsiSpan[] {
  const spans: AnsiSpan[] = [];
  let line: AnsiSpan[] = [];
  let returned = false;
  let style = PLAIN;
  let from = 0;
  const write = (piece: string) => {
    if (piece === "") return;
    if (returned) line = [];
    returned = false;
    add(line, piece, style);
  };
  const flush = () => {
    for (const span of line) add(spans, span.text, span);
    line = [];
    returned = false;
  };
  for (const match of text.matchAll(TOKEN)) {
    write(text.slice(from, match.index));
    from = match.index + match[0].length;
    if (match[0] === "\r") returned = true;
    else if (match[0] === "\n") {
      flush();
      add(spans, "\n", style);
    } else if (match[2] === "m" && /^[0-9;:]*$/.test(match[1] as string)) {
      style = styled(style, match[1] as string);
    }
  }
  write(text.slice(from));
  flush();
  if (spans.length > MAX_SPANS) {
    const rest = spans.splice(MAX_SPANS);
    spans.push({ text: rest.map((span) => span.text).join(""), ...PLAIN });
  }
  return spans;
}
