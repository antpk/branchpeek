// The pinned browser's download check, without network.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { crc32 } from "node:zlib";
import { ensureBrowser } from "../scripts/browser.ts";

const scratch = mkdtempSync(join(tmpdir(), "browser-download-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** A zip archive of one file, not compressed. */
function zip(name: string, content: Buffer): Buffer {
  const path = Buffer.from(name);
  // What the file's own header and the archive's list both say of it.
  const facts = Buffer.alloc(26);
  facts.writeUInt16LE(20, 0); // the version needed
  facts.writeUInt32LE(crc32(content), 10);
  facts.writeUInt32LE(content.length, 14);
  facts.writeUInt32LE(content.length, 18);
  facts.writeUInt16LE(path.length, 22);
  const signature = (kind: number) => Buffer.from([0x50, 0x4b, kind, kind + 1]);
  const file = Buffer.concat([signature(3), facts, path, content]);
  // Made by the same version; no comment, attributes or offset.
  const listed = Buffer.concat([
    signature(1),
    Buffer.from([20, 0]),
    facts,
    Buffer.alloc(14),
    path,
  ]);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(1, 4);
  end.writeUInt16LE(1, 6);
  end.writeUInt32LE(listed.length, 8);
  end.writeUInt32LE(file.length, 12);
  return Buffer.concat([file, listed, signature(5), end]);
}

const dataUrl = (bytes: Buffer) => `data:;base64,${bytes.toString("base64")}`;

test("a browser download with the wrong checksum is refused", async () => {
  const cacheDir = join(scratch, "wrong");
  await assert.rejects(
    ensureBrowser({
      path: "",
      cacheDir,
      url: dataUrl(Buffer.from("not the browser")),
    }),
    /does not match its checksum/,
  );
  // Nothing was written, so nothing of it can ever be run.
  assert.throws(() => readdirSync(cacheDir), { code: "ENOENT" });
});

test("a download with the right checksum is unpacked and kept", async () => {
  const names: Record<string, string> = {
    "linux x64": "linux64",
    "darwin arm64": "mac-arm64",
    "darwin x64": "mac-x64",
  };
  const platform = names[`${process.platform} ${process.arch}`];
  if (!platform) return;
  const archive = zip(
    `chrome-headless-shell-${platform}/chrome-headless-shell`,
    Buffer.from("stand-in\n"),
  );
  const source = {
    path: "",
    cacheDir: join(scratch, "right"),
    url: dataUrl(archive),
    sha256: createHash("sha256").update(archive).digest("hex"),
  };
  const binary = await ensureBrowser(source);
  assert.equal(readFileSync(binary, "utf8"), "stand-in\n");
  // A second time it comes from the cache.
  assert.equal(await ensureBrowser({ ...source, url: "data:," }), binary);
  // A folder left without its program is replaced.
  rmSync(binary);
  assert.equal(await ensureBrowser(source), binary);
  assert.equal(readFileSync(binary, "utf8"), "stand-in\n");
});

test("a browser of one's own is used as it is", async () => {
  assert.equal(
    await ensureBrowser({ path: "/made-up/browser" }),
    "/made-up/browser",
  );
});
