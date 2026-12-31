// The licence notices that travel with the program: Branchpeek's own, then those
// of everything from others that is in the built page or linked into the binary.
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const LICENCE_FILE = /^(licen[cs]e|copying|unlicense)([.-]|$)/i;
const NOTICE_FILE = /^notice([.-]|$)/i;

const MIT = `Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

// The licences a bundled package may state.
const ALLOWED =
  /^(MIT|ISC|0BSD|BSD-[23]-Clause|Apache-2\.0|Unlicense|\(MPL-2\.0 OR Apache-2\.0\))$/i;
// How the text of the MIT licence starts, for a package that names none.
const MIT_TEXT = /Permission\s+is\s+hereby\s+granted,\s+free\s+of\s+charge/;

// Packages that ship no licence file. Each states its licence elsewhere.
const WITHOUT_FILE: Record<string, string> = {
  // Named in its package.json.
  lru_map: `MIT License

Copyright (c) Rasmus Andersson

${MIT}`,
  // Stated only in its README.
  fastdom: `MIT License

Copyright (c) 2016 Wilson Page

${MIT}`,
};

// Licence files that a package keeps below its top folder, for what of it is in
// the bundle: pdf.js's decoders.
const ALSO: Record<string, string[]> = {
  "pdfjs-dist": [
    "wasm/LICENSE_JBIG2",
    "wasm/LICENSE_PDFJS_JBIG2",
    "wasm/LICENSE_OPENJPEG",
    "wasm/LICENSE_PDFJS_OPENJPEG",
  ],
};

// core-js is not installed: pdf.js's legacy build has it inside, and names its
// version and copyright there.
function coreJsNotice(root: string): string {
  const built = readFileSync(
    join(root, "node_modules/pdfjs-dist/legacy/build/pdf.mjs"),
    "utf8",
  );
  const version = /version: '([\d.]+)',\s*mode:/.exec(built)?.[1];
  const copyright = /copyright: '© ([^']*?) All rights reserved/.exec(
    built,
  )?.[1];
  if (!version || !copyright) throw new Error("core-js in pdf.js is not named");
  return section(`core-js ${version} (MIT), inside pdfjs-dist`, [
    `Copyright (c) ${copyright}`,
    MIT,
  ]);
}

const TEXTMATE = `The bundle's README.mdown says:

Permission to copy, use, modify, sell and distribute this
software is granted. This software is provided "as is" without
express or implied warranty, and with no claim as to its
suitability for any purpose.`;

// Grammars that the tm-grammars NOTICE does not cover.
const GRAMMARS_WITHOUT_NOTICE: Record<string, string> = {
  toml: `https://github.com/textmate/toml.tmbundle\n\n${TEXTMATE}`,
  yaml: `https://github.com/textmate/yaml.tmbundle\n\n${TEXTMATE}`,
};

function section(title: string, texts: string[]): string {
  const body = texts.map((text) => text.replaceAll("\r\n", "\n").trim());
  return `${"=".repeat(78)}\n${title}\n${"=".repeat(78)}\n\n${body.join("\n\n")}\n`;
}

// The licence files of a package folder, then its NOTICE files. `licensed` says
// whether there was a licence among them.
function filesOf(folder: string): { texts: string[]; licensed: boolean } {
  const names = readdirSync(folder).sort();
  const licences = names.filter((name) => LICENCE_FILE.test(name));
  const notices = names.filter((name) => NOTICE_FILE.test(name));
  return {
    texts: [...licences, ...notices].map((name) =>
      readFileSync(join(folder, name), "utf8"),
    ),
    licensed: licences.length > 0,
  };
}

/** The package folders that the bundled files come from. */
export function packageFolders(inputs: string[]): string[] {
  const folders = new Set<string>();
  for (const input of inputs) {
    const found = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input);
    if (found?.[1]) folders.add(found[1]);
  }
  return [...folders].sort();
}

/**
 * The notice of one npm package. Throws when no licence is known for it, or one
 * that is not allowed.
 */
export function packageNotice(folder: string): string {
  const { name, version, license } = JSON.parse(
    readFileSync(join(folder, "package.json"), "utf8"),
  ) as { name: string; version: string; license?: string };
  const { texts, licensed } = filesOf(folder);
  if (!licensed) {
    const stated = WITHOUT_FILE[name];
    if (!stated) throw new Error(`no licence text for the package ${name}`);
    texts.unshift(stated);
  }
  const allowed = license
    ? ALLOWED.test(license)
    : texts.some((text) => MIT_TEXT.test(text));
  if (!allowed) {
    throw new Error(
      `the licence of the package ${name} is not allowed: ${license ?? "not MIT"}`,
    );
  }
  for (const file of ALSO[name] ?? []) {
    texts.push(`${file}:\n\n${readFileSync(join(folder, file), "utf8")}`);
  }
  return section(`${name} ${version} (${license ?? "see below"})`, texts);
}

/**
 * The notices of the grammars in the bundle. They come from many projects, whose
 * notices the tm-grammars package collects: one block for one or more grammars.
 */
export function grammarNotices(names: string[], notice: string): string {
  const blocks = notice.replaceAll("\r\n", "\n").split(/^={20,}\n/m);
  const used = new Set<string>();
  const missing = new Set(names);
  for (const block of blocks) {
    const files = /^Files:\s*(.*)$/m.exec(block)?.[1]?.split(/,\s*/) ?? [];
    for (const file of files) {
      const name = file.trim().replace(/\.json$/, "");
      if (missing.delete(name)) used.add(block);
    }
  }
  const stated = [...missing].sort().map((name) => {
    const text = GRAMMARS_WITHOUT_NOTICE[name];
    if (!text) throw new Error(`no licence text for the grammar ${name}`);
    return `Files:   ${name}.json\n${text}`;
  });
  return section("Grammars, as collected by tm-grammars", [...used, ...stated]);
}

// The crates the program is linked with: the normal dependencies, all the way.
function crateNotices(root: string): string[] {
  const result = spawnSync(
    "cargo",
    ["metadata", "--format-version", "1", "--locked"],
    { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 },
  );
  if (result.status !== 0) throw new Error(`cargo metadata: ${result.stderr}`);
  const { packages, resolve } = JSON.parse(result.stdout) as {
    packages: {
      id: string;
      name: string;
      version: string;
      license: string;
      manifest_path: string;
    }[];
    resolve: {
      root: string;
      nodes: {
        id: string;
        deps: { pkg: string; dep_kinds: { kind: string | null }[] }[];
      }[];
    };
  };
  const linked = new Set([resolve.root]);
  // A set visits what is added to it while it is walked.
  for (const id of linked) {
    for (const dep of resolve.nodes.find((n) => n.id === id)?.deps ?? []) {
      if (dep.dep_kinds.some((k) => k.kind === null)) linked.add(dep.pkg);
    }
  }
  linked.delete(resolve.root);
  return packages
    .filter((crate) => linked.has(crate.id))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((crate) => {
      const { texts, licensed } = filesOf(dirname(crate.manifest_path));
      if (!licensed)
        throw new Error(`no licence text for the crate ${crate.name}`);
      return section(
        `${crate.name} ${crate.version}, Rust crate (${crate.license})`,
        texts,
      );
    });
}

// The Rust standard library is linked into the program. It is offered under
// either of two licences. The Apache one is read from a bundled package that
// ships its full text, since a minimal toolchain may not carry it.
export function standardLibraryNotice(root: string): string {
  const apache = readFileSync(
    join(root, "node_modules/@pierre/diffs/LICENSE.md"),
    "utf8",
  );
  const from = apache.indexOf("Apache License");
  if (from < 0) throw new Error("no Apache licence text for the Rust library");
  return section("Rust standard library (MIT OR Apache-2.0)", [
    "Copyright (c) The Rust Project Contributors",
    MIT,
    apache.slice(from),
  ]);
}

// The Linux downloads are static: musl and LLVM's libunwind, which come with
// Rust's musl target, are inside the program. Their texts are kept in
// licenses/, from musl 1.2.5 and LLVM's libunwind/LICENSE.TXT.
export function staticLibraryNotices(root: string): string[] {
  const text = (name: string) =>
    readFileSync(join(root, "licenses", name), "utf8");
  return [
    section("musl C library (MIT), in the static Linux build", [
      text("musl.txt"),
    ]),
    section(
      "LLVM libunwind (Apache-2.0 WITH LLVM-exception), in the static Linux build",
      [text("libunwind.txt")],
    ),
  ];
}

// Each grammar file exports its own grammar last, after those it embeds.
async function grammarName(file: string): Promise<string> {
  const module = (await import(pathToFileURL(file).href)) as {
    default: { name: string }[];
  };
  const name = module.default.at(-1)?.name;
  if (!name) throw new Error(`no grammar in ${file}`);
  return name;
}

/** All notices. `inputs` are the files with code in the bundle. */
export async function notices(root: string, inputs: string[]): Promise<string> {
  const own = readFileSync(join(root, "LICENSE"), "utf8");
  const folders = packageFolders(inputs).map((folder) => join(root, folder));
  const grammars = await Promise.all(
    inputs
      .filter((input) => input.includes("node_modules/@shikijs/langs/"))
      .map((input) => grammarName(join(root, input))),
  );
  const collected = readFileSync(
    join(root, "node_modules/tm-grammars/NOTICE"),
    "utf8",
  );
  return [
    section("Branchpeek", [own]),
    ...folders.map(packageNotice),
    ...(inputs.some((input) => input.includes("node_modules/pdfjs-dist/"))
      ? [coreJsNotice(root)]
      : []),
    grammarNotices(grammars, collected),
    ...crateNotices(root),
    standardLibraryNotice(root),
    ...staticLibraryNotices(root),
  ].join("\n");
}
