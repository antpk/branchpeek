// Every planted value is built from pieces, so this file passes its own scan.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  loadWords,
  type ScanOptions,
  scanText,
} from "../scripts/private-check.ts";

const unix = (...parts: string[]) => ["", ...parts].join("/");
const win = (slashes: string, name: string) =>
  ["C:", "Users", name].join(slashes);
const v4 = (...octets: number[]) => octets.join(".");
const v6 = (...groups: string[]) => groups.join(":");
const mail = (local: string, domain: string) => [local, domain].join("@");
const host = (...labels: string[]) => labels.join(".");

const rules = (text: string, options?: ScanOptions) =>
  scanText(text, options).map((finding) => finding.rule);

function caught(rule: string, values: string[]) {
  for (const value of values)
    assert.deepEqual(rules(`see ${value} here`), [rule], value);
}

function allowed(values: string[], options?: ScanOptions) {
  for (const value of values)
    assert.deepEqual(rules(`see ${value} here`, options), [], value);
}

test("catches home paths", () => {
  caught("home-path", [
    unix("home", "zed", "code"),
    unix("Users", "zed"),
    `file://${unix("home", "zed")}`,
    `first\\n${unix("home", "zed")}`,
    win("\\", "zed"),
    win("\\\\", "zed"),
    unix("var", "home", "zed"),
    unix("mnt", "c", "Users", "zed"),
    unix("c", "Users", "zed"),
    ["", "home", "zed", "code"].join("-"),
    unix("projects", ["", "Users", "zed", "code"].join("-")),
    `first\\n${win("\\", "zed")}`,
    `first\\t${win("\\\\", "zed")}`,
  ]);
});

test("allows placeholder home paths", () => {
  allowed([
    unix("home", "user", "code"),
    unix("Users", "you"),
    `${unix("home", "runner")}.`,
    win("\\", "user"),
    unix("home", "<name>", ""),
    "$HOME/code",
    "~/code",
    ["-", "home", "dir", "x"].join("-"),
    ["take", "home", "pay", "x"].join("-"),
    ["", "home", "user", "code"].join("-"),
    `example.com${unix("home", "page")}`,
  ]);
});

test("catches private addresses", () => {
  caught("private-address", [
    v4(10, 1, 2, 3),
    v4(172, 16, 0, 1),
    v4(172, 31, 255, 254),
    v4(192, 168, 1, 1),
    v4(100, 64, 0, 1),
    v4(100, 127, 0, 1),
    `${v4(10, 0, 0, 1)}:8080`,
    v6("fd12", "3456", "", "1"),
    `[${v6("fc00", "", "1")}]:80`,
    v6("FD00", "1", "2", "3", "4", "5", "6", "7"),
  ]);
});

test("allows public addresses and dotted version numbers", () => {
  allowed([
    v4(8, 8, 8, 8),
    v4(172, 32, 0, 1),
    v4(100, 128, 0, 1),
    v4(10, 0, 0, 999),
    v4(1, 10, 0, 0, 1),
    v4(10, 0, 0, 1, 5),
    v6("2001", "db8", "", "1"),
    v6("fd00", "ab"),
  ]);
});

test("catches tailnet names", () => {
  caught("tailnet-name", [
    host("box", "tail1234", "ts", "net"),
    host("BOX", "TS", "NET"),
  ]);
  allowed([host("<name>", "ts", "net"), host("box", "ts", "network")]);
});

test("catches personal email addresses", () => {
  caught("personal-email", [
    mail("zed.q+tag", host("mail", "dev")),
    mail("zed", host("notexample", "com")),
    mail("other", host("anthropic", "com")),
    mail("zed", host("12", "34", "mail", "dev")),
  ]);
});

test("allows service and example addresses, and package specs", () => {
  allowed([
    mail("zed", host("example", "com")),
    mail("zed", host("example", "org")),
    mail("zed", host("example", "net")),
    mail("zed", host("team", "example")),
    mail("12+zed", host("users", "noreply", "github", "com")),
    mail("noreply", host("anthropic", "com")),
    mail("noreply", host("github", "com")),
    mail("git", host("github", "com")),
    mail("name", "1.2.3"),
    mail("name", "1.2.3-rc.next"),
    "@scope/pkg",
  ]);
});

test("allows the vendored contact only in vendored folders", () => {
  const contact = mail("contact", host("bmadcode", "com"));
  for (const path of [".agents/a.toml", ".claude/a.toml", "_bmad/a.toml"]) {
    allowed([contact], { path });
    const other = mail("zed", host("mail", "dev"));
    assert.deepEqual(rules(other, { path }), ["personal-email"]);
  }
  for (const path of [undefined, "README.md", "docs/_bmad/a.toml"]) {
    assert.deepEqual(rules(contact, { path }), ["personal-email"]);
  }
});

test("reports the line and never the value", () => {
  const findings = scanText(`one\r\ntwo\r\n${unix("home", "zed")}\r\n`);
  assert.deepEqual(findings, [{ rule: "home-path", line: 3 }]);
});

test("matches personal words from the word list, if there is one", (t) => {
  const root = mkdtempSync(join(tmpdir(), "private-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.deepEqual(loadWords(root), []);

  mkdirSync(join(root, "docs", "private"), { recursive: true });
  writeFileSync(
    join(root, "docs", "private", "words.txt"),
    "# comment\r\n\r\n Zebrafish \r\n",
  );
  const words = loadWords(root);
  assert.deepEqual(words, ["Zebrafish"]);
  assert.deepEqual(scanText("ok\nthe ZEBRAFISH tank", { words }), [
    { rule: "private-word", line: 2 },
  ]);
});

test("its own sources are clean", () => {
  for (const path of [
    "scripts/private-check.ts",
    "test/private-check.test.ts",
  ]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.deepEqual(scanText(source, { path }), [], path);
  }
});
