// Marks the tree component has no setting for. A constructed style sheet, which
// the content security policy allows where a style element is blocked.

const MARKS = `
[data-conflicted] { --trees-item-git-status-color: var(--conflict-color); }
[data-conflicted] > [data-item-section="git"] > span { font-size: 0; }
[data-conflicted] > [data-item-section="git"] > span::after {
  content: "!";
  font-size: var(--trees-font-size);
  font-weight: 700;
}
[data-item-section="decoration"] { color: var(--trees-fg-muted); }
[data-conflicted] > [data-item-section="decoration"] { color: var(--conflict-color); }
/* In a narrow panel an old name would be cut at its start; the file header
   shows the whole old path. The query is on #panel, outside the shadow root. */
@container tree-panel (width < 300px) {
  [data-item-section="decoration"] [style*="--old-name"] { display: none; }
}
`;

export function addMarks(shadow: ShadowRoot): void {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(MARKS);
  shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
}
