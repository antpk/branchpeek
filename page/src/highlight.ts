// Which files get colour. The diff component draws nothing for a language that
// is not in the bundle, so it is only ever given a name from here.
// No imports: the build and the tests run this file directly.

// The grammars in the bundle; scripts/build-page.ts reads this list. Ruby and
// PHP are left out for their size.
export const LANGUAGES = [
  "c",
  "cpp",
  "csharp",
  "css",
  "dockerfile",
  "go",
  "html",
  "ini",
  "java",
  "javascript",
  "json",
  "jsonc",
  "jsx",
  "kotlin",
  "make",
  "markdown",
  "python",
  "rust",
  "scss",
  "shellscript",
  "sql",
  "swift",
  "toml",
  "tsx",
  "typescript",
  "xml",
  "yaml",
] as const;

export type Language = (typeof LANGUAGES)[number] | "text";

const EXTENSIONS = new Map<string, Language>(
  Object.entries({
    c: "c",
    // Most .h files read well as C++, and many are.
    h: "cpp",
    cc: "cpp",
    cpp: "cpp",
    cxx: "cpp",
    hh: "cpp",
    hpp: "cpp",
    hxx: "cpp",
    cs: "csharp",
    css: "css",
    scss: "scss",
    go: "go",
    htm: "html",
    html: "html",
    cfg: "ini",
    ini: "ini",
    java: "java",
    cjs: "javascript",
    js: "javascript",
    mjs: "javascript",
    jsx: "jsx",
    json: "json",
    jsonc: "jsonc",
    kt: "kotlin",
    kts: "kotlin",
    mk: "make",
    markdown: "markdown",
    md: "markdown",
    py: "python",
    pyi: "python",
    rs: "rust",
    bash: "shellscript",
    sh: "shellscript",
    zsh: "shellscript",
    sql: "sql",
    swift: "swift",
    toml: "toml",
    tsx: "tsx",
    cts: "typescript",
    mts: "typescript",
    ts: "typescript",
    svg: "xml",
    xml: "xml",
    yaml: "yaml",
    yml: "yaml",
  } satisfies Record<string, Language>),
);

// Whole names, in lower case, that the extension does not tell.
const NAMES = new Map<string, Language>(
  Object.entries({
    ".bash_profile": "shellscript",
    ".bashrc": "shellscript",
    ".profile": "shellscript",
    ".zshrc": "shellscript",
    ".editorconfig": "ini",
    ".gitconfig": "ini",
    "cargo.lock": "toml",
    dockerfile: "dockerfile",
    containerfile: "dockerfile",
    gnumakefile: "make",
    makefile: "make",
    "tsconfig.json": "jsonc",
  } satisfies Record<string, Language>),
);

/** The bundled language of a file, by its name or path; else `text`. */
export function languageFor(fileName: string): Language {
  const name = fileName.slice(fileName.lastIndexOf("/") + 1).toLowerCase();
  const named = NAMES.get(name);
  if (named) return named;
  if (name.startsWith("dockerfile.")) return "dockerfile";
  const dot = name.lastIndexOf(".");
  return (dot < 0 ? undefined : EXTENSIONS.get(name.slice(dot + 1))) ?? "text";
}
