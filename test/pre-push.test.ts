// This repository is public and this file is scanned, so every planted value
// is invented and put together at run time.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

// A hook running these tests must not point them at its own repository.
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

const project = join(import.meta.dirname, "..");
const scratch = mkdtempSync(join(tmpdir(), "branchpeek-push-"));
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
const privateAddress = () => [10, 11, 12, 13].join(".");

function git(root: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
}

function commit(root: string, file: string, text: string) {
  writeFileSync(join(root, file), text);
  git(root, "add", "--all");
  git(root, "commit", "-m", "Change");
  return git(root, "rev-parse", "--short=12", "HEAD");
}

// The real dependencies, so gitleaks is not downloaded again.
function link(root: string) {
  symlinkSync(join(project, "node_modules"), join(root, "node_modules"));
}

// A repository with the real hook and scripts, and a bare remote for it. The
// first commit is from before the hook.
function repository() {
  const folder = mkdtempSync(join(scratch, "case-"));
  const root = join(folder, "work");
  const remote = join(folder, "remote.git");
  git(folder, "init", "--bare", "--initial-branch=main", remote);
  git(folder, "init", "--initial-branch=main", root);
  commit(root, ".gitignore", "/node_modules\n");
  const start = git(root, "rev-parse", "HEAD");
  for (const directory of [".githooks", "scripts"]) {
    mkdirSync(join(root, directory));
    for (const name of readdirSync(join(project, directory))) {
      const path = join(directory, name);
      copyFileSync(join(project, path), join(root, path));
    }
  }
  commit(root, "package.json", '{ "type": "module" }\n');
  git(root, "config", "core.hooksPath", ".githooks");
  git(root, "remote", "add", "origin", remote);
  link(root);
  return { folder, root, remote, start };
}

function push(root: string, ...refspecs: string[]) {
  const env = { ...process.env, SCAN_REV: "no-such-revision" };
  const run = spawnSync("git", ["push", "origin", ...refspecs], {
    cwd: root,
    encoding: "utf8",
    env,
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

const remoteRefs = (remote: string) =>
  git(remote, "for-each-ref", "--format=%(refname)");

function assertStopped(
  { root, remote }: { root: string; remote: string },
  refspec: string | string[],
  expected: (string | RegExp)[],
  values: string[] = [],
) {
  const before = remoteRefs(remote);
  const { status, output } = push(root, ...[refspec].flat());
  assert.notEqual(status, 0, output);
  assert.match(output, /push stopped/);
  for (const line of expected) {
    assert.match(output, typeof line === "string" ? new RegExp(line) : line);
  }
  for (const value of values)
    assert.ok(!output.includes(value), "a planted value was printed");
  assert.equal(remoteRefs(remote), before);
}

function assertPushed(root: string, refspec: string) {
  const { status, output } = push(root, refspec);
  assert.equal(status, 0, output);
  return output;
}

test("a clean push passes, and so does deleting the branch", () => {
  const { root, remote } = repository();
  assert.match(assertPushed(root, "main"), /scan: clean \(2 commits/);
  assertPushed(root, "main:other");
  assertPushed(root, ":other");
  assert.equal(remoteRefs(remote), "refs/heads/main");
});

test("no lines from git passes", () => {
  const { root } = repository();
  const run = spawnSync(join(root, ".githooks", "pre-push"), {
    cwd: root,
    input: "",
    encoding: "utf8",
  });
  assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("history of a branch that is not checked out is scanned", () => {
  const repo = repository();
  const { root } = repo;
  const secret = token();
  const address = privateAddress();
  git(root, "switch", "-c", "side");
  const id = commit(root, "notes.txt", `${secret}\n${address}\n`);
  commit(root, "notes.txt", "removed\n");
  git(root, "switch", "main");
  assertStopped(
    repo,
    "side",
    [
      `github-pat  commit ${id} notes.txt:1`,
      `private-address  commit ${id} notes.txt:2`,
    ],
    [secret, address],
  );
  // One bad ref among several stops the whole push.
  git(root, "branch", "clean");
  assertStopped(repo, ["clean", "side"], [`commit ${id} notes.txt:1`]);
});

test("a bad ref that git lists first stops the push", () => {
  const repo = repository();
  const secret = token();
  // git keeps the order of new refs, which "push line 1" confirms.
  assertStopped(
    repo,
    [`main:refs/heads/${secret}`, "main:refs/heads/zzz"],
    ["github-pat  ref name on push line 1"],
    [secret],
  );
});

test("a deletion does not let an update with it through", () => {
  const repo = repository();
  const { root } = repo;
  assertPushed(root, "main:other");
  const secret = token();
  git(root, "switch", "-c", "side");
  const id = commit(root, "notes.txt", secret);
  assertStopped(
    repo,
    [":other", "side"],
    [`github-pat  commit ${id} notes.txt:1`],
    [secret],
  );
});

test("the name a ref gets on the remote is scanned, not printed", () => {
  const repo = repository();
  const secret = token();
  assertStopped(
    repo,
    `main:refs/heads/${secret}`,
    ["github-pat  ref name on push line 1"],
    [secret],
  );
  const address = privateAddress();
  git(repo.root, "tag", "plain");
  assertStopped(
    repo,
    `refs/tags/plain:refs/tags/at-${address}`,
    ["private-address  ref name on push line 1"],
    [address],
  );
});

test("an annotated tag: message, name, tagger, and a tag of a tag", () => {
  const repo = repository();
  const { root } = repo;
  const secret = token();
  const address = privateAddress();
  const email = personal();
  git(root, "tag", "-a", "noted", "-m", `Release\n\n${secret}`);
  git(root, "tag", "-a", "outer", "-m", "Outer", "noted");
  git(root, "tag", "-a", `at-${address}`, "-m", "Named");
  process.env.GIT_COMMITTER_EMAIL = email;
  try {
    git(root, "tag", "-a", "signed", "-m", "Tagged");
  } finally {
    process.env.GIT_COMMITTER_EMAIL = noreply;
  }
  const message = /github-pat {2}tag [0-9a-f]{12} message:3/;
  assertStopped(repo, "refs/tags/noted", [message], [secret]);
  assertStopped(repo, "refs/tags/outer", [message], [secret]);
  // Under a clean ref name, the name inside the tag object is still published.
  assertStopped(
    repo,
    `refs/tags/at-${address}:refs/tags/fine`,
    [/private-address {2}tag [0-9a-f]{12} name/],
    [address],
  );
  assertStopped(
    repo,
    "refs/tags/signed",
    [/personal-email {2}tag [0-9a-f]{12} tagger email or name/],
    [email],
  );
  git(root, "tag", "-a", "good", "-m", "Fine");
  assertPushed(root, "refs/tags/good");
});

test("a pushed object that ends in no commit stops the push", () => {
  const repo = repository();
  git(repo.root, "tag", "-a", "tree", "-m", "Tree", "HEAD^{tree}");
  assertStopped(repo, "refs/tags/tree", ["does not end in a commit"]);
});

test("a scan that cannot run stops the push", () => {
  const { folder, root, remote } = repository();
  assertPushed(root, "main");
  const clone = join(folder, "shallow");
  git(folder, "clone", "--depth=1", `file://${remote}`, clone);
  git(clone, "config", "core.hooksPath", ".githooks");
  link(clone);
  assertStopped({ root: clone, remote }, "main:other", ["shallow clone"]);
});

test("missing dependencies stop the push", () => {
  const repo = repository();
  rmSync(join(repo.root, "node_modules"));
  assertStopped(repo, "main", ["run: npm ci --ignore-scripts"]);
});

test("uncommitted files do not block a clean push", () => {
  const { root } = repository();
  writeFileSync(join(root, "untracked.txt"), token());
  writeFileSync(join(root, ".gitignore"), token());
  assertPushed(root, "main");
});

test("a linked worktree is scanned", () => {
  const { folder, root, remote } = repository();
  const linked = join(folder, "linked");
  git(root, "worktree", "add", "-b", "linked", linked);
  assertStopped({ root: linked, remote }, "linked", [
    "run: npm ci --ignore-scripts",
  ]);
  link(linked);
  const secret = token();
  const id = commit(linked, "notes.txt", secret);
  assertStopped(
    { root: linked, remote },
    "linked",
    [`github-pat  commit ${id} notes.txt:1`],
    [secret],
  );
});

test("a worktree on a branch without the hook pushes unscanned", () => {
  const { folder, root, start } = repository();
  const old = join(folder, "old");
  git(root, "worktree", "add", "-b", "old", old, start);
  commit(old, "notes.txt", token());
  assert.doesNotMatch(assertPushed(old, "old"), /scan:/);
});
