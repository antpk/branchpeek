// Scans what a push would publish. Git writes one line per ref to stdin:
// <local ref> <local sha> <remote ref> <remote sha>
import { text } from "node:stream/consumers";
import { ScanError } from "./gitleaks.ts";
import {
  failure,
  git,
  type PushedPiece,
  type ScanResult,
  scan,
} from "./scan.ts";

// What annotated tags publish besides history, following a tag of a tag. Ends at
// a commit, or throws: nothing else can be scanned.
function tagPieces(root: string, sha: string): PushedPiece[] {
  const pieces: PushedPiece[] = [];
  let object = sha;
  for (;;) {
    const type = git(root, ["cat-file", "-t", object]).trim();
    if (type === "commit") return pieces;
    if (type !== "tag") {
      throw new ScanError("a pushed object does not end in a commit");
    }
    const [headers = "", ...message] = git(root, [
      "cat-file",
      "tag",
      object,
    ]).split("\n\n");
    const header = (name: string) =>
      headers
        .split("\n")
        .find((line) => line.startsWith(`${name} `))
        ?.slice(name.length + 1) ?? "";
    const label = `tag ${object.slice(0, 12)}`;
    pieces.push(
      { part: "pushed name", label: `${label} name`, text: header("tag") },
      {
        part: "pushed name",
        label: `${label} tagger email or name`,
        text: header("tagger").replace(/ \d+ [+-]\d{4}$/, ""),
      },
      {
        part: "tag message",
        label: `${label} message`,
        text: message.join("\n\n"),
      },
    );
    object = header("object");
  }
}

async function scanPush(root: string, input: string): Promise<ScanResult> {
  try {
    const revs: string[] = [];
    const pushed: PushedPiece[] = [];
    for (const [index, line] of input.split("\n").filter(Boolean).entries()) {
      // The local ref may hold spaces, so the fields are taken from the end.
      const fields = line.split(" ");
      if (fields.length < 4) throw new ScanError("unreadable input from git");
      const [sha = "", remoteRef = ""] = fields.slice(-3);
      // All zeros is a deletion: it publishes nothing.
      if (/^0+$/.test(sha)) continue;
      revs.push(sha);
      // The label must not hold the name: the name may be the private value.
      const label = `ref name on push line ${index + 1}`;
      pushed.push({ part: "pushed name", label, text: remoteRef });
      pushed.push(...tagPieces(root, sha));
    }
    if (revs.length === 0) return { code: 0, output: [] };
    return await scan(root, { revs, skipWorkingFiles: true, pushed });
  } catch (error) {
    return failure(error);
  }
}

const { code, output } = await scanPush(".", await text(process.stdin));
for (const line of output) console.log(line);
if (code !== 0) console.log("pre-push: push stopped");
process.exitCode = code;
