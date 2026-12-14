/**
 * The printer's ornament on download title pages (#2235, part of #1464).
 *
 * PRIOR ART: scripts/lib/ornament-mark.mjs renders and reads the mark; scripts/maintenance/
 * bake-ornament-mark.mjs writes the asset this embeds. Nothing in src/ placed an ornament before.
 *
 * src/assets/ornaments/sl-ornament-1.png is a 1555 Vesalius woodcut headpiece whose ink carries an
 * invisible mark (±3 brightness levels; the eye cannot tell it from the original). Downloaded EPUBs
 * carry no hidden text mark (Kindle rules) and PDFs lose it during layout, but people repost the whole
 * file and rarely touch its pictures, so the ornament still says the file came from us
 * (scripts/audit/detect-ornament.mjs). It is a fixed file: nothing is rendered per download and no
 * secret is needed here. A missing file never blocks a download: the title page simply has no ornament.
 */
import fs from 'fs';
import path from 'path';

export const ORNAMENT_FILE = path.join(process.cwd(), 'src/assets/ornaments/sl-ornament-1.png');
const ORNAMENT_ASPECT = 1280 / 342; // the baked plate, margin included
// Woodcut headpiece from Vesalius, De humani corporis fabrica (1555). Decorative: alt="" so screen
// readers skip it rather than read a caption on every title page.

function ornamentAvailable(): boolean {
  try { return fs.statSync(ORNAMENT_FILE).isFile(); } catch { return false; }
}

/** The ornament as EPUB title-page HTML (epub-gen-memory embeds file:// images), or '' if absent. */
export function ornamentEpubHtml(): string {
  if (!ornamentAvailable()) return '';
  return `<div class="ornament" style="text-align:center;margin:1.5em 0"><img src="file://${ORNAMENT_FILE}" alt="" role="presentation" style="width:70%;max-width:420px"/></div>`;
}

/**
 * The ornament for an EPUB we zip by hand (Loeb, facsimile, images-only, scholarly/bilingual; #2235).
 * Those builders write their own manifest, so they need the bytes, the manifest line and the title-page
 * HTML together. `href` is relative to OEBPS/. Returns null when the asset is missing.
 */
export function ornamentEpubPackage(): { href: string; buffer: Buffer; manifestItem: string; html: string } | null {
  if (!ornamentAvailable()) return null;
  const href = 'images/ornament.png';
  return {
    href,
    buffer: fs.readFileSync(ORNAMENT_FILE),
    manifestItem: `<item id="ornament" href="${href}" media-type="image/png"/>`,
    html: `<div class="ornament" style="text-align:center;margin:1.5em 0"><img src="${href}" alt="" role="presentation" style="width:70%;max-width:420px"/></div>`,
  };
}

/** Draw the ornament centred at the current position of a pdfkit document, and move below it. */
export function drawPdfOrnament(doc: PDFKit.PDFDocument, widthPt = 260): void {
  if (!ornamentAvailable()) return;
  const height = widthPt / ORNAMENT_ASPECT;
  const x = (doc.page.width - widthPt) / 2;
  try {
    doc.image(ORNAMENT_FILE, x, doc.y, { width: widthPt });
    doc.y += height;
  } catch {
    // An ornament that will not embed must not cost the reader the download.
  }
}
