import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BROKEN_TABLE,
  delimiterFor,
  MAX_COLUMNS,
  MAX_ROWS,
  parseTable,
  rowLimit,
  tableNotes,
  tableSide,
} from "../page/src/csv.ts";

const rows = (text: string, delimiter: "," | "\t" = ",") =>
  parseTable(text, delimiter).rows;

test("quotes hold delimiters, quotes and line breaks", () => {
  assert.deepEqual(rows('a,"b,c","say ""hi"""\n'), [["a", "b,c", 'say "hi"']]);
  assert.deepEqual(rows('"x\ny","x\r\ny","x\ry"'), [["x\ny", "x\ny", "x\ny"]]);
  assert.deepEqual(rows('"",a"b,"c"d\n'), [["", 'a"b', "cd"]]);
  assert.deepEqual(rows('a\t"b\tc"\td,e', "\t"), [["a", "b\tc", "d,e"]]);
  assert.equal(delimiterFor("a.TSV"), "\t");
  assert.equal(delimiterFor("a.csv"), ",");
});

test("every line end ends a row, and the last one starts none", () => {
  const two = [["a"], ["b"]];
  for (const text of ["a\nb", "a\r\nb\r\n", "a\rb\r", "\uFEFFa\nb\n"]) {
    assert.deepEqual(rows(text), two, JSON.stringify(text));
  }
  assert.deepEqual(rows('\uFEFF"a"'), [["a"]]);
  assert.deepEqual(rows("a\n\nb"), [["a"], [""], ["b"]]);
  assert.deepEqual(rows("a,"), [["a", ""]]);
  assert.deepEqual(rows(""), []);
});

test("ragged rows are counted to the widest, and not padded here", () => {
  const made = parseTable("a\nb,c,d\ne,f", ",");
  assert.equal(made.columnCount, 3);
  assert.deepEqual(made.rows, [["a"], ["b", "c", "d"], ["e", "f"]]);
});

test("an unclosed quote shows what there is, and says so", () => {
  const made = parseTable('a,b\nc,"d\ne""', ",");
  assert.equal(made.broken, true);
  assert.deepEqual(made.rows, [
    ["a", "b"],
    ["c", 'd\ne"'],
  ]);
  assert.deepEqual(tableNotes(made), [BROKEN_TABLE]);
  assert.equal(parseTable('a,"b"', ",").broken, false);
});

test("past the caps, rows and columns are only counted", () => {
  const wide = `${"x,".repeat(MAX_COLUMNS)}y\n`;
  const made = parseTable(`h\n${"1\n".repeat(MAX_ROWS + 4)}${wide}`, ",");
  assert.equal(made.rows.length, MAX_ROWS + 1);
  assert.equal(made.rowCount, MAX_ROWS + 6);
  assert.equal(made.columnCount, MAX_COLUMNS + 1);
  assert.deepEqual(tableNotes(made), [
    "1,005 rows under the header; the first 200 are shown.",
    "101 columns; the first 100 are shown.",
  ]);
  assert.equal(rows(wide)[0]?.length, MAX_COLUMNS);
  const exact = parseTable(`h\n${"1\n".repeat(MAX_ROWS)}`, ",");
  assert.deepEqual(tableNotes(exact), []);
});

test("2 MB of any shape is parsed quickly", () => {
  const size = 2 * 1024 * 1024;
  const start = performance.now();
  for (const piece of ["a,", "\n", '""', '"a",', "\r"]) {
    parseTable(piece.repeat(size / piece.length), ",");
  }
  assert.ok(performance.now() - start < 5000);
});

test("a side that is no table gets a sentence", () => {
  const says = (version: Parameters<typeof tableSide>[0]) => {
    const made = tableSide(version);
    return "sentence" in made ? made.sentence : "";
  };
  assert.match(says({ type: "missing" }), /Not there/);
  assert.match(says({ type: "symlink", target: "b" }), /link to b/);
  assert.match(says({ type: "submodule", commit: null }), /submodule/);
  assert.match(says({ type: "too_large", size: 3, limit: 2 }), /Too large/);
  assert.match(says({ type: "binary", size: 9 }), /Binary/);
  assert.match(says({ type: "not_utf8", size: 9 }), /UTF-8/);
  assert.equal(says({ type: "text", text: "" }), "Empty file.");
  assert.equal(says({ type: "text", text: "\uFEFF" }), "Empty file.");
  assert.deepEqual(tableSide({ type: "text", text: "a" }), { text: "a" });
});

test("a wide table gets fewer rows", () => {
  assert.equal(rowLimit(0), 1000);
  assert.equal(rowLimit(20), 1000);
  assert.equal(rowLimit(100), 200);
  assert.equal(rowLimit(500), 200);
});
