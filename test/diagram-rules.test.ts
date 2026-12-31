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
