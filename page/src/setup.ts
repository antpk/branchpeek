// The two themes the page uses. Importing this registers them; the build leaves
// every other theme out. The grammars are the list in highlight.ts.
import { registerCustomTheme } from "@pierre/diffs";

// The themes' own types do not quite match the loader's, hence the casts.
type Loader = Parameters<typeof registerCustomTheme>[1];
registerCustomTheme(
  "pierre-light",
  (() => import("@pierre/theme/pierre-light")) as unknown as Loader,
);
registerCustomTheme(
  "pierre-dark",
  (() => import("@pierre/theme/pierre-dark")) as unknown as Loader,
);

export const THEMES = { light: "pierre-light", dark: "pierre-dark" } as const;
