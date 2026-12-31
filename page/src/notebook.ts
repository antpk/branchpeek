// A Jupyter notebook (nbformat 4): what of it is shown. Pure.

export const MAX_CELLS = 500;
export const MAX_OUTPUTS = 2000;
/** Characters of one text output. */
export const MAX_TEXT = 200_000;

export type PictureType =
  "image/png" | "image/jpeg" | "image/gif" | "image/webp";

export type Output = (
  | { kind: "text"; text: string; stream: "stdout" | "stderr" | "result" }
  | { kind: "error"; text: string }
  | { kind: "picture"; type: PictureType; base64: string }
  /** Made by the file: only for the sandboxed frame. */
  | { kind: "html"; html: string; plain: string | null }
  | { kind: "note"; text: string }
) & {
  /** The execution count of a result. */
  count?: number;
};

export type Cell =
  | { kind: "markdown"; source: string }
  | {
      kind: "code";
      source: string;
      count: number | null;
      outputs: Output[];
    }
  | { kind: "raw"; source: string };

export type Notebook = {
  language: string;
  cells: Cell[];
  /** What is left out, or could not be read. */
  cut: string | null;
};

export const NOT_JSON = "This notebook is not valid JSON.";
export const NOT_NOTEBOOK = "This file is not a notebook that can be read.";
export const OTHER_FORMAT =
  "Only notebooks of format 4 are shown, and this one is another format.";
export const TEXT_CUT = `This output is cut after ${MAX_TEXT.toLocaleString("en-US")} characters.`;
export const NOT_RUN = "Scripts and widgets are not run, so this is not shown.";
export const UNKNOWN_OUTPUT =
  "There is output here of a kind that is not shown.";
export const BAD_PICTURE = "A picture here is damaged, so it is not shown.";

const PICTURES: PictureType[] = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Own keys only: a file can name "__proto__" or "constructor". */
const get = (value: unknown, key: string): unknown =>
  isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined;

/** A string, or the lines of one. */
function lines(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return null;
  return value.every((line) => typeof line === "string")
    ? value.join("")
    : null;
}

const countOf = (value: unknown): number | null =>
  Number.isInteger(value) ? (value as number) : null;

/** The base64 without its line breaks, or null if it is not base64. */
function base64(value: unknown): string | null {
  const made = lines(value)?.replace(/\s+/g, "");
  if (!made || made.length % 4 !== 0) return null;
  return /^[A-Za-z0-9+/]*={0,2}$/.test(made) ? made : null;
}

function svgImage(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  const parts: string[] = [];
  for (let at = 0; at < bytes.length; at += 8192) {
    parts.push(String.fromCharCode(...bytes.subarray(at, at + 8192)));
  }
  // Drawn on white, as such a picture is made for.
  return `<img style="display:block;background:#fff" src="data:image/svg+xml;base64,${btoa(parts.join(""))}">`;
}

const note = (text: string): Output => ({ kind: "note", text });

/** A text output, and the sentence after it if it had to be cut. */
function limited(
  output: Extract<Output, { kind: "text" | "error" }>,
): Output[] {
  if (output.text.length <= MAX_TEXT) return [output];
  // Not between the two halves of one character.
  const last = output.text.charCodeAt(MAX_TEXT - 1);
  const end = last >= 0xd800 && last < 0xdc00 ? MAX_TEXT - 1 : MAX_TEXT;
  return [{ ...output, text: output.text.slice(0, end) }, note(TEXT_CUT)];
}

/** The best of what one output offers. */
function shown(data: unknown): Output[] {
  if (!isObject(data)) return [note(UNKNOWN_OUTPUT)];
  let damaged = false;
  for (const type of PICTURES) {
    if (!Object.hasOwn(data, type)) continue;
    const made = base64(data[type]);
    if (made !== null) return [{ kind: "picture", type, base64: made }];
    damaged = true;
  }
  const plain = lines(get(data, "text/plain"));
  const cutPlain = plain === null ? null : plain.slice(0, MAX_TEXT);
  const svg = lines(get(data, "image/svg+xml"));
  if (svg !== null) {
    return [{ kind: "html", html: svgImage(svg), plain: cutPlain }];
  }
  const html = lines(get(data, "text/html"));
  if (html !== null) return [{ kind: "html", html, plain: cutPlain }];
  const asText = (text: string) =>
    limited({ kind: "text", text, stream: "result" });
  for (const type of ["text/markdown", "text/latex"]) {
    const text = lines(get(data, type));
    if (text !== null) return asText(text);
  }
  const runs = Object.keys(data).some(
    (type) =>
      type === "application/javascript" ||
      type.startsWith("application/vnd.jupyter.widget"),
  );
  if (runs) return [note(NOT_RUN)];
  if (plain !== null) return asText(plain);
  return [note(damaged ? BAD_PICTURE : UNKNOWN_OUTPUT)];
}

function readOutput(output: unknown): Output[] {
  const type = get(output, "output_type");
  if (type === "stream") {
    const text = lines(get(output, "text"));
    if (text === null) return [note(UNKNOWN_OUTPUT)];
    const stream = get(output, "name") === "stderr" ? "stderr" : "stdout";
    return limited({ kind: "text", text, stream });
  }
  if (type === "error") {
    const trace = get(output, "traceback");
    let text = Array.isArray(trace)
      ? trace.filter((line) => typeof line === "string").join("\n")
      : "";
    if (text === "") {
      text = [get(output, "ename"), get(output, "evalue")]
        .filter((part) => typeof part === "string" && part !== "")
        .join(": ");
    }
    return limited({ kind: "error", text: text || "Error." });
  }
  if (type !== "execute_result" && type !== "display_data") {
    return [note(UNKNOWN_OUTPUT)];
  }
  const made = shown(get(output, "data"));
  const count = countOf(get(output, "execution_count"));
  if (type === "execute_result" && count !== null && made[0]) {
    made[0] = { ...made[0], count };
  }
  return made;
}

export function parseNotebook(text: string): { sentence: string } | Notebook {
  let book: unknown;
  try {
    book = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch {
    return { sentence: NOT_JSON };
  }
  if (!isObject(book)) return { sentence: NOT_NOTEBOOK };
  const format = get(book, "nbformat");
  if (
    Object.hasOwn(book, "worksheets") ||
    (typeof format === "number" && format !== 4)
  ) {
    return { sentence: OTHER_FORMAT };
  }
  const all = get(book, "cells");
  if (format !== 4 || !Array.isArray(all)) return { sentence: NOT_NOTEBOOK };

  const metadata = get(book, "metadata");
  const language =
    [
      get(get(metadata, "language_info"), "name"),
      get(get(metadata, "kernelspec"), "language"),
    ].find((name) => typeof name === "string" && name !== "") ?? "python";

  const cells: Cell[] = [];
  let outputs = 0;
  let droppedOutputs = false;
  let unread = false;
  for (const cell of all.slice(0, MAX_CELLS)) {
    const kind = get(cell, "cell_type");
    const source = lines(get(cell, "source"));
    if (
      source === null ||
      (kind !== "code" && kind !== "markdown" && kind !== "raw")
    ) {
      unread = true;
      continue;
    }
    if (kind !== "code") {
      cells.push({ kind, source });
      continue;
    }
    const given = get(cell, "outputs");
    const made: Output[] = [];
    if (Array.isArray(given)) {
      for (const output of given) {
        if (outputs >= MAX_OUTPUTS) {
          droppedOutputs = true;
          break;
        }
        outputs++;
        made.push(...readOutput(output));
      }
    } else if (given !== undefined) unread = true;
    const count = countOf(get(cell, "execution_count"));
    cells.push({ kind, source, count, outputs: made });
  }

  const cuts: string[] = [];
  const say = (n: number) => n.toLocaleString("en-US");
  if (all.length > MAX_CELLS) {
    cuts.push(
      `${say(all.length)} cells; the first ${say(MAX_CELLS)} are shown.`,
    );
  }
  if (droppedOutputs) {
    cuts.push(`Only the first ${say(MAX_OUTPUTS)} outputs are shown.`);
  }
  if (unread) cuts.push("Parts of this notebook could not be read.");
  return {
    language: language as string,
    cells,
    cut: cuts.length ? cuts.join(" ") : null,
  };
}
