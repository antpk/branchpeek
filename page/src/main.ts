import { CodeView } from "@pierre/diffs";
import { FileTree } from "@pierre/trees";
import { showFolder } from "./folder.ts";
import { THEMES } from "./setup.ts";

// Not used yet: exported so that the bundle already carries them, at the size
// and with the notices it will have.
export const components = { CodeView, FileTree, THEMES };

await showFolder(document, (url) => fetch(url));
