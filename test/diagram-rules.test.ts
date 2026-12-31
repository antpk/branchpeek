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
