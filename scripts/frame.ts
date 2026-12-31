// A frame's page: one HTML document with its script inside it, and the content
// security policy that allows that script and no other.
import { createHash } from "node:crypto";
import { Script } from "node:vm";

export type Frame = { html: string; policy: string };

/**
 * Takes the bundled script, which must be minified and so without comments.
 * `head` is ready HTML, and `sources` the policy's directives for what else the
 * frame may load.
 */
export function frameDocument(
  script: string,
  head: string,
  sources: string,
  /** What else `script-src` allows. */
  scripts = "",
): Frame {
  // Either could end the script element, or hide its end, inside a string or a
  // regular expression. Both escapes mean the same character there.
  const safe = script
    .replace(/<\/(script)/gi, "<\\/$1")
    .replaceAll("<!--", "<\\x21--");
  // Fails the build if a replacement was not inside a literal.
  new Script(safe);
  // The HTML parser would change these, and the hash would no longer match.
  if (safe.includes("\r") || safe.includes("\0")) {
    throw new Error("a frame's script holds a CR or NUL character");
  }
  const hash = createHash("sha256").update(safe).digest("base64");
  return {
    html:
      `<!doctype html>\n<html lang="en"><head><meta charset="utf-8">` +
      `${head}</head><body><script>${safe}</script></body></html>\n`,
    policy:
      `default-src 'none'; script-src 'sha256-${hash}'` +
      `${scripts && ` ${scripts}`}; ${sources}; ` +
      "base-uri 'none'; form-action 'none'; frame-ancestors 'self'; " +
      "sandbox allow-scripts",
  };
}

/** The frame that draws an HTML file. Its styles come with the file. */
export function htmlDocument(script: string): Frame {
  return frameDocument(
    script,
    "<title>Page</title>",
    "style-src 'unsafe-inline'; img-src data:; font-src data:",
  );
}
