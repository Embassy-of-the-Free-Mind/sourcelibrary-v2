/**
 * Identity key and URL slug for a USTC printer heading (#1870).
 *
 * PRIOR ART: scripts/lib/author-name-key.mjs — canonicalKey() folds Latin case
 * endings and name order so variant author strings cluster; for printers that
 * would merge exactly what must stay apart ("(I)"/"(II)", heirs, firms), so the
 * key here is the heading itself. Its authorSlug() is the slug shape reused
 * below, plus letters NFD cannot decompose.
 */

/** The identity key: the USTC form itself, whitespace- and NFC-normalised. */
export function printerKey(raw) {
  return String(raw).normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** authorSlug()'s shape, plus the letters NFD cannot decompose: without these
 *  "Weißenhorn" slugs to "wei-enhorn". */
const FOLD = { ß: 'ss', æ: 'ae', Æ: 'ae', œ: 'oe', Œ: 'oe', ø: 'o', Ø: 'o', ł: 'l', Ł: 'l', đ: 'd', Đ: 'd', þ: 'th', ı: 'i' };
export function printerSlug(name) {
  return String(name)
    .replace(/[ßæÆœŒøØłŁđĐþı]/g, ch => FOLD[ch])
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-');
}
