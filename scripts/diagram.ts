// The Mermaid frame's page: one HTML document with its script inside it, and the
// content security policy that allows that script and no other.
import { createHash } from "node:crypto";
import { Script } from "node:vm";

const STYLE =
  "html,body{margin:0;background:transparent;overflow:hidden}" +
  "#drawn{overflow-x:auto;overflow-y:hidden}" +
  "#drawn>svg{display:block;margin:0 auto}" +
  // The page makes a frame no higher than `MAX_HEIGHT`: then it scrolls.
  "@media (min-height:4000px){html{overflow-y:auto}}";

/** Takes the bundled script, which must be minified and so without comments. */
export function diagramDocument(script: string): {
  html: string;
  policy: string;
} {
  // Either could end the script element, or hide its end, inside a string or a
  // regular expression. Both escapes mean the same character there.
  const safe = script
    .replace(/<\/(script)/gi, "<\\/$1")
    .replaceAll("<!--", "<\\x21--");
  // Fails the build if a replacement was not inside a literal.
  new Script(safe);
  // The HTML parser would change these, and the hash would no longer match.
  if (safe.includes("\r") || safe.includes("\0")) {
    throw new Error("the diagram script holds a CR or NUL character");
  }
  const hash = createHash("sha256").update(safe).digest("base64");
  return {
    html:
      `<!doctype html>\n<html lang="en"><head><meta charset="utf-8">` +
      `<title>Diagram</title><style>${STYLE}</style></head>` +
      `<body><script>${safe}</script></body></html>\n`,
    policy:
      `default-src 'none'; script-src 'sha256-${hash}'; ` +
      "style-src 'unsafe-inline'; img-src data:; base-uri 'none'; " +
      "form-action 'none'; frame-ancestors 'self'; sandbox allow-scripts",
  };
}
