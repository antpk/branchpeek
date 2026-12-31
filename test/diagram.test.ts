import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { MAX_HEIGHT } from "../page/src/diagram-rules.ts";
import { diagramDocument } from "../scripts/diagram.ts";

test("the frame's script cannot end its element and has the policy's hash", () => {
  const source =
    'result = ["</script>", "</SCRIPT>", "<!--<script>", /<!--/u.test("<!--")];';
  const { html, policy } = diagramDocument(source);
  const [, script = ""] = /<script>([\s\S]*)<\/script>/.exec(html) ?? [];
  assert.doesNotMatch(script, /<\/script|<!--/i);
  const context: { result?: unknown[] } = {};
  runInNewContext(script, context);
  assert.deepEqual(
    [...(context.result ?? [])],
    ["</script>", "</SCRIPT>", "<!--<script>", true],
  );
  const hash = createHash("sha256").update(script).digest("base64");
  assert.ok(policy.includes(`script-src 'sha256-${hash}';`), policy);
  // A real CR or NUL would be changed by the HTML parser.
  assert.throws(() => diagramDocument("`a\r`"), /CR or NUL/);
});

test("a frame at its greatest height scrolls what is taller", () => {
  const { html } = diagramDocument("");
  assert.ok(
    html.includes(`@media (min-height:${MAX_HEIGHT}px){html{overflow-y:auto}}`),
  );
});
