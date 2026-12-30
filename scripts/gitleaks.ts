// Fetches the pinned gitleaks release and checks it before running any of it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const VERSION = "8.30.1";
const CHECKSUMS: Record<string, string> = {
  darwin_arm64:
    "b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5",
  darwin_x64:
    "dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709",
  linux_arm64:
    "e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080",
  linux_x64: "551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb",
};

export type GitleaksSource = {
  cacheDir?: string;
  url?: string;
  sha256?: string;
};

// The message is safe to print: it never holds anything from the repository.
export class ScanError extends Error {}

export async function ensureGitleaks(
  source: GitleaksSource = {},
): Promise<string> {
  const platform = `${process.platform}_${process.arch}`;
  const expected = source.sha256 ?? CHECKSUMS[platform];
  if (!expected) throw new ScanError(`no gitleaks checksum for ${platform}`);
  const url =
    source.url ??
    `https://github.com/gitleaks/gitleaks/releases/download/v${VERSION}/gitleaks_${VERSION}_${platform}.tar.gz`;
  const cacheDir =
    source.cacheDir ??
    join(import.meta.dirname, "..", "node_modules", ".cache");
  // The checksum is in the name, so a new pin never reuses an old download.
  const folder = join(
    cacheDir,
    `gitleaks-${VERSION}-${platform}-${expected.slice(0, 12)}`,
  );
  const binary = join(folder, "gitleaks");
  if (existsSync(binary)) return binary;

  let archive: Buffer;
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new ScanError(`HTTP ${response.status}`);
    archive = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    const reason =
      error instanceof ScanError ? error.message : "could not fetch";
    throw new ScanError(`gitleaks download failed: ${reason}`);
  }
  if (createHash("sha256").update(archive).digest("hex") !== expected) {
    throw new ScanError("gitleaks download does not match its checksum");
  }

  await mkdir(cacheDir, { recursive: true });
  const temporary = await mkdtemp(join(cacheDir, "fetch-"));
  try {
    await writeFile(join(temporary, "release.tar.gz"), archive);
    execFileSync(
      "tar",
      ["-xzf", "release.tar.gz", "--no-same-owner", "gitleaks"],
      { cwd: temporary, stdio: "ignore" },
    );
    await rm(join(temporary, "release.tar.gz"));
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
