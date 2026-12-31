import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BAD_PICTURE,
  MAX_CELLS,
  MAX_OUTPUTS,
  MAX_TEXT,
  NOT_JSON,
  NOT_NOTEBOOK,
  NOT_RUN,
  type Notebook,
  OTHER_FORMAT,
  type Output,
  parseNotebook,
  TEXT_CUT,
  UNKNOWN_OUTPUT,
} from "../page/src/notebook.ts";

const book = (cells: unknown[], rest: object = {}) =>
  JSON.stringify({ nbformat: 4, metadata: {}, cells, ...rest });

function read(text: string): Notebook {
  const made = parseNotebook(text);
  assert.ok("cells" in made, "a sentence instead");
  return made;
}

const code = (outputs: unknown[]) => ({
  cell_type: "code",
  execution_count: 3,
  source: ["a = 1\n", "a"],
  outputs,
});

function outputs(...given: unknown[]): Output[] {
  const cell = read(book([code(given)])).cells[0];
  assert.ok(cell?.kind === "code");
  return cell.outputs;
}

const display = (data: unknown) => ({ output_type: "display_data", data });

test("cells, their source and the language", () => {
  const made = read(
    book(
      [
        { cell_type: "markdown", source: "# Title" },
        code([]),
        { cell_type: "raw", source: [] },
      ],
      { metadata: { kernelspec: { language: "julia" } } },
    ),
  );
  assert.equal(made.language, "julia");
  assert.equal(made.cut, null);
  assert.deepEqual(made.cells, [
    { kind: "markdown", source: "# Title" },
    { kind: "code", source: "a = 1\na", count: 3, outputs: [] },
    { kind: "raw", source: "" },
  ]);
  const named = { metadata: { language_info: { name: "r" } } };
  assert.equal(read(book([], named)).language, "r");
  assert.equal(read(book([])).language, "python");
});

test("streams, errors and results", () => {
  const path = ["", "srv", "made-up", "a.py"].join("/");
  assert.deepEqual(
    outputs(
      { output_type: "stream", name: "stderr", text: ["a\n", "b"] },
      { output_type: "error", traceback: [`File ${path}`, "Oops"] },
      { output_type: "error", ename: "KeyError", evalue: "'x'" },
      {
        output_type: "execute_result",
        execution_count: 7,
        data: { "text/plain": "1" },
      },
    ),
    [
      { kind: "text", text: "a\nb", stream: "stderr" },
      { kind: "error", text: `File ${path}\nOops` },
      { kind: "error", text: "KeyError: 'x'" },
      { kind: "text", text: "1", stream: "result", count: 7 },
    ],
  );
});

test("the best of what an output offers", () => {
  const all = {
    "text/plain": "p",
    "text/latex": "l",
    "text/markdown": "m",
    "text/html": ["<b>", "h</b>"],
    "image/svg+xml": "<svg>é</svg>",
    "image/png": "AAAA\n",
  };
  const best = (...drop: string[]) =>
    outputs(
      display(
        Object.fromEntries(
          Object.entries(all).filter(([type]) => !drop.includes(type)),
        ),
      ),
    )[0];
  assert.deepEqual(best(), {
    kind: "picture",
    type: "image/png",
    base64: "AAAA",
  });
  const svg = best("image/png");
  assert.ok(svg?.kind === "html" && svg.plain === "p");
  const source = /^<img [^>]*src="data:image\/svg\+xml;base64,([^"]+)">$/.exec(
    svg.html,
  )?.[1];
  assert.equal(Buffer.from(source ?? "", "base64").toString(), "<svg>é</svg>");
  assert.deepEqual(best("image/png", "image/svg+xml"), {
    kind: "html",
    html: "<b>h</b>",
    plain: "p",
  });
  const textual = ["image/png", "image/svg+xml", "text/html"];
  for (const want of ["m", "l", "p"]) {
    assert.deepEqual(best(...textual), {
      kind: "text",
      text: want,
      stream: "result",
    });
    textual.push(want === "m" ? "text/markdown" : "text/latex");
  }
});

test("what is not run or not known gets a note", () => {
  const says = (data: unknown) => {
    const made = outputs(display(data))[0];
    return made?.kind === "note" ? made.text : made?.kind;
  };
  assert.equal(says({ "application/javascript": "x()" }), NOT_RUN);
  const widget = "application/vnd.jupyter.widget-view+json";
  assert.equal(says({ [widget]: {}, "text/plain": "W()" }), NOT_RUN);
  assert.equal(says({ "application/x-made-up": "x" }), UNKNOWN_OUTPUT);
  assert.equal(says({ "image/png": "not base64!" }), BAD_PICTURE);
  assert.equal(says({ "image/png": "AA=A" }), BAD_PICTURE);
  assert.equal(says({ "image/png": "?", "text/plain": "p" }), "text");
  assert.equal(says(null), UNKNOWN_OUTPUT);
});

test("files that are no notebook get a sentence", () => {
  const says = (text: string) => {
    const made = parseNotebook(text);
    return "sentence" in made ? made.sentence : "";
  };
  assert.equal(says("{"), NOT_JSON);
  for (const text of ["null", "[]", "3", "{}", '{"nbformat":4,"cells":{}}']) {
    assert.equal(says(text), NOT_NOTEBOOK, text);
  }
  assert.equal(says('{"nbformat":3,"cells":[]}'), OTHER_FORMAT);
  assert.equal(says('{"worksheets":[]}'), OTHER_FORMAT);
});

test("wrong shapes are skipped or said, never thrown", () => {
  const odd: unknown[] = [null, 1, "x", [], {}, { toString: 1 }, ["a", 2]];
  for (const value of odd) {
    const made = read(
      book(
        [
          value,
          { cell_type: value, source: "a" },
          { cell_type: "code", source: value, outputs: value },
          { ...code([value]), execution_count: value },
          code([
            { output_type: value },
            { output_type: "stream", name: value, text: value },
            { output_type: "error", traceback: value, ename: value },
            display({ "text/html": value, "image/png": value }),
          ]),
        ],
        { metadata: value },
      ),
    );
    assert.equal(made.language, "python");
    assert.equal(made.cut, "Parts of this notebook could not be read.");
  }
  const proto = `{"nbformat":4,"cells":[],"__proto__":{"worksheets":[]},"metadata":{"__proto__":{"language_info":{"name":"x"}}}}`;
  assert.equal(read(proto).language, "python");
  assert.equal(
    outputs(display(JSON.parse('{"__proto__":{"text/plain":"x"}}')))[0]?.kind,
    "note",
  );
});

test("past the caps, it is cut and said", () => {
  const cells = Array.from({ length: MAX_CELLS + 1 }, () => ({
    cell_type: "raw",
    source: "",
  }));
  const made = read(book(cells));
  assert.equal(made.cells.length, MAX_CELLS);
  assert.equal(made.cut, "501 cells; the first 500 are shown.");

  const stream = { output_type: "stream", text: "a" };
  const many = read(
    book([code(Array(MAX_OUTPUTS).fill(stream)), code([stream])]),
  );
  assert.equal(many.cut, "Only the first 2,000 outputs are shown.");
  assert.deepEqual(many.cells[1]?.kind === "code" && many.cells[1].outputs, []);

  const long = outputs({
    output_type: "stream",
    text: "a".repeat(MAX_TEXT + 1),
  });
  assert.equal(long[0]?.kind === "text" && long[0].text.length, MAX_TEXT);
  assert.deepEqual(long[1], { kind: "note", text: TEXT_CUT });
});

test("2 MB of any shape is read quickly", () => {
  const size = 2 * 1024 * 1024;
  const start = performance.now();
  for (const data of [`${"A".repeat(size)}!`, " \n".repeat(size / 2)]) {
    outputs(display({ "image/png": data }));
  }
  outputs(display({ "image/svg+xml": "x".repeat(size) }));
  assert.ok(performance.now() - start < 5000);
});
