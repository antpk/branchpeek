// The lexer of `marked`, in a thread of its own: some short documents keep it
// busy for half a minute. `lex.ts` asks it, and ends it when it takes too long.

import { Lexer } from "marked";

addEventListener("message", ({ data }: MessageEvent<string>) => {
  try {
    postMessage({ tokens: new Lexer({ gfm: true }).lex(data) });
  } catch {
    // Also when the tokens are too deeply nested to be copied to the page.
    postMessage({ tokens: null });
  }
});
