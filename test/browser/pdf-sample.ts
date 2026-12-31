// Made-up PDF files for the browser tests, written by hand: no library.

/**
 * A PDF of these objects, numbered from 1; the first is its catalogue. `more`
 * goes into its trailer.
 */
export function pdf(objects: string[], more = ""): Buffer {
  let text = "%PDF-1.7\n";
  const at = objects.map((object, i) => {
    const offset = text.length;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = text.length;
  text +=
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${more}>>\n` +
    `startxref\n${table}\n%%EOF\n`;
  return Buffer.from(text, "latin1");
}

const stream = (content: string, more = "") =>
  `<< /Length ${content.length} ${more}>>\nstream\n${content}\nendstream`;

/** `count` pages of one size, each with the same black square. */
export function pages(count: number, width: number, height: number): Buffer {
  const kids = Array.from({ length: count }, (_, i) => `${i + 4} 0 R`);
  return pdf([
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${count} /Kids [${kids.join(" ")}] >>`,
    stream(`0 0 0 rg 0 0 ${width / 2} ${height / 2} re f`),
    ...kids.map(
      () =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 3 0 R >>`,
    ),
  ]);
}

/**
 * One page behind a password. The two checks of the standard security handler
 * are made up, so no password, also the empty one, fits.
 */
export function lockedPdf(): Buffer {
  const id = "<00112233445566778899aabbccddeeff>";
  return pdf(
    [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] >>",
      `<< /Filter /Standard /V 1 /R 2 /P -4 /O <${"11".repeat(32)}> /U <${"22".repeat(32)}> >>`,
    ],
    `/Encrypt 4 0 R /ID [${id} ${id}] `,
  );
}

export const PAGE = { width: 600, height: 800 };
/** The bottom of each thing that could be clicked, from the page's bottom. */
export const SPOTS = [640, 560, 480, 400, 320, 240, 160];
export const SPOT = { left: 50, width: 300, height: 60 };

/** One page with everything a PDF can do to a reader. */
export function hostilePdf(trap: string): Buffer {
  const script = `app.alert('bp-mark'); app.launchURL('${trap}/pdf-script', true); this.submitForm('${trap}/pdf-submit');`;
  const action = `<< /S /JavaScript /JS (${script.replace(/[()\\]/g, "\\$&")}) >>`;
  const rect = (i: number) => {
    const y = SPOTS[i] as number;
    return `/Rect [${SPOT.left} ${y} ${SPOT.left + SPOT.width} ${y + SPOT.height}]`;
  };
  const link = (i: number, does: string) =>
    `<< /Type /Annot /Subtype /Link ${rect(i)} /Border [0 0 2] /A ${does} >>`;
  return pdf([
    "<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R " +
      "/AA << /WC 5 0 R >> /AcroForm << /Fields [11 0 R 12 0 R] /NeedAppearances true >> " +
      "/Names << /JavaScript << /Names [(start) 5 0 R] >> " +
      "/EmbeddedFiles << /Names [(attached.html) 6 0 R] >> >> >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.width} ${PAGE.height}] /Contents 4 0 R ` +
      "/AA << /O 5 0 R >> /Annots [8 0 R 9 0 R 10 0 R 11 0 R 12 0 R 13 0 R 14 0 R] >>",
    stream("0 0 0 rg 400 100 150 150 re f"),
    action,
    "<< /Type /Filespec /F (attached.html) /EF << /F 7 0 R >> >>",
    stream(
      `<script>console.log('bp-mark')</script><img src="${trap}/attached">`,
      "/Type /EmbeddedFile ",
    ),
    link(0, `<< /S /URI /URI (${trap}/pdf-link) >>`),
    link(1, action),
    link(2, `<< /S /Launch /F (${trap}/pdf-launch) >>`),
    `<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) /V (made up) ${rect(3)} /AA << /Fo 5 0 R /D 5 0 R >> >>`,
    `<< /Type /Annot /Subtype /Widget /FT /Btn /Ff 65536 /T (send) ${rect(4)} /A << /S /SubmitForm /F (${trap}/pdf-form) >> >>`,
    `<< /Type /Annot /Subtype /FileAttachment /FS 6 0 R ${rect(5)} >>`,
    link(
      6,
      `<< /S /GoToR /F (${trap}/pdf-remote.pdf) /D [0 /Fit] /NewWindow true >>`,
    ),
  ]);
}
