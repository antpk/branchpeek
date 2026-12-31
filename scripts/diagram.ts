// The Mermaid frame's page.
import { type Frame, frameDocument } from "./frame.ts";

const STYLE =
  "html,body{margin:0;background:transparent;overflow:hidden}" +
  "#drawn{overflow-x:auto;overflow-y:hidden}" +
  "#drawn>svg{display:block;margin:0 auto}" +
  // The page makes a frame no higher than `MAX_HEIGHT`: then it scrolls.
  "@media (min-height:4000px){html{overflow-y:auto}}";

export function diagramDocument(script: string): Frame {
  return frameDocument(
    script,
    `<title>Diagram</title><style>${STYLE}</style>`,
    "style-src 'unsafe-inline'; img-src data:",
  );
}
