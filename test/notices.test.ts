import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  grammarNotices,
  packageNotice,
  standardLibraryNotice,
} from "../scripts/notices.ts";

test("a package with no licence text stops the build", () => {
  const folder = mkdtempSync(join(tmpdir(), "bp-notices-"));
  try {
    const manifest = { name: "made-up", version: "1.0.0", license: "MIT" };
    writeFileSync(join(folder, "package.json"), JSON.stringify(manifest));
    assert.throws(() => packageNotice(folder), /no licence text.*made-up/);
    writeFileSync(join(folder, "LICENSE.md"), "Sample licence\n");
    writeFileSync(join(folder, "NOTICE"), "Sample notice\n");
    assert.match(
      packageNotice(folder),
      /made-up 1\.0\.0 \(MIT\)[\s\S]*Sample licence[\s\S]*Sample notice/,
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("only the bundled grammars' notices are kept", () => {
  const bar = "=".repeat(40);
  const collected = `Intro\n${bar}\nFiles:   one.json, two.json\nFirst\n${bar}\nFiles:   three.json\nSecond\n`;
  const notice = grammarNotices(["two", "yaml"], collected);
  assert.match(notice, /First/);
  assert.match(notice, /Files: +yaml\.json/);
  assert.doesNotMatch(notice, /Second|Intro/);
  assert.throws(() => grammarNotices(["four"], collected), /grammar four/);
});

test("an Apache licence that is not there stops the build", () => {
  const root = mkdtempSync(join(tmpdir(), "bp-notices-"));
  try {
    const folder = join(root, "node_modules/@pierre/diffs");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "LICENSE.md"), "Sample licence\n");
    assert.throws(() => standardLibraryNotice(root), /no Apache licence/);
  } finally {
    rmSync(root, { recursive: true });
  }
});
