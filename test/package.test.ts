// Made-up sample values only: this repository is public.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { packageRelease, releaseName } from "../scripts/package.ts";

const root = mkdtempSync(join(tmpdir(), "package-test-"));
after(() => rmSync(root, { recursive: true, force: true }));
mkdirSync(join(root, "page", "dist"), { recursive: true });
writeFileSync(
  join(root, "Cargo.toml"),
  '[package]\nname = "sample"\nversion = "1.2.3"\n',
);
writeFileSync(join(root, "LICENSE"), "Sample license, invented here.\n");
writeFileSync(join(root, "page", "dist", "notices.txt"), "Sample notices.\n");
const program = join(root, "sample-program");
writeFileSync(program, "#!/bin/sh\necho sample\n");

test("accepted tags pack the archive, its modes, and the sums", (t) => {
  for (const tag of ["v1.2.3", "v1.2.3-rc1"]) {
    const name = releaseName(root, tag);
    assert.equal(name, `branchpeek-${tag.slice(1)}-x86_64-unknown-linux-musl`);
    const outDir = mkdtempSync(join(root, "out-"));
    t.after(() => rmSync(outDir, { recursive: true, force: true }));
    const { archive, sums } = packageRelease(root, tag, program, outDir);
    assert.ok(existsSync(archive));
    // Only the archive and the sums remain: the staging folder is gone.
    assert.deepEqual(readdirSync(outDir).sort(), [
      "SHA256SUMS",
      `${name}.tar.gz`,
    ]);
    assert.match(
      readFileSync(sums, "utf8"),
      new RegExp(`^[0-9a-f]{64}  ${name.replace(/\./g, "\\.")}\\.tar\\.gz\\n$`),
    );
    // Each member is stored once.
    const listing = execFileSync("tar", ["-tzf", archive], {
      encoding: "utf8",
    });
    assert.deepEqual(listing.trimEnd().split("\n"), [
      `${name}/`,
      `${name}/LICENSE`,
      `${name}/NOTICES.txt`,
      `${name}/branchpeek`,
    ]);
    // The archive holds one folder with exactly three files at their modes.
    const extract = mkdtempSync(join(root, "extract-"));
    t.after(() => rmSync(extract, { recursive: true, force: true }));
    execFileSync("tar", ["-xzf", archive, "-C", extract]);
    assert.deepEqual(readdirSync(extract), [name]);
    assert.deepEqual(readdirSync(join(extract, name)).sort(), [
      "LICENSE",
      "NOTICES.txt",
      "branchpeek",
    ]);
    const mode = (file: string) =>
      statSync(join(extract, name, file)).mode & 0o777;
    assert.equal(mode("branchpeek"), 0o755);
    assert.equal(mode("LICENSE"), 0o644);
    assert.equal(mode("NOTICES.txt"), 0o644);
    // sha256sum -c reads the sums file from outDir.
    const check = execFileSync("sha256sum", ["-c", "SHA256SUMS"], {
      cwd: outDir,
      encoding: "utf8",
    });
    assert.equal(check.trim(), `${name}.tar.gz: OK`);
  }
});

test("refused tags write nothing", () => {
  for (const tag of [
    "1.2.3",
    "v1.2.4",
    "v1.2.3-rc0",
    "v1.2.3-beta",
    "v1.2.3-rc1x",
    "../",
  ]) {
    const outDir = join(root, "refused");
    assert.throws(
      () => packageRelease(root, tag, program, outDir),
      /does not fit/,
    );
    assert.ok(!existsSync(outDir), tag);
  }
});

test("missing notices fails and says to build the page", (t) => {
  const bare = mkdtempSync(join(root, "bare-"));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  writeFileSync(join(bare, "Cargo.toml"), '[package]\nversion = "1.2.3"\n');
  writeFileSync(join(bare, "LICENSE"), "Sample license.\n");
  const outDir = join(bare, "out");
  assert.throws(
    () => packageRelease(bare, "v1.2.3", program, outDir),
    /npm run build:page/,
  );
  assert.ok(!existsSync(outDir));
});
