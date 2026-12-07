// Rules of the sellable dataset (#7823) that are worth pinning by a test, split out of
// build-sellable-manifest.mjs because that script runs on import.

/**
 * Pipeline holds that are LANE ROUTING, not a finding about the text: a book under one of these is
 * sold (Derek, Decision Deck 2026-11-21, v2#7823: "the first sellable corpus includes routing-held
 * books through a per-reason allow-list (scans-only-publish, paddle-zh OCR-only, gpu-backlog);
 * containment holds stay out").
 *
 * Exact reason strings, never a pattern: a new hold reason is excluded until someone adds it here
 * on purpose. `paddle-zh-6388-excluded` is deliberately absent (those books were taken OUT of the
 * paddle lane, not routed through it), as is every containment or wrong-leaf hold, and the Surya
 * Sanskrit hold (`sanskrit-print-surya-lane`, v3 #95: Derek said no to publishing Surya text).
 * Each book still passes every other book and page rule (contained issue, copyright, Claude
 * output, withheld translations, no text).
 */
export const SELLABLE_HOLD_REASONS = Object.freeze(new Map([
  ['scans-only-publish-7176', 'scans published before text (v2#7176)'],
  ['scans-only-publish-7270', 'scans published before text (v2#7270)'],
  ['paddle-zh-5600-ocr-only', 'Chinese read by PaddleOCR, translation not yet run (v2#5600)'],
  ['paddle-zh-6388-ocr-only', 'Chinese read by PaddleOCR, translation not yet run (v2#6388)'],
  ['gpu-backlog-5660', 'waiting for the GPU queue (v2#5660)'],
]));

/** A page whose OCR Surya wrote. Never sold or published (v3 #95, Derek 2026-11-21: no). */
export const SURYA = /surya/i;
export const isSuryaOcr = (ocr) => !!ocr && (SURYA.test(String(ocr.source ?? '')) || SURYA.test(String(ocr.model ?? '')) || /surya|gpu-print-sa/i.test(String(ocr.pipeline ?? '')));

/**
 * The hold half of the book rule. Returns null when the book is not held or is held for an
 * allow-listed routing reason, else the exclusion key `held:<reason>`.
 */
export function holdExclusion(book) {
  const hold = book?.pipeline_auto?.hold;
  if (!hold) return null;
  const reason = hold.reason || 'unnamed';
  return SELLABLE_HOLD_REASONS.has(reason) ? null : `held:${reason}`;
}
