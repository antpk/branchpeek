// Builds page/dist/, which the program embeds: the page's script as one bundled
// file, its HTML and CSS, and the licence notices of what is inside.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { build, type Plugin } from "esbuild";
import { LANGUAGES } from "../page/src/highlight.ts";
import { diagramDocument } from "./diagram.ts";
import { type Frame, htmlDocument } from "./frame.ts";
import { notices } from "./notices.ts";
import { pdfDocument } from "./pdf.ts";

const root = join(import.meta.dirname, "..");
const page = join(root, "page");
const dist = join(page, "dist");

// What stands in for the parts of the components that the page does not use.
// Each is named by the exact specifier that is imported. A new import from one
// of these in a later version fails the build.
const STAND_INS: Record<string, string> = {
  // Only the listed grammars, in place of every one that Shiki has.
  "shiki/langs": `export const bundledLanguages = {${LANGUAGES.map(
    (name) => `${name}: () => import("@shikijs/langs/${name}")`,
  ).join(",")}};`,
  // GLSL, which the C++ grammar embeds, has no licence.
  "@shikijs/langs/glsl": "export default [];",
  // The other highlighting engines: the page uses the JavaScript one.
  "shiki/wasm": "export default undefined;",
  "shiki/engine/oniguruma": "export const createOnigurumaEngine = undefined;",
  "@pierre/highlights":
    "export const codeToTokens = undefined, isSupportedLanguage = undefined, registerLanguages = undefined, LiveTokenizer = undefined;",
  "@pierre/highlights/themes/loader": "export const themes = {};",
  // The catalogue of every theme; setup.ts registers the two in use.
  "@pierre/theming/themes":
    "export const themes = { getTheme: () => undefined };",
  // The WebAssembly differ, which the page may not run. It has jsdiff's API.
  "@pierre/patches":
    'export { createTwoFilesPatch, diffChars, diffWordsWithSpace } from "diff";',
};

const standIns: Plugin = {
  name: "stand-ins",
  setup(builder) {
    // Not esbuild's `alias`, which would also take every path below a name.
    builder.onResolve({ filter: /^(shiki|@shikijs|@pierre)\// }, (args) =>
      args.path in STAND_INS
        ? { path: args.path, namespace: "stand-in" }
        : undefined,
    );
    // The grammars import each other by relative path.
    builder.onResolve({ filter: /^\.\/glsl\.mjs$/ }, () => ({
      path: "@shikijs/langs/glsl",
      namespace: "stand-in",
    }));
    builder.onLoad({ filter: /.*/, namespace: "stand-in" }, (args) => ({
      contents: STAND_INS[args.path],
      resolveDir: root,
      loader: "js",
    }));
  },
};

// Maths in a diagram's label is not supported: KaTeX is large and has an open
// advisory.
const noMaths: Plugin = {
  name: "no-maths",
  setup(builder) {
    builder.onResolve({ filter: /^katex(\/|$)/ }, () => ({
      path: "katex",
      namespace: "stand-in",
    }));
    builder.onLoad({ filter: /^katex$/, namespace: "stand-in" }, () => ({
      contents: "export default undefined;",
      loader: "js",
    }));
  },
};

function typeCheck(): void {
  const tsc = join(root, "node_modules/typescript/bin/tsc");
  const result = spawnSync(
    process.execPath,
    [tsc, "-p", join(page, "tsconfig.json")],
    { stdio: "inherit" },
  );
  if (result.status !== 0) process.exit(1);
}

typeCheck();
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
const result = await build({
  absWorkingDir: root,
  // Separate files: the entrance's script needs none of the page's, and the
  // lexer's worker is loaded by its own address.
  entryPoints: [
    "page/src/main.ts",
    "page/src/open.ts",
    "page/src/lex-worker.ts",
  ],
  outdir: "page/dist",
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  // Their licences are in notices.txt.
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [standIns],
  metafile: true,
  logLevel: "warning",
});

const opener = result.metafile.outputs["page/dist/open.js"];
if (
  !opener ||
  Object.keys(opener.inputs).some((path) => !path.startsWith("page/src/"))
) {
  throw new Error("open.js must hold only our own code");
}
// The lexer is large and runs only in its worker.
const main = result.metafile.outputs["page/dist/main.js"];
if (
  !main ||
  Object.keys(main.inputs).some((path) =>
    path.startsWith("node_modules/marked/"),
  )
) {
  throw new Error("main.js must not hold marked");
}
// The Mermaid frame's script: one file, which goes inside its HTML.
const diagram = await build({
  absWorkingDir: root,
  entryPoints: ["page/diagram/main.ts"],
  outfile: "page/dist/diagram.js",
  write: false,
  bundle: true,
  format: "iife",
  target: "es2022",
  minify: true,
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  plugins: [noMaths],
  metafile: true,
  logLevel: "warning",
});
// The HTML frame's script, in the same way.
const html = await build({
  absWorkingDir: root,
  entryPoints: ["page/html/main.ts"],
  outfile: "page/dist/html.js",
  write: false,
  bundle: true,
  format: "iife",
  target: "es2022",
  minify: true,
  legalComments: "none",
  metafile: true,
  logLevel: "warning",
});
// The PDF frame's script, with pdf.js and its decoders inside.
const pdf = await build({
  absWorkingDir: root,
  entryPoints: ["page/pdf/main.ts"],
  outfile: "page/dist/pdf.js",
  write: false,
  bundle: true,
  format: "iife",
  target: "es2022",
  minify: true,
  legalComments: "none",
  loader: { ".wasm": "binary" },
  // pdf.js uses it only to find files that the frame never asks it to.
  define: { "import.meta.url": '""' },
  metafile: true,
  logLevel: "warning",
});
const outputs = [result, diagram, html, pdf].flatMap((built) =>
  Object.values(built.metafile.outputs),
);
// Whole files: nothing may be left for the page to fetch from elsewhere.
const outside = outputs.flatMap((o) => o.imports);
if (outside.length > 0) {
  throw new Error(
    `not in the bundle: ${outside.map((i) => i.path).join(", ")}`,
  );
}
const inputs = [
  ...new Set(
    outputs
      .flatMap((output) => Object.entries(output.inputs))
      .filter(
        ([path, { bytesInOutput }]) => bytesInOutput > 0 && !path.includes(":"),
      )
      .map(([path]) => path),
  ),
];
// Writes NAME.html.gz and NAME.csp.
function writeFrame(
  name: string,
  outputs: { text: string }[],
  make: (script: string) => Frame,
): void {
  const script = outputs[0];
  if (!script || outputs.length !== 1) {
    throw new Error(`the ${name} script must be one file`);
  }
  const frame = make(script.text);
  // The same bytes for the same input: the header holds no time or name.
  writeFileSync(
    join(dist, `${name}.html.gz`),
    gzipSync(frame.html, { level: 9 }),
  );
  writeFileSync(join(dist, `${name}.csp`), frame.policy);
}
writeFrame("diagram", diagram.outputFiles, diagramDocument);
writeFrame("html", html.outputFiles, htmlDocument);
writeFrame("pdf", pdf.outputFiles, pdfDocument);
writeFileSync(join(dist, "notices.txt"), await notices(root, inputs));
copyFileSync(join(page, "index.html"), join(dist, "index.html"));
copyFileSync(join(page, "src/style.css"), join(dist, "style.css"));
