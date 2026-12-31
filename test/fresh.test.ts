import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BUSY_WAIT,
  Failure,
  getFacts,
  getList,
  getVersions,
} from "../page/src/api.ts";
import {
  createRunner,
  emptySentence,
  findFile,
  keepShown,
  nextComparison,
  openFolders,
  sameFiles,
} from "../page/src/fresh.ts";
import type { Entry, Facts, Target } from "../page/src/model.ts";

test("loads run one at a time, and automatic ones keep apart", async () => {
  let time = 0;
  const loads: { signal: AbortSignal; end: () => void }[] = [];
  const run = createRunner(
    (signal) =>
      new Promise<void>((end) => {
        loads.push({ signal, end });
      }),
    () => time,
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  run("auto");
  run("auto");
  assert.equal(loads.length, 1);
  // Asked for while one runs: one more after it, however often.
  run("manual");
  run("manual");
  assert.equal(loads.length, 1);
  loads[0]?.end();
  await settle();
  assert.equal(loads.length, 2);
  // A replaced load is aborted, and its end changes nothing.
  run("replace");
  assert.equal(loads[1]?.signal.aborted, true);
  assert.equal(loads[2]?.signal.aborted, false);
  loads[1]?.end();
  await settle();
  run("auto");
  assert.equal(loads.length, 3);
  loads[2]?.end();
  await settle();
  time = 1999;
  run("auto");
  assert.equal(loads.length, 3);
  time = 2000;
  run("auto");
  assert.equal(loads.length, 4);
});

test("an automatic load during an old one is not lost", async () => {
  let time = 0;
  const ends: (() => void)[] = [];
  const run = createRunner(
    () => new Promise<void>((end) => ends.push(end)),
    () => time,
  );
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  run("manual");
  time = 5000;
  // Coming back gives two events; one more load for both.
  run("auto");
  run("auto");
  ends[0]?.();
  await settle();
  assert.equal(ends.length, 2);
  run("auto");
  ends[1]?.();
  await settle();
  assert.equal(ends.length, 2);
});

const target = (name: string, ref: string): Target => ({
  name,
  ref,
  remote: false,
});
const main = target("main", "aa");
const other = target("other", "bb");
const facts = (
  targets: Target[],
  kind: Facts["head"]["kind"] = "branch",
): Facts => ({
  folder: "/sample",
  root: "/sample",
  name: "sample",
  head: { kind, name: "topic" },
  operation: null,
  defaultTarget: targets[0]?.ref ?? null,
  targets,
});

test("a reload keeps the comparison, and says when it cannot", () => {
  assert.equal(nextComparison(facts([main]), null).comparison.mode, "branch");
  const uncommitted = { mode: "uncommitted" } as const;
  assert.deepEqual(nextComparison(facts([main]), uncommitted), {
    comparison: uncommitted,
    notice: null,
  });
  const chosen = { mode: "branch", target: other } as const;
  assert.deepEqual(nextComparison(facts([main, other]), chosen), {
    comparison: chosen,
    notice: null,
  });
  const fallen = nextComparison(facts([main]), chosen);
  assert.deepEqual(fallen.comparison, { mode: "branch", target: main });
  assert.match(fallen.notice ?? "", /other is gone.*with main/);
  for (const next of [facts([]), facts([other], "unborn")]) {
    const found = nextComparison(next, chosen);
    assert.equal(found.comparison.mode, "uncommitted");
    assert.match(found.notice ?? "", /uncommitted changes/);
  }
});

const entry = (path: string, state: Entry["state"] = "unchanged"): Entry => ({
  path,
  oldPath: null,
  state,
  untracked: false,
  conflicted: false,
  symlink: false,
  submodule: false,
});

test("lists, chosen files and open folders outlast a reload", () => {
  assert.ok(sameFiles([entry("a")], [entry("a")]));
  assert.ok(!sameFiles([entry("a")], [entry("a", "modified")]));
  assert.ok(!sameFiles([entry("a")], [entry("a"), entry("b")]));

  const files = [entry("a", "deleted"), entry("a", "new"), entry("b")];
  assert.equal(findFile(files, { path: "a", deleted: false }), 1);
  assert.equal(findFile(files, { path: "a", deleted: true }), 0);
  assert.equal(findFile(files, { path: "b", deleted: true }), 2);
  assert.equal(findFile(files, { path: "c", deleted: false }), null);

  // "src" was closed by hand and stays so; "docs" has its first change.
  assert.deepEqual(openFolders(["lib/"], ["src"], ["src", "docs"]), [
    "lib",
    "docs",
  ]);
});

test("what an error leaves, and what an empty pane says", () => {
  assert.ok(keepShown("unreachable", true));
  assert.ok(!keepShown("unreachable", false));
  assert.ok(!keepShown("repository", true));
  assert.match(emptySentence("a/b", 3, 1), /^a\/b is no longer in the list/);
  assert.match(emptySentence(null, 3, 0), /^Nothing changed/);
  assert.equal(emptySentence(null, 0, 0), "There are no files.");
});

async function failure(asking: Promise<unknown>): Promise<Failure> {
  try {
    await asking;
  } catch (error) {
    assert.ok(error instanceof Failure);
    return error;
  }
  return assert.fail("no failure");
}

test("answers that are not data become sentences", async (t) => {
  const answers: (() => Response)[] = [];
  let asked = 0;
  t.mock.method(globalThis, "fetch", async () => {
    asked++;
    const answer = answers.shift();
    if (!answer) throw new TypeError("refused");
    return answer();
  });
  const said = (status: number, body: string) => () =>
    new Response(body, { status });

  assert.match(
    (await failure(getFacts())).message,
    /^Branchpeek is not running/,
  );
  answers.push(said(200, "{"));
  assert.equal((await failure(getFacts())).kind, "malformed");
  answers.push(said(200, '{"snapshot":1}'));
  assert.equal((await failure(getList("list"))).kind, "malformed");
  answers.push(said(404, ""));
  assert.equal((await failure(getFacts())).kind, "gone");
  answers.push(said(409, '{"error":"stale","message":"Moved."}'));
  const stale = await failure(getVersions(1, 0));
  assert.deepEqual([stale.kind, stale.message], ["stale", "Moved."]);

  const gone = new AbortController();
  gone.abort();
  assert.equal((await failure(getFacts(gone.signal))).kind, "aborted");

  // Busy is tried once more, after a wait.
  const busy = said(503, '{"error":"busy","message":"Busy."}');
  t.mock.timers.enable({ apis: ["setTimeout"] });
  answers.push(busy, busy, busy);
  asked = 0;
  const twice = failure(getFacts());
  while (asked < 2) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(BUSY_WAIT);
  }
  assert.equal((await twice).kind, "busy");
  assert.equal(asked, 2);
});

test("a load given up during the busy wait does not try again", async (t) => {
  let asked = 0;
  t.mock.method(globalThis, "fetch", async () => {
    asked++;
    return new Response('{"error":"busy","message":"Busy."}', { status: 503 });
  });
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const given = new AbortController();
  let done = false;
  const asking = failure(getFacts(given.signal)).finally(() => {
    done = true;
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  while (asked < 1) await settle();
  given.abort();
  while (!done) {
    await settle();
    t.mock.timers.tick(BUSY_WAIT);
  }
  assert.equal((await asking).kind, "aborted");
  assert.equal(asked, 1);
});
