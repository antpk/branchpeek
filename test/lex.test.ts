import assert from "node:assert/strict";
import { test } from "node:test";
import { createLexer, type Lexing } from "../page/src/lex.ts";

/** Workers that answer only when told to. */
function workers() {
  const made: (Lexing & { asked: string[]; ended: boolean })[] = [];
  const start = () => {
    const worker = {
      asked: [] as string[],
      ended: false,
      onmessage: null,
      onmessageerror: null,
      onerror: null,
      postMessage(source: string) {
        worker.asked.push(source);
      },
      terminate() {
        worker.ended = true;
      },
    } as Lexing & { asked: string[]; ended: boolean };
    made.push(worker);
    return worker;
  };
  return { made, start };
}

const answer = (worker: Lexing | undefined, tokens: unknown) =>
  worker?.onmessage?.({ data: { tokens } } as MessageEvent);
const turn = () => new Promise((done) => setImmediate(done));
const never = new AbortController().signal;

test("one worker lexes one document after another", async () => {
  const { made, start } = workers();
  const lex = createLexer(start, 60_000);
  const first = lex("a", never);
  const second = lex("b", never);
  await turn();
  assert.deepEqual(made[0]?.asked, ["a"], "the next waits its turn");
  answer(made[0], ["A"]);
  assert.deepEqual(await first, ["A"]);
  await turn();
  answer(made[0], null);
  assert.equal(await second, null);
  assert.deepEqual(made[0]?.asked, ["a", "b"]);
  assert.equal(made.length, 1);
  assert.equal(made[0]?.ended, false);
});

test("a slow or broken worker is ended, and the next starts anew", async () => {
  const { made, start } = workers();
  const lex = createLexer(start, 10);
  assert.equal(await lex("slow", never), null);
  assert.equal(made[0]?.ended, true);
  for (const event of ["onerror", "onmessageerror"] as const) {
    const asked = lex("broken", never);
    await turn();
    made.at(-1)?.[event]?.({} as never);
    assert.equal(await asked, null, event);
    assert.equal(made.at(-1)?.ended, true, event);
  }
  assert.equal(made.length, 3);
  const none = createLexer(() => {
    throw new Error("no workers here");
  }, 10);
  assert.equal(await none("a", never), null);
});

test("an aborted view leaves no work behind", async () => {
  const { made, start } = workers();
  const lex = createLexer(start, 60_000);
  const view = new AbortController();
  const both = Promise.allSettled([
    lex("old", view.signal),
    lex("new", view.signal),
  ]);
  await turn();
  view.abort();
  assert.deepEqual(
    (await both).map((one) => one.status),
    ["rejected", "rejected"],
  );
  assert.equal(made[0]?.ended, true);
  assert.deepEqual(
    made.flatMap((worker) => worker.asked),
    ["old"],
  );
  const next = lex("next", never);
  await turn();
  answer(made[1], []);
  assert.deepEqual(await next, []);
});
