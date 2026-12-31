// The lexer of `marked`, in a thread of its own: some short documents keep it
// busy for half a minute. `lex.ts` asks it, and ends it when it takes too long.

import { Lexer } from "marked";

// Several documents, as of one notebook, are lexed under one time limit.
addEventListener("message", ({ data }: MessageEvent<string | string[]>) => {
  const lex = (source: string) => new Lexer({ gfm: true }).lex(source);
  try {
    postMessage({
      tokens: typeof data === "string" ? lex(data) : data.map(lex),
    });
  } catch {
    // Also when the tokens are too deeply nested to be copied to the page.
    postMessage({ tokens: null });
  }
});
