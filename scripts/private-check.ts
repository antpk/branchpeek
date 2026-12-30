// Finds private details in text. Findings name the rule and line, never the value.
import { readFileSync } from "node:fs";
import { isIPv6 } from "node:net";
import { join } from "node:path";

export type Finding = { rule: string; line: number };
export type ScanOptions = { path?: string; words?: string[] };

// The lookbehind skips folders that are merely called "home" inside a longer path
// or URL, but still catches a path written right after an escaped newline or tab.
const HOME_PATH =
  /(?:(?:(?<![\p{L}\p{N}_.-])|(?<=\\[nrt]))(?:(?:\/var)?\/home|(?:(?:\/mnt)?\/[A-Za-z])?\/Users)\/|(?:(?<![\p{L}\p{N}])|(?<=\\[nrt]))[A-Za-z]:\\{1,2}[Uu]sers\\{1,2})([\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu;
// The same folder written with dashes, as agent tools name their folders. The
// lookbehind skips flags and hyphenated words.
const DASHED_HOME = /(?<![\p{L}\p{N}-])-(?:home|Users)-([\p{L}\p{N}_.]+)-/gu;
const PLACEHOLDER_NAMES = new Set(["user", "you", "runner"]);

const IPV4 = /(?<!\d)(?<!\d\.)\d{1,3}(?:\.\d{1,3}){3}(?!\d|\.\d)/g;
const IPV6_LOCAL = /(?<![\w:])f[cd][0-9a-f]{2}:[0-9a-f:]*(?:\.\d+)*/gi;
const TAILNET = /[\p{L}\p{N}_-]\.ts\.net(?![\p{L}\p{N}_-]|\.[\p{L}\p{N}])/iu;
const EMAIL = /([\p{L}\p{N}._%+-]+)@((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})/gu;

const ALLOWED_DOMAIN =
  /(?:^|\.)example\.(?:com|org|net)$|\.example$|^users\.noreply\.github\.com$/;
const ALLOWED_ADDRESSES = new Set([
  "noreply@anthropic.com",
  "noreply@github.com",
  "git@github.com",
]);
// Built from pieces so that this file passes its own scan.
const VENDORED_CONTACT = ["contact", "bmadcode.com"].join("@");
const VENDORED_FOLDERS = [".agents/", ".claude/", "_bmad/"];

function isPrivateIPv4(address: string): boolean {
  const octets = address.split(".").map(Number);
  if (octets.some((octet) => octet > 255)) return false;
  const [a = 0, b = 0] = octets;
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

function isPersonalEmail(local: string, domain: string, path: string): boolean {
  const host = domain.toLowerCase();
  const address = `${local.toLowerCase()}@${host}`;
  // A package version with a suffix, such as name@1.2.3-rc.next, is not an address.
  if (/^\d+\.\d+\.\d+-/.test(host)) return false;
  if (ALLOWED_DOMAIN.test(host) || ALLOWED_ADDRESSES.has(address)) return false;
  const vendored = VENDORED_FOLDERS.some((folder) => path.startsWith(folder));
  return !(vendored && address === VENDORED_CONTACT);
}

export function scanText(text: string, options: ScanOptions = {}): Finding[] {
  const path = options.path ?? "";
  const words = (options.words ?? [])
    .map((word) => word.toLowerCase())
    .filter(Boolean);
  const findings: Finding[] = [];

  for (const [index, content] of text.split("\n").entries()) {
    const report = (rule: string) => findings.push({ rule, line: index + 1 });

    const homes = [
      ...content.matchAll(HOME_PATH),
      ...content.matchAll(DASHED_HOME),
    ];
    for (const [, name = ""] of homes) {
      if (!PLACEHOLDER_NAMES.has(name.replace(/[.-]+$/, "")))
        report("home-path");
    }
    for (const [address] of content.matchAll(IPV4)) {
      if (isPrivateIPv4(address)) report("private-address");
    }
    for (const [candidate] of content.matchAll(IPV6_LOCAL)) {
      // Drop a colon that belongs to the sentence, not to the address.
      if (isIPv6(candidate.replace(/(?<!:):$/, ""))) report("private-address");
    }
    if (TAILNET.test(content)) report("tailnet-name");
    for (const [, local = "", domain = ""] of content.matchAll(EMAIL)) {
      if (isPersonalEmail(local, domain, path)) report("personal-email");
    }
    const lower = content.toLowerCase();
    if (words.some((word) => lower.includes(word))) report("private-word");
  }
  return findings;
}

export function loadWords(root: string): string[] {
  let text: string;
  try {
    text = readFileSync(join(root, "docs", "private", "words.txt"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}
