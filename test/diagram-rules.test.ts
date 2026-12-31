import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_TEXT, readReply, tooLarge } from "../page/src/diagram-rules.ts";

test("a frame may say two things only", () => {
  assert.equal(readReply({ state: "failed" }), "failed");
  assert.deepEqual(readReply({ state: "ok", height: 30.2 }), { height: 31 });
  assert.deepEqual(readReply({ state: "ok", height: -5 }), { height: 20 });
  assert.deepEqual(readReply({ state: "ok", height: 1e9 }), { height: 4000 });
  for (const data of [
    null,
    "ok",
    {},
    { state: "ok" },
    { state: "ok", height: "3" },
    { state: "ok", height: Number.NaN },
    { state: "ok", height: 3, more: 1 },
    { state: "failed", why: "x" },
  ]) {
    assert.equal(readReply(data), null, JSON.stringify(data));
  }
});

test("a source over the limit is not drawn", () => {
  assert.equal(tooLarge("a ".repeat(MAX_TEXT / 2)), false);
  assert.equal(tooLarge("a ".repeat(MAX_TEXT / 2 + 1)), true);
  assert.equal(tooLarge("a\n".repeat(599)), false);
  assert.equal(tooLarge("a\n".repeat(600)), true);
  assert.equal(tooLarge("a;".repeat(600)), true);
  assert.equal(tooLarge(`mindmap\n${" a\n".repeat(150)}`), false);
  assert.equal(tooLarge(`mindmap\n${" a\n".repeat(200)}`), true);
  assert.equal(tooLarge("a".repeat(2000)), false);
  assert.equal(tooLarge("a".repeat(2001)), true);
});

test("a block diagram's numbers and blocks on one line are limited", () => {
  const block = (body: string) => tooLarge(`block-beta\n  ${body}`);
  assert.equal(block("columns 3\n  a space:2 b:3"), false);
  assert.equal(block('a["port:8080"]'), false);
  for (const body of [
    "a space:100000000 b",
    "a:1000 b",
    "columns 1000",
    "space:999 ".repeat(2),
    "a ".repeat(600),
    "a(x)".repeat(600),
  ]) {
    assert.equal(block(body), true, body.slice(0, 40));
  }
  // Another kind of diagram may hold such a number.
  assert.equal(tooLarge("pie\n  title a:100000"), false);
});

test("what `&` separates counts as statements", () => {
  const nodes = (count: number) =>
    `flowchart LR\n  ${Array.from({ length: count }, (_, i) => `n${i}`).join(" & ")}`;
  assert.equal(tooLarge(nodes(500)), false);
  assert.equal(tooLarge(nodes(2500)), true);
});

test("only the header line says what kind of diagram it is", () => {
  const mindmap = `mindmap\n${" a\n".repeat(200)}`;
  const before = [
    "",
    "\n  \n",
    "%% a comment\n",
    '%%{init: {"theme": "dark"}}%%\n',
    '%%{\n  init: {"theme": "dark"}\n}%%\n',
    "---\ntitle: Made up\n---\n",
    "---\r\nconfig:\r\n  note: |\r\n    ---\r\n---\r\n",
  ];
  for (const start of before) {
    const said = JSON.stringify(start);
    assert.equal(tooLarge(`${start}block-beta\n  a:1000`), true, said);
    assert.equal(tooLarge(`${start}block\n  a:1000`), true, said);
    assert.equal(tooLarge(`${start}${mindmap}`), true, said);
  }
  const flowchart = (body: string) => tooLarge(`flowchart LR\n  ${body}`);
  assert.equal(flowchart("block --> a[port:8080]"), false);
  assert.equal(flowchart("block-beta --> a[port:8080]"), false);
  const lines = "  a --> b\n".repeat(300);
  assert.equal(flowchart(`mindmap --> a\n${lines}`), false);
  const titled = `---\ntitle: |\n  mindmap\n---\nflowchart LR\n${lines}`;
  assert.equal(tooLarge(titled), false);
});
