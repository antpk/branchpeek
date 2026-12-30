// Scans the files and the whole history for secrets and private details.
// Exit status: 0 clean, 1 findings, 2 the scan could not be done.
import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
import { ensureGitleaks, type GitleaksSource, ScanError } from "./gitleaks.ts";
import { loadWords, scanText } from "./private-check.ts";

// One thing to scan. `lines` gives the real line number of each line of `text`
// when they are not simply 1, 2, 3.
type HistoryPiece = {
  text: string;
  path: string;
  commit?: string;
  part:
    | "content"
    | "link target"
    | "file name"
    | "message"
    | "identity"
    | "mergetag";
  who?: "author" | "committer";
  lines?: number[];
};

// Something a push publishes outside the history, such as a ref name. `label`
// says where it is in findings, so it must never hold the text itself.
export type PushedPiece = {
  text: string;
  part: "pushed name" | "tag message";
  label: string;
};

type Piece =
  | HistoryPiece
  | (PushedPiece & {
      path: "";
      commit?: undefined;
      who?: undefined;
      lines?: undefined;
    });

export type ScanResult = { code: 0 | 1 | 2; output: string[] };
export type ScanSettings = {
  rev?: string;
  // Takes the place of `rev`: the history of all of them is scanned.
  revs?: string[];
  skipWorkingFiles?: boolean;
  pushed?: PushedPiece[];
  gitleaks?: GitleaksSource;
};

// gitleaks false positives, each limited to one rule in one file.
const ALLOWED: { rule: string; path: string }[] = [];

// These rules look at the file name, so those extensions are kept.
const KEPT_EXTENSIONS = new Set([".yaml", ".yml", ".p12", ".pfx"]);

export function git(root: string, args: string[]): string {
  const result = spawnSync(
    "git",
    [
      "--no-replace-objects",
      "-c",
      "core.quotePath=false",
      "-c",
      "log.showRoot=true",
      ...args,
    ],
    {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 2 ** 30,
      // A grafts file hides parents from git log, but push sends them.
      env: { ...process.env, GIT_GRAFT_FILE: "/dev/null" },
    },
  );
  // git's own message may quote a path or a name, so it is not passed on.
  if (result.status !== 0) {
    const command = args[0] ?? "";
    throw new ScanError(`git ${command} failed`);
  }
  return result.stdout;
}

// Without its NUL bytes, UTF-16 text in ASCII reads as plain text.
const withoutNul = (text: string) => text.replaceAll("\0", "");

function workingFiles(root: string): Piece[] {
  const listed = git(root, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ]);
  const pieces: Piece[] = [];
  for (const path of new Set(listed.split("\0").filter(Boolean))) {
    const full = join(root, path);
    let stats: ReturnType<typeof lstatSync>;
    try {
      stats = lstatSync(full);
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw error;
    }
    pieces.push({ text: path, path, part: "file name" });
    if (stats.isSymbolicLink()) {
      pieces.push({ text: readlinkSync(full), path, part: "link target" });
    } else if (stats.isFile()) {
      pieces.push({
        text: withoutNul(readFileSync(full, "utf8")),
        path,
        part: "content",
      });
    }
  }
  return pieces;
}

function commitDetails(root: string, revs: string[]): Piece[] {
  const fields = git(root, [
    "log",
    "-z",
    "--no-show-signature",
    "--encoding=UTF-8",
    "--format=%H%x00%an <%ae>%x00%cn <%ce>%x00%B",
    ...revs,
  ]).split("\0");
  const pieces: Piece[] = [];
  for (let i = 0; i + 3 < fields.length; i += 4) {
    const [commit = "", author = "", committer = "", message = ""] =
      fields.slice(i, i + 4);
    const base = { commit, path: "" };
    pieces.push(
      { ...base, text: author, part: "identity", who: "author" },
      { ...base, text: committer, part: "identity", who: "committer" },
      { ...base, text: message, part: "message" },
    );
  }
  return pieces;
}

// Merging a signed tag copies the tag, with its tagger and message, into a
// header of the merge commit.
function mergeTags(root: string, revs: string[]): Piece[] {
  const commits = git(root, [
    "log",
    "-z",
    "--no-show-signature",
    "--no-abbrev-commit",
    "--encoding=UTF-8",
    "--pretty=raw",
    ...revs,
  ]).split("\0");
  return commits.flatMap((raw) => {
    const commit = /^commit ([0-9a-f]+)/.exec(raw)?.[1];
    // The headers end at the first empty line; continuation lines start with
    // a space.
    const [headers = ""] = raw.split("\n\n");
    return [...headers.matchAll(/^mergetag (.*(?:\n .*)*)/gm)].map(
      ([, tag = ""]) => ({
        text: tag.replaceAll("\n ", "\n"),
        path: "",
        commit,
        part: "mergetag" as const,
      }),
    );
  });
}

// A merge is compared with its first parent: that shows every line the merge
// brought in or made up itself.
const DIFF = [
  "log",
  "--no-show-signature",
  "--diff-merges=first-parent",
  "--no-renames",
  "--no-color",
];

function changedPaths(root: string, revs: string[]): Piece[] {
  const tokens = git(root, [
    ...DIFF,
    "-z",
    "--name-only",
    "--format=%x01%H",
    ...revs,
  ]).split("\0");
  const pieces: Piece[] = [];
  let commit = "";
  for (const token of tokens) {
    // A header is \x01 and the hash; no path is taken for one.
    if (token.startsWith("\x01") && /^[0-9a-f]{40,}$/.test(token.slice(1))) {
      commit = token.slice(1);
      continue;
    }
    const path = token.replace(/^\n/, "");
    if (path) pieces.push({ text: path, path, commit, part: "file name" });
  }
  return pieces;
}

// git quotes a path that holds quotes, backslashes or control characters.
function unquote(path: string): string {
  if (!path.startsWith('"')) return path;
  const escapes: Record<string, string> = {
    a: "\x07",
    b: "\b",
    t: "\t",
    n: "\n",
    v: "\v",
    f: "\f",
    r: "\r",
  };
  return path
    .slice(1, -1)
    .replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
      code.length === 3
        ? String.fromCharCode(Number.parseInt(code, 8))
        : (escapes[code] ?? code),
    );
}

function addedLines(root: string, revs: string[]): Piece[] {
  const patch = git(root, [
    ...DIFF,
    "--patch",
    "--unified=0",
    "--inter-hunk-context=0",
    "--text",
    "--no-textconv",
    "--no-ext-diff",
    "--submodule=short",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    "--format=%x00%H",
    ...revs,
  ]);
  const pieces: Piece[] = [];
  let commit = "";
  let path = "";
  let inHunk = false;
  let next = 0;
  let added: string[] = [];
  let numbers: number[] = [];
  const flush = () => {
    if (added.length > 0) {
      const text = added.join("\n");
      pieces.push({ text, path, commit, part: "content", lines: numbers });
    }
    added = [];
    numbers = [];
  };
  // Inside a hunk every line starts with +, -, space or \, so the other
  // markers cannot be forged by file content.
  for (const line of patch.split("\n")) {
    if (line.startsWith("\0") || line.startsWith("diff --git ")) {
      flush();
      inHunk = false;
      if (line.startsWith("\0")) commit = line.slice(1);
    } else if (line.startsWith("@@ ")) {
      inHunk = true;
      next = Number(/\+(\d+)/.exec(line)?.[1]);
    } else if (!inHunk) {
      if (line.startsWith("+++ ")) {
        path = unquote(line.slice(4).replace(/\t$/, "")).replace(/^b\//, "");
      }
    } else if (line.startsWith("+")) {
      added.push(withoutNul(line.slice(1)));
      numbers.push(next++);
    }
  }
  flush();
  return pieces;
}

type Hit = { piece: Piece; rule: string; line: number };

function privateHits(pieces: Piece[], words: string[]): Hit[] {
  return pieces.flatMap((piece) =>
    scanText(piece.text, { path: piece.path, words }).map(({ rule, line }) => ({
      piece,
      rule,
      line,
    })),
  );
}

function secretHits(pieces: Piece[], binary: string): Hit[] {
  const temporary = mkdtempSync(join(tmpdir(), "branchpeek-scan-"));
  try {
    const source = join(temporary, "pieces");
    mkdirSync(source);
    // Numbered names, so that gitleaks' own path allowlist skips nothing.
    // The leading newline stops it from skipping a file as binary.
    for (const [index, piece] of pieces.entries()) {
      // Only for contents: a .p12 name alone would hide its own path.
      const extension =
        piece.part === "content" ? extname(piece.path).toLowerCase() : "";
      const kept = KEPT_EXTENSIONS.has(extension) ? extension : ".txt";
      writeFileSync(join(source, `${index}${kept}`), `\n${piece.text}`);
    }
    // An explicit config and ignore path, so none from elsewhere applies.
    const config = join(temporary, "config.toml");
    writeFileSync(config, "[extend]\nuseDefault = true\n");
    const report = join(temporary, "report.json");
    const result = spawnSync(
      binary,
      [
        "dir",
        source,
        `--config=${config}`,
        `--gitleaks-ignore-path=${temporary}`,
        "--ignore-gitleaks-allow",
        "--redact",
        "--no-banner",
        "--log-level=error",
        "--exit-code=0",
        "--report-format=json",
        `--report-path=${report}`,
      ],
      { cwd: temporary, encoding: "utf8", maxBuffer: 2 ** 26 },
    );
    if (result.status !== 0 || result.stderr !== "") {
      throw new ScanError("gitleaks failed");
    }
    const found = JSON.parse(readFileSync(report, "utf8")) as {
      RuleID: string;
      File: string;
      StartLine: number;
    }[];
    return found.map(({ RuleID, File, StartLine }) => {
      const piece = pieces[Number.parseInt(basename(File), 10)];
      if (!piece) throw new ScanError("gitleaks report names an unknown file");
      return { piece, rule: RuleID, line: Math.max(1, StartLine - 1) };
    });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

function describe(hits: Hit[]): string[] {
  // A path that matched a rule is itself the private value: never print it.
  const hidden = new Map<string, string>();
  for (const { piece } of hits) {
    if (piece.part === "file name" && !hidden.has(piece.path)) {
      hidden.set(piece.path, `<hidden path ${hidden.size + 1}>`);
    }
  }
  const lines = hits.map(({ piece, rule, line }) => {
    const at = piece.lines?.[line - 1] ?? line;
    // Control characters in a path must not forge lines of output.
    const path =
      hidden.get(piece.path) ??
      (/\p{Cc}/u.test(piece.path) ? JSON.stringify(piece.path) : piece.path);
    const where = {
      "pushed name": "label" in piece ? piece.label : "",
      "tag message": "label" in piece ? `${piece.label}:${at}` : "",
      content: `${path}:${at}`,
      "link target": `${path} (link target):${at}`,
      "file name": `${path} (file name)`,
      message: `message:${at}`,
      mergetag: `mergetag:${at}`,
      identity: `${piece.who} email or name`,
    }[piece.part];
    const commit = piece.commit ? `commit ${piece.commit.slice(0, 12)} ` : "";
    return `${rule}  ${commit}${where}`;
  });
  return [...new Set(lines)].sort();
}

// The word list is git-ignored, so a linked worktree also takes the main
// checkout's.
function personalWords(root: string): string[] {
  const common = git(root, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]).replace(/\n$/, "");
  return [...new Set([...loadWords(root), ...loadWords(dirname(common))])];
}

// The result of a scan that could not be done.
export function failure(error: unknown): ScanResult {
  // Other errors can carry paths or content in their message.
  const reason =
    error instanceof ScanError
      ? error.message
      : ((error as NodeJS.ErrnoException).code ?? (error as Error).name);
  return { code: 2, output: [`scan: could not be done: ${reason}`] };
}

export async function scan(
  directory: string,
  settings: ScanSettings = {},
): Promise<ScanResult> {
  try {
    const root = git(directory, ["rev-parse", "--show-toplevel"]).replace(
      /\n$/,
      "",
    );
    const shallow = git(root, ["rev-parse", "--is-shallow-repository"]);
    if (shallow.trim() !== "false") {
      throw new ScanError("shallow clone: the whole history is needed");
    }
    const wanted = settings.revs ?? [settings.rev || "HEAD"];
    const commits = wanted.map((rev) =>
      git(root, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${rev}^{commit}`,
      ]).trim(),
    );
    const revs = [...new Set(commits)];
    const binary = await ensureGitleaks(settings.gitleaks);

    const files = settings.skipWorkingFiles ? [] : workingFiles(root);
    const details = commitDetails(root, revs);
    const pieces: Piece[] = [
      ...(settings.pushed ?? []).map((p) => ({ ...p, path: "" as const })),
      ...files,
      ...details,
      ...mergeTags(root, revs),
      ...changedPaths(root, revs),
      ...addedLines(root, revs),
    ];
    const words = personalWords(root);
    const hits = [
      ...privateHits(pieces, words),
      ...secretHits(pieces, binary),
    ].filter(
      (hit) =>
        !ALLOWED.some((a) => a.rule === hit.rule && a.path === hit.piece.path),
    );

    const findings = describe(hits);
    const count = (part: Piece["part"], list: Piece[]) =>
      list.filter((piece) => piece.part === part).length;
    const fileCount = settings.skipWorkingFiles
      ? ""
      : `${count("file name", files)} files, `;
    const at = revs.map((rev) => rev.slice(0, 12)).join(" ");
    const scanned = `${fileCount}${count("message", details)} commits, at ${at}, ${words.length} personal words`;
    if (findings.length === 0) {
      return { code: 0, output: [`scan: clean (${scanned})`] };
    }
    const summary = `scan: ${findings.length} findings (${scanned})`;
    return { code: 1, output: [...findings, summary] };
  } catch (error) {
    return failure(error);
  }
}

// Undefined on a Node without it, which must still scan.
if (import.meta.main !== false) {
  const { code, output } = await scan(process.argv[2] ?? ".", {
    rev: process.env.SCAN_REV,
  });
  for (const line of output) console.log(line);
  process.exitCode = code;
}
