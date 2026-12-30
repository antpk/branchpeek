// This repository is public and this file is scanned, so every planted value
// is invented and put together at run time.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomInt } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { ensureGitleaks } from "../scripts/gitleaks.ts";
import { scan } from "../scripts/scan.ts";

for (const name of Object.keys(process.env)) {
  if (name.startsWith("GIT_")) delete process.env[name];
}
const noreply = "1+tester@users.noreply.github.com";
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_AUTHOR_NAME: "Tester",
  GIT_AUTHOR_EMAIL: noreply,
  GIT_COMMITTER_NAME: "Tester",
  GIT_COMMITTER_EMAIL: noreply,
});

const scratch = mkdtempSync(join(tmpdir(), "branchpeek-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const random = (length: number) => {
  const letters =
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  return Array.from({ length }, () => letters[randomInt(letters.length)]).join(
    "",
  );
};
const token = () => ["ghp", random(36)].join("_");
const personal = () => [`someone${random(6)}`, "invented-mail.net"].join("@");
const homePath = () => ["", "home", `zed${random(6)}`, "notes"].join("/");
const privateAddress = () => [10, 11, 12, 13].join(".");
const tailnet = () => ["box", `tail${random(6)}`, "ts", "net"].join(".");

// Runs the command itself. CI sets SCAN_REV, so it is never just inherited.
function command(root: string, rev?: string) {
  const script = join(import.meta.dirname, "..", "scripts", "scan.ts");
  const env = { ...process.env };
  delete env.SCAN_REV;
  if (rev) env.SCAN_REV = rev;
  return spawnSync(process.execPath, [script, root], { encoding: "utf8", env });
}

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function write(root: string, path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

function commit(root: string, message = "Change") {
  git(root, "add", "--all");
  git(root, "commit", "--allow-empty", "-m", message);
  return git(root, "rev-parse", "--short=12", "HEAD");
}

function repository(): string {
  const root = mkdtempSync(join(scratch, "repo-"));
  git(root, "init", "--initial-branch=main");
  write(root, "readme.txt", "hello\n");
  commit(root, "Start");
  return root;
}

async function expectFindings(
  root: string,
  expected: string[],
  values: string[] = [],
) {
  const { code, output } = await scan(root);
  const text = output.join("\n");
  assert.equal(code, expected.length > 0 ? 1 : 0, text);
  for (const line of expected)
    assert.ok(output.includes(line), `${line}\n${text}`);
  for (const value of values)
    assert.ok(!text.includes(value), "a planted value was printed");
}

test("S1: a clean repository passes", async () => {
  await expectFindings(repository(), []);
});

test("S2: a secret in a file and in a commit message", async () => {
  const root = repository();
  const inFile = token();
  const inMessage = token();
  const id = commit(root, `Change\n\nkey ${inMessage}`);
  write(root, "config.txt", `a\ntoken = "${inFile}"\n`);
  await expectFindings(
    root,
    ["github-pat  config.txt:2", `github-pat  commit ${id} message:3`],
    [inFile, inMessage],
  );
});

test("S3: private details in a file and in a commit message", async () => {
  const root = repository();
  const values = [homePath(), privateAddress(), personal(), tailnet()];
  const rules = [
    "home-path",
    "private-address",
    "personal-email",
    "tailnet-name",
  ];
  const id = commit(root, `Change\n\n${values.join("\n")}`);
  write(root, "notes.txt", values.join("\n"));
  await expectFindings(
    root,
    rules.flatMap((rule, i) => [
      `${rule}  notes.txt:${i + 1}`,
      `${rule}  commit ${id} message:${i + 3}`,
    ]),
    values,
  );
});

test("S4: a secret added and then removed", async () => {
  const root = repository();
  const secret = token();
  // Lines that look like diff headers must not move the finding.
  write(root, "old file.txt", `++ b/other\n++${secret}\n`);
  const id = commit(root);
  rmSync(join(root, "old file.txt"));
  commit(root);
  // Settings that change how git prints a diff must not change the result.
  git(root, "config", "diff.noprefix", "true");
  git(root, "config", "diff.mnemonicPrefix", "true");
  await expectFindings(
    root,
    [`github-pat  commit ${id} old file.txt:2`],
    [secret],
  );
});

test("a file name that only history holds", async () => {
  const root = repository();
  const secret = token();
  write(root, secret, "");
  const id = commit(root);
  rmSync(join(root, secret));
  commit(root);
  await expectFindings(
    root,
    [`github-pat  commit ${id} <hidden path 1> (file name)`],
    [secret],
  );
});

test("gitleaks sees the extensions its rules need", async () => {
  const root = repository();
  write(root, "key.p12", "stand-in\n");
  const id = commit(root);
  await expectFindings(root, [
    "pkcs12-file  key.p12:1",
    `pkcs12-file  commit ${id} key.p12:1`,
  ]);
});

test("SCAN_REV chooses the revision the command scans", () => {
  const root = repository();
  const base = git(root, "rev-parse", "HEAD");
  commit(root, `Change\n\n${privateAddress()}`);
  const limited = command(root, base);
  assert.equal(limited.status, 0, limited.stdout);
  assert.equal(command(root).status, 1);
});

test("a secret made up in a merge commit, then removed", async () => {
  const root = repository();
  git(root, "switch", "-c", "side");
  write(root, "side.txt", "side\n");
  commit(root);
  git(root, "switch", "main");
  git(root, "merge", "--no-ff", "--no-commit", "side");
  const secret = token();
  write(root, "merged.txt", secret);
  const id = commit(root, "Merge");
  rmSync(join(root, "merged.txt"));
  commit(root);
  await expectFindings(
    root,
    [`github-pat  commit ${id} merged.txt:1`],
    [secret],
  );
});

test("the tag a merge commit carries in its mergetag header", async () => {
  const root = repository();
  const secret = token();
  const address = personal();
  const head = git(root, "rev-parse", "HEAD");
  // What merging a signed tag writes, without needing a signing key.
  const raw = [
    `tree ${git(root, "rev-parse", "HEAD^{tree}")}`,
    `parent ${head}`,
    `author Tester <${noreply}> 0 +0000`,
    `committer Tester <${noreply}> 0 +0000`,
    `mergetag object ${head}`,
    " type commit",
    " tag v1",
    ` tagger Tester <${address}> 0 +0000`,
    " ",
    ` key ${secret}`,
    "",
    "Merge tag",
    "",
  ].join("\n");
  const merge = execFileSync(
    "git",
    ["hash-object", "-t", "commit", "-w", "--stdin"],
    { cwd: root, input: raw, encoding: "utf8" },
  ).trim();
  git(root, "update-ref", "refs/heads/main", merge);
  const id = merge.slice(0, 12);
  await expectFindings(
    root,
    [
      `personal-email  commit ${id} mergetag:4`,
      `github-pat  commit ${id} mergetag:6`,
    ],
    [secret, address],
  );
});

test("a grafts file does not hide history", async () => {
  const root = repository();
  const secret = token();
  write(root, "old.txt", secret);
  const id = commit(root);
  rmSync(join(root, "old.txt"));
  commit(root);
  // Makes HEAD look like it has no parents.
  write(root, ".git/info/grafts", `${git(root, "rev-parse", "HEAD")}\n`);
  await expectFindings(root, [`github-pat  commit ${id} old.txt:1`], [secret]);
});

test("S5: a personal author or committer email", async () => {
  for (const who of ["author", "committer"] as const) {
    const root = repository();
    const address = personal();
    const variable = `GIT_${who.toUpperCase()}_EMAIL`;
    process.env[variable] = address;
    let id: string;
    try {
      id = commit(root);
    } finally {
      process.env[variable] = noreply;
    }
    await expectFindings(
      root,
      [`personal-email  commit ${id} ${who} email or name`],
      [address],
    );
  }
});

test("S6: allowed addresses", async () => {
  const root = repository();
  const addresses = [
    noreply,
    "noreply@anthropic.com",
    "someone@example.com",
    "someone@host.example",
  ];
  write(root, "allowed.txt", addresses.join("\n"));
  write(root, ".agents/bmod.toml", ["contact", "bmadcode.com"].join("@"));
  commit(root, `Change\n\n${addresses.join("\n")}`);
  await expectFindings(root, []);
});

test("S7: the personal word list, present and absent", async () => {
  const root = repository();
  const word = `codename${random(8)}`;
  write(root, "plan.txt", `about ${word}\n`);
  await expectFindings(root, []);
  write(root, ".gitignore", "/docs/private/\n");
  write(root, "docs/private/words.txt", `# mine\n${word}\n`);
  await expectFindings(root, ["private-word  plan.txt:1"], [word]);
});

test("paths and link targets are scanned but never printed", async () => {
  const root = repository();
  const secret = token();
  const address = privateAddress();
  const target = homePath();
  write(root, `${secret}.txt`, `${address}\n`);
  symlinkSync(target, join(root, "link"));
  const id = commit(root);
  await expectFindings(
    root,
    [
      "github-pat  <hidden path 1> (file name)",
      "private-address  <hidden path 1>:1",
      "home-path  link (link target):1",
      `home-path  commit ${id} link:1`,
    ],
    [secret, address, target],
  );
});

test("gitleaks skips nothing by name, content or settings", async () => {
  const root = repository();
  const secret = token();
  write(root, "package-lock.json", `"${secret}"\n`);
  write(root, "image.png", `%PDF-1.7\n${secret}\n`);
  write(root, "allow.txt", `${secret} # gitleaks:allow\n`);
  write(root, ".gitleaks.toml", '[allowlist]\npaths = [".*"]\n');
  await expectFindings(
    root,
    [
      "github-pat  package-lock.json:1",
      "github-pat  image.png:2",
      "github-pat  allow.txt:1",
    ],
    [secret],
  );
});

test("a linked worktree uses the main checkout's word list", async () => {
  const root = repository();
  const word = `codename${random(8)}`;
  write(root, ".gitignore", "/docs/private/\n");
  commit(root);
  write(root, "docs/private/words.txt", `${word}\n`);
  const linked = join(mkdtempSync(join(scratch, "linked-")), "tree");
  git(root, "worktree", "add", "-b", "linked", linked);
  write(linked, "plan.txt", word);
  await expectFindings(linked, ["private-word  plan.txt:1"], [word]);
  const { output } = await scan(linked);
  const head = git(linked, "rev-parse", "--short=12", "HEAD");
  assert.ok(output.at(-1)?.includes(`at ${head}, 1 personal words`));
});

test("UTF-16 text, in a file and in history", async () => {
  const root = repository();
  const old = token();
  const current = token();
  const utf16 = (secret: string) =>
    Buffer.from(`\ufefffirst\ntoken = ${secret}\n`, "utf16le");
  writeFileSync(join(root, "old.txt"), utf16(old));
  const id = commit(root);
  rmSync(join(root, "old.txt"));
  commit(root);
  writeFileSync(join(root, "current.txt"), utf16(current));
  await expectFindings(
    root,
    ["github-pat  current.txt:2", `github-pat  commit ${id} old.txt:2`],
    [old, current],
  );
});

test("a file marked as not to be diffed, in history", async () => {
  const root = repository();
  const secret = token();
  write(root, ".gitattributes", "hidden.txt -diff\n");
  write(root, "hidden.txt", secret);
  const id = commit(root);
  rmSync(join(root, "hidden.txt"));
  commit(root);
  await expectFindings(
    root,
    [`github-pat  commit ${id} hidden.txt:1`],
    [secret],
  );
});

test("a gitleaks run that fails or complains is not a clean scan", async () => {
  const root = repository();
  // Each writes an empty report, so only the status or stderr gives it away.
  for (const [index, ending] of ["exit 3", "echo problem >&2"].entries()) {
    const folder = mkdtempSync(join(scratch, "broken-"));
    const lines = [
      "#!/bin/sh",
      'for a in "$@"; do case "$a" in',
      `--report-path=*) echo '[]' > "\${a#*=}" ;;`,
      "esac; done",
      ending,
    ];
    writeFileSync(join(folder, "gitleaks"), lines.join("\n"), { mode: 0o755 });
    execFileSync("tar", ["-czf", "release.tar.gz", "gitleaks"], {
      cwd: folder,
    });
    const archive = readFileSync(join(folder, "release.tar.gz"));
    const { code, output } = await scan(root, {
      gitleaks: {
        cacheDir: join(folder, `cache${index}`),
        url: `data:;base64,${archive.toString("base64")}`,
        sha256: createHash("sha256").update(archive).digest("hex"),
      },
    });
    assert.equal(code, 2);
    assert.match(output.join("\n"), /gitleaks failed/);
  }
});

test("deleted files are skipped", async () => {
  const root = repository();
  rmSync(join(root, "readme.txt"));
  await expectFindings(root, []);
});

test("S8: a shallow clone, an unknown revision, no repository", async () => {
  const origin = repository();
  commit(origin);
  const clone = join(scratch, "shallow");
  git(scratch, "clone", "--depth=1", `file://${origin}`, clone);
  const cases = [
    [await scan(clone), /shallow clone/],
    [await scan(origin, { rev: "missing" }), /git rev-parse failed/],
    [await scan(scratch), /git rev-parse failed/],
  ] as const;
  for (const [{ code, output }, reason] of cases) {
    assert.equal(code, 2);
    assert.match(output.join("\n"), reason);
  }
  const run = command(clone);
  assert.equal(run.status, 2);
  assert.match(run.stdout, /shallow clone/);
});

test("S8: a bad checksum or a failed download", async () => {
  const root = repository();
  const cacheDir = join(scratch, "bad-cache");
  const bad = await scan(root, {
    gitleaks: { cacheDir, url: "data:,not-gitleaks", sha256: "0".repeat(64) },
  });
  assert.equal(bad.code, 2);
  assert.match(bad.output.join("\n"), /checksum/);
  const offline = await scan(root, {
    gitleaks: { cacheDir, url: "http://127.0.0.1:1/none" },
  });
  assert.equal(offline.code, 2);
  assert.match(offline.output.join("\n"), /download failed/);
  assert.throws(() => readdirSync(cacheDir), { code: "ENOENT" });
});

test("fetching twice at once leaves one good copy", async () => {
  const folder = mkdtempSync(join(scratch, "release-"));
  write(folder, "gitleaks", "stand-in\n");
  execFileSync("tar", ["-czf", "release.tar.gz", "gitleaks"], { cwd: folder });
  const archive = readFileSync(join(folder, "release.tar.gz"));
  const source = {
    cacheDir: join(folder, "cache"),
    url: `data:;base64,${archive.toString("base64")}`,
    sha256: createHash("sha256").update(archive).digest("hex"),
  };
  const [first, second] = await Promise.all([
    ensureGitleaks(source),
    ensureGitleaks(source),
  ]);
  assert.equal(first, second);
  assert.equal(readFileSync(first, "utf8"), "stand-in\n");
  assert.equal(readdirSync(source.cacheDir).length, 1);
});
