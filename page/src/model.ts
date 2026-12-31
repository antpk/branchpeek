// The server's answers, and strict parsers for them.

export type Head = { kind: "branch" | "detached" | "unborn"; name: string };
export type Operation = "merge" | "rebase" | "cherry-pick" | "revert";
/** `ref` is the full ref's bytes in hexadecimal. */
export type Target = { name: string; ref: string; remote: boolean };
export type Facts = {
  folder: string;
  root: string;
  name: string;
  head: Head;
  operation: Operation | null;
  defaultTarget: string | null;
  targets: Target[];
};

export type State = "unchanged" | "new" | "modified" | "moved" | "deleted";
export type Entry = {
  path: string;
  oldPath: string | null;
  state: State;
  untracked: boolean;
  conflicted: boolean;
  symlink: boolean;
  submodule: boolean;
};
/** An entry's position in `files` is its number in `file/<snapshot>/<number>`. */
export type List = { snapshot: number; base: string | null; files: Entry[] };

export type Version =
  | { type: "missing" }
  | { type: "text"; text: string }
  | { type: "not_utf8"; size: number }
  | { type: "binary"; size: number }
  | { type: "too_large"; size: number; limit: number }
  | { type: "symlink"; target: string }
  | { type: "submodule"; commit: string | null };
export type Versions = { old: Version; new: Version };

const ERROR_CODES = [
  "stale",
  "repository",
  "folder",
  "busy",
  "timeout",
  "failed",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];
export type ServerError = { error: ErrorCode; message: string };

type Fields = Record<string, unknown>;

function bad(what: string): never {
  throw new Error(`malformed answer from the server: ${what}`);
}

function object(value: unknown, what: string): Fields {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    bad(what);
  }
  return value as Fields;
}

function array(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : bad(what);
}

function string(value: unknown, what: string): string {
  return typeof value === "string" ? value : bad(what);
}

function count(value: unknown, what: string): number {
  return Number.isSafeInteger(value) && (value as number) >= 0
    ? (value as number)
    : bad(what);
}

function oneOf<T extends string>(
  value: unknown,
  allowed: readonly T[],
  what: string,
): T {
  return allowed.includes(value as T) ? (value as T) : bad(what);
}

function hex(value: unknown, what: string): string {
  const text = string(value, what);
  return /^(?:[0-9a-f]{2})+$/.test(text) ? text : bad(what);
}

export function parseFacts(value: unknown): Facts {
  const facts = object(value, "facts");
  const head = object(facts.head, "head");
  const targets = array(facts.targets, "targets").map((item) => {
    const target = object(item, "target");
    if (typeof target.remote !== "boolean") bad("target remote");
    return {
      name: string(target.name, "target name"),
      ref: hex(target.ref, "target ref"),
      remote: target.remote,
    };
  });
  const defaultTarget =
    facts.defaultTarget === null
      ? null
      : hex(facts.defaultTarget, "default target");
  if (defaultTarget !== null && !targets.some((t) => t.ref === defaultTarget)) {
    bad("default target is not listed");
  }
  return {
    folder: string(facts.folder, "folder"),
    root: string(facts.root, "root"),
    name: string(facts.name, "name"),
    head: {
      kind: oneOf(head.kind, ["branch", "detached", "unborn"], "head kind"),
      name: string(head.name, "head name"),
    },
    operation:
      facts.operation === null
        ? null
        : oneOf(
            facts.operation,
            ["merge", "rebase", "cherry-pick", "revert"],
            "operation",
          ),
    defaultTarget,
    targets,
  };
}

const STATES: Record<string, State> = {
  ".": "unchanged",
  N: "new",
  M: "modified",
  R: "moved",
  D: "deleted",
};

/** A tree cannot hold an empty name. */
function filePath(value: unknown): string {
  const path = string(value, "path");
  return path.split("/").includes("") ? bad("path") : path;
}

function parseEntry(value: unknown): Entry {
  const [path, code, oldPath, ...rest] =
    typeof value === "string" ? [value, "."] : array(value, "file");
  const letters = string(code, "code");
  const state = STATES[letters.charAt(0)];
  const flags = letters.slice(1);
  if (
    state === undefined ||
    !/^[ucls]*$/.test(flags) ||
    new Set(flags).size !== flags.length ||
    rest.length > 0 ||
    (state === "moved") !== (oldPath !== undefined)
  ) {
    bad("file");
  }
  return {
    path: filePath(path),
    oldPath: oldPath === undefined ? null : filePath(oldPath),
    state,
    untracked: flags.includes("u"),
    conflicted: flags.includes("c"),
    symlink: flags.includes("l"),
    submodule: flags.includes("s"),
  };
}

export function parseList(value: unknown): List {
  const list = object(value, "list");
  return {
    snapshot: count(list.snapshot, "snapshot"),
    base: list.base === null ? null : string(list.base, "base"),
    files: array(list.files, "files").map(parseEntry),
  };
}

function parseVersion(value: unknown): Version {
  const version = object(value, "version");
  const type = oneOf(
    version.type,
    [
      "missing",
      "text",
      "not_utf8",
      "binary",
      "too_large",
      "symlink",
      "submodule",
    ],
    "version type",
  );
  switch (type) {
    case "text":
      return { type, text: string(version.text, "text") };
    case "not_utf8":
    case "binary":
      return { type, size: count(version.size, "size") };
    case "too_large":
      return {
        type,
        size: count(version.size, "size"),
        limit: count(version.limit, "limit"),
      };
    case "symlink":
      return { type, target: string(version.target, "target") };
    case "submodule":
      return {
        type,
        commit:
          version.commit === null || version.commit === undefined
            ? null
            : string(version.commit, "commit"),
      };
    default:
      return { type };
  }
}

export function parseVersions(value: unknown): Versions {
  const file = object(value, "file");
  return { old: parseVersion(file.old), new: parseVersion(file.new) };
}

export function parseError(value: unknown): ServerError {
  const error = object(value, "error");
  return {
    error: oneOf(error.error, ERROR_CODES, "error code"),
    message: string(error.message, "message"),
  };
}
