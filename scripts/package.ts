// Packs a release archive and its checksum for one tag. Usage:
//   node scripts/package.ts <tag> <program> <outDir>
// The tag must be v<version> or v<version>-rc<n>, where <version> is the
// [package] version in the Cargo.toml at the repository root.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const patternEscape = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The [package] version from the Cargo.toml at root, or an error.
export function readVersion(root: string): string {
  let section = "";
  for (const line of readFileSync(join(root, "Cargo.toml"), "utf8").split(
    "\n",
  )) {
    const header = line.match(/^\[(.+)\]\s*$/);
    if (header) {
      section = header[1];
      continue;
    }
    if (section !== "package") continue;
    const version = line.match(/^version\s*=\s*"([^"]+)"\s*$/);
    if (version) return version[1];
  }
  throw new Error("no [package] version in Cargo.toml");
}

// The archive name a tag packs as, or an error when the tag does not fit.
export function releaseName(root: string, tag: string): string {
  const version = readVersion(root);
  const pattern = new RegExp(`^v${patternEscape(version)}(-rc[1-9][0-9]*)?$`);
  if (!pattern.test(tag)) {
    throw new Error(
      `tag ${JSON.stringify(tag)} does not fit v<version> or v<version>-rc<n> for version ${version}`,
    );
  }
  return `branchpeek-${tag.slice(1)}-x86_64-unknown-linux-musl`;
}

// Writes <outDir>/<name>.tar.gz and <outDir>/SHA256SUMS, and returns both.
export function packageRelease(
  root: string,
  tag: string,
  program: string,
  outDir: string,
) {
  // A refused tag fails here, before anything is written.
  const name = releaseName(root, tag);
  const license = join(root, "LICENSE");
  const notices = join(root, "page", "dist", "notices.txt");
  if (!existsSync(program)) throw new Error(`program not found: ${program}`);
  if (!existsSync(license))
    throw new Error("LICENSE is missing at the repository root");
  if (!existsSync(notices))
    throw new Error("page/dist/notices.txt is missing; run npm run build:page");
  const files = [
    { from: program, name: "branchpeek", mode: 0o755 },
    { from: license, name: "LICENSE", mode: 0o644 },
    { from: notices, name: "NOTICES.txt", mode: 0o644 },
  ];
  mkdirSync(outDir, { recursive: true });
  const stage = mkdtempSync(join(outDir, ".package-"));
  try {
    const folder = join(stage, name);
    mkdirSync(folder);
    for (const file of files) {
      copyFileSync(file.from, join(folder, file.name));
      chmodSync(join(folder, file.name), file.mode);
    }
    // Fixed owner and group, and members in name order. The folder is named
    // alone: naming its files too would store each a second time.
    const archive = join(outDir, `${name}.tar.gz`);
    const tar = spawnSync(
      "tar",
      [
        "-czf",
        archive,
        "--owner=0",
        "--group=0",
        "--sort=name",
        "-C",
        stage,
        name,
      ],
      { encoding: "utf8" },
    );
    if (tar.status !== 0)
      throw new Error(
        `tar failed: ${tar.error?.message ?? (tar.stderr.trim() || tar.status)}`,
      );
    const hex = createHash("sha256")
      .update(readFileSync(archive))
      .digest("hex");
    const sums = join(outDir, "SHA256SUMS");
    writeFileSync(sums, `${hex}  ${name}.tar.gz\n`);
    return { archive, sums };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (import.meta.main !== false) {
  const [tag, program, outDir] = process.argv.slice(2);
  if (!tag || !program || !outDir) {
    console.log("usage: node scripts/package.ts <tag> <program> <outDir>");
    process.exitCode = 1;
  } else {
    try {
      const { archive, sums } = packageRelease(".", tag, program, outDir);
      console.log(`wrote ${archive}`);
      console.log(`wrote ${sums}`);
    } catch (error) {
      console.log(`package: ${error instanceof Error ? error.message : error}`);
      process.exitCode = 1;
    }
  }
}
