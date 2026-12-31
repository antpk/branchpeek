// The PDF frame's page.
import { type Frame, frameDocument } from "./frame.ts";

const STYLE =
  ":root{color-scheme:light dark}" +
  "body{margin:0;background:light-dark(#fff,#0a0a0a);" +
  "color:light-dark(#52525b,#a1a1aa);font:13px system-ui,sans-serif}" +
  "p{margin:0;padding:6px 8px}" +
  ".page{margin:0 8px 8px;overflow:hidden;background:#fff;color:#52525b;" +
  "border:1px solid light-dark(#d4d4d8,#3f3f46)}" +
  "canvas{display:block;width:100%;height:100%;object-fit:contain}";

export function pdfDocument(script: string): Frame {
  return frameDocument(
    script,
    `<title>PDF</title><style>${STYLE}</style>`,
    "style-src 'unsafe-inline'",
    // For pdf.js's decoders, which are inside the script.
    "'wasm-unsafe-eval'",
  );
}
