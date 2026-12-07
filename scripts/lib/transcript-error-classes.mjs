/**
 * PRIOR ART: src/lib/book-opening-passage.ts looksClipped (#1185) — the clipped-column rule, in TypeScript behind
 * transcriptRunningText, which a script cannot import; ported here as `looksClippedText` on the stored text with the
 * page furniture stripped (tests/unit/transcript-error-classes.test.ts pins the two to the same answer on fixtures).
 * scripts/lib/english-longs.mjs — the long-s rule (used, not copied). scripts/audit/dropped-line-candidates.mjs and
 * headword-mark-drop.mjs — other dropped-text classes (a whole line, a dictionary headword mark), not a lost initial.
 *
 * transcript-error-classes.mjs — the three English transcription errors of #1188, per page, text only (no image):
 *
 *   longs      a long s read as f ("reafon", "compofed", "againft"): findEnglishLongS. `det` tokens are repaired by
 *              rule (applyEnglishLongS); `amb` tokens (fame/same, fit/sit) need the image.
 *   dropcap    a paragraph opening on a fragment that becomes a word with one capital prepended: the decorated
 *              initial was read as a picture or skipped ("HE use" for "THE use", "ASISHTHA" for "VASISHTHA").
 *   clipped    a column cut by the scan's edge: three or more lines, and at least a tenth of them, begin with a
 *              1–3 letter lower-case fragment that is not a word.
 *
 * Only `longs` has a text-only repair. A lost initial and a clipped column are fixed by reading the image again.
 */
import { findEnglishLongS, lexicon } from './english-longs.mjs';
import { stripMarkupTags } from './strip-markup-tags.mjs';

/** Short words a printed line may begin with (book-opening-passage.ts SHORT_WORDS, #1185). */
const SHORT_WORDS = new Set(('a i o an as at be by do go he if in is it me my no of on or so to up us we ye '
  + 'all and any are but can did for had has her him his how its may nor not now one our out own see she '
  + 'the too two was way who why yet you thy thee hee wee doe ere let saw say set sun use men man day').split(' '));

/** Tags whose contents are not the running text (furniture, descriptions, metadata). */
const FURNITURE = /<(image-desc|vocab|meta|note|warning|margin|header|page-num|footnote|sig|catchword|language|page-type|script|scan-quality|columns|folio|gloss)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g;

/** The clipped-column rule of #1185, on a stored transcription. */
export function looksClippedText(ocr) {
  const body = stripMarkupTags(String(ocr || '').replace(FURNITURE, ' '), ' ');
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => /\p{L}/u.test(l));
  let cut = 0;
  for (let i = 0; i < lines.length; i++) {
    if (i > 0 && /-$/.test(lines[i - 1])) continue; // the rest of a word broken at the line end
    const first = lines[i].match(/^[a-z]+/)?.[0];
    if (first && first.length <= 3 && !SHORT_WORDS.has(first)) cut++;
  }
  return cut >= 3 && cut / lines.length >= 0.1;
}

const META = /<(vocab|meta|warning|language|page-type|script|scan-quality|columns)(?:\s[^>]*)?>[\s\S]*?<\/\1>/g;
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Paragraph openers that read as a word with its initial lost. A paragraph starts the body, follows a blank line, or
 * follows an image description. Returns [{ at, opener, next, letter, why }]:
 *   why 'fragment'  the opener is not a word and exactly one capital makes it one (ASISHTHA → VASISHTHA)
 *   why 'caps'      an ALL-CAPS opener on the measured list (HE → THE, NE → ONE), followed by a lower-case word:
 *                   the small capitals that follow a drop cap
 */
export function findLostInitials(ocr) {
  const { words, dropcapOpeners } = lexicon();
  const t = String(ocr || '').replace(META, (m) => ' '.repeat(m.length));
  const out = [];
  const re = /(^|\n[ \t]*\n|<\/image-desc>\s*)([#>*_ \t]*)([A-Z][A-Za-z]*)(?=[\s,.;:])[ \t]+([A-Za-z]+)?/g;
  let m;
  while ((m = re.exec(t))) {
    const opener = m[3], next = m[4] || '', lw = opener.toLowerCase();
    if (opener.length < 2) continue;
    const at = m.index + m[1].length + m[2].length;
    const allCaps = opener === opener.toUpperCase();
    if (allCaps && dropcapOpeners[opener] && next && next === next.toLowerCase() && next.length >= 2) {
      out.push({ at, opener, next, letter: dropcapOpeners[opener], why: 'caps' });
      continue;
    }
    if (words.has(lw)) continue;
    const cands = [...LETTERS].filter((C) => words.has(C.toLowerCase() + lw));
    if (cands.length === 1 && lw.length >= 3) out.push({ at, opener, next, letter: cands[0], why: 'fragment' });
  }
  return out;
}

/** All three classes for one page's stored transcription. */
export function transcriptErrorClasses(ocr) {
  const { det, amb } = findEnglishLongS(ocr);
  return { longs: { det, amb }, dropcap: findLostInitials(ocr), clipped: looksClippedText(ocr) };
}
