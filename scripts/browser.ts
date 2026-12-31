// Fetches the pinned browser for the browser tests and checks it before running
// any of it. It is a test tool only: nothing of it goes into the program.
//
// Source: `chrome-headless-shell` from Google's Chrome for Testing downloads,
// https://googlechromelabs.github.io/chrome-for-testing/
// Licence: the archive's LICENSE.headless_shell holds Chromium's 3-clause BSD
// licence, followed by the licences of the third-party code inside it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const VERSION = "159.0.8154.112";

// SHA-256 of each official archive.
const PLATFORMS: Record<string, { name: string; sha256: string }> = {
  linux_x64: {
    name: "linux64",
    sha256: "698e182d4e1144476a76e1453057a7cd8b4a5532270ff8813942df620b02a802",
  },
  darwin_arm64: {
    name: "mac-arm64",
    sha256: "8f64b835cbc04ab0a6f6cf014fcf5b1acd97bc386045e96d5e3d8fddc9714a54",
  },
  darwin_x64: {
    name: "mac-x64",
    sha256: "07deeee4d25bd2e561f7c5c215dd777e0d691f2088956f73d473323a8d3075a8",
  },
};

export type BrowserSource = {
  cacheDir?: string;
  url?: string;
  sha256?: string;
  /** A browser to use as it is; by default `BRANCHPEEK_BROWSER`. */
  path?: string;
};

export async function ensureBrowser(
  source: BrowserSource = {},
): Promise<string> {
  const own = source.path ?? process.env.BRANCHPEEK_BROWSER;
  if (own) return own;
  const platform = `${process.platform}_${process.arch}`;
  const pinned = PLATFORMS[platform];
  if (!pinned) {
    throw new Error(
      `no pinned browser for ${platform}: set BRANCHPEEK_BROWSER to one`,
    );
  }
  const expected = source.sha256 ?? pinned.sha256;
  const archiveName = `chrome-headless-shell-${pinned.name}`;
  const url =
    source.url ??
    `https://storage.googleapis.com/chrome-for-testing-public/${VERSION}/${pinned.name}/${archiveName}.zip`;
  const cacheDir =
    source.cacheDir ??
    join(import.meta.dirname, "..", "node_modules", ".cache");
  // The checksum is in the name, so a new pin never reuses an old download.
  const folder = join(
    cacheDir,
    `chrome-${VERSION}-${platform}-${expected.slice(0, 12)}`,
  );
  const binary = join(folder, archiveName, "chrome-headless-shell");
  if (existsSync(binary)) return binary;

  let archive: Buffer;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(300_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    archive = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    throw new Error("browser download failed", { cause: error });
  }
  if (createHash("sha256").update(archive).digest("hex") !== expected) {
    throw new Error("browser download does not match its checksum");
  }

  await mkdir(cacheDir, { recursive: true });
  const temporary = await mkdtemp(join(cacheDir, "fetch-"));
  try {
    await writeFile(join(temporary, "browser.zip"), archive);
    // Present on ubuntu-24.04 and on macOS.
    execFileSync("unzip", ["-q", "browser.zip"], {
      cwd: temporary,
      stdio: "ignore",
    });
    await rm(join(temporary, "browser.zip"));
    // A folder left without its program would stop the rename every time.
    if (!existsSync(binary)) {
      await rm(folder, { recursive: true, force: true });
    }
    try {
      await rename(temporary, folder);
    } catch (error) {
      // Another process got there first; its copy passed the same check.
      if (!existsSync(binary)) throw error;
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return binary;
}
