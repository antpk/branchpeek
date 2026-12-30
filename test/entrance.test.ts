import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

// Needs `npm run build:page` first.
const script = readFileSync(
  new URL("../page/dist/open.js", import.meta.url),
  "utf8",
);
const settle = () => new Promise((resolve) => setImmediate(resolve));

type Asked = {
  path: string;
  signal: AbortSignal | undefined;
  answer(data: object): void;
};

/** Runs the entrance's script against a made-up page and server. */
function open() {
  const asked: Asked[] = [];
  const moved: string[] = [];
  let seen = () => {};
  const element = () => ({ append() {}, addEventListener() {} });
  const document = {
    visibilityState: "visible",
    title: "",
    body: { replaceChildren() {} },
    createElement: element,
    getElementById: () => null,
    addEventListener: (_: string, listener: () => void) => {
      seen = listener;
    },
  };
  runInNewContext(script, {
    document,
    location: { replace: (url: string) => moved.push(url) },
    AbortController,
    Date,
    fetch: (path: string, init: { signal?: AbortSignal }) =>
      new Promise((resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("gone")));
        asked.push({
          path,
          signal: init.signal,
          answer: (data) =>
            resolve({ ok: true, json: () => Promise.resolve(data) }),
        });
      }),
  });
  const turn = async (state: "visible" | "hidden") => {
    document.visibilityState = state;
    seen();
    await settle();
  };
  return { asked, moved, turn };
}

test("the entrance goes where the server says", async () => {
  const { asked, moved } = open();
  assert.equal(asked[0]?.path, "enter");
  asked[0]?.answer({ go: "sample/" });
  await settle();
  assert.deepEqual(moved, ["sample/"]);
  assert.equal(asked.length, 1);
});

test("a list listens, then goes", async () => {
  const { asked, moved } = open();
  asked[0]?.answer({ list: [], since: 3 });
  await settle();
  assert.equal(asked[1]?.path, "listen/3");
  asked[1]?.answer({ go: "sample/" });
  await settle();
  assert.deepEqual(moved, ["sample/"]);
});

test("a hidden tab gives up its request, and asks again when seen", async () => {
  const { asked, moved, turn } = open();
  asked[0]?.answer({ list: [], since: 3 });
  await settle();
  await turn("hidden");
  assert.equal(asked[1]?.signal?.aborted, true);
  assert.equal(asked.length, 2);
  await turn("visible");
  assert.equal(asked[2]?.path, "listen/3");
  // Its time is up: that was the one answer.
  asked[2]?.answer({});
  await settle();
  await turn("hidden");
  await turn("visible");
  assert.equal(asked.length, 3);
  assert.deepEqual(moved, []);
});
