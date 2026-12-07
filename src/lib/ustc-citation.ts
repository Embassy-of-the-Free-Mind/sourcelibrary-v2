/**
 * Which USTC number may a reader-facing surface print for a book? (#1685)
 *
 * PRIOR ART: src/lib/edition-key.ts `ustcEditionLink()` — it DERIVES the scope
 * from the match record and is what writes `edition_external_ids`; it imports
 * `dedup` (and through it `mongodb` types), so client components cannot import
 * it, and it answers "what scope would we assign", not "what has been assigned".
 * This helper reads the stored, assigned scope only.
 *
 * The rule: print `ustc_id` only when `edition_external_ids.ustc_scope` is
 * `'edition'` AND `edition_external_ids.ustc` is that same number. Otherwise
 * print nothing: not in the citation formats, the bibliographic panel, the OAI
 * record, the IIIF manifest or the JSON-LD.
 *
 * Why not show the others, or show them as a work-level reference: a seeded,
 * stratified draw of 60 visible books with a stored number, judged blind by
 * Opus against the catalogue record and our title page (2026-12-03), found,
 * weighted to the 3,949 such books: same edition 65% (95% CI 50–73%), same work
 * in another printing 17% (10–30%), a different work 18% (10–30%). Labelling the
 * number "work" would still send about one reader in five to a different text;
 * a citation without a USTC number is incomplete, one with a wrong number is
 * wrong. The id stays on the record (`books.ustc_id`) as provenance and a
 * re-check target; admin and editing surfaces keep reading it directly.
 *
 * The equality check matters: `ustc_id` is editable (PATCH /api/books/[id],
 * BookEditModal) and `edition_external_ids` is written by a separate sweep, so a
 * hand-changed number must not inherit the old number's verification.
 */

export interface UstcCitationInput {
  ustc_id?: string | number | null;
  edition_external_ids?: {
    ustc?: string | number | null;
    ustc_scope?: string | null;
  } | null;
}

/** The USTC number a reader may be shown for this book, or null. */
export function citableUstcId(book: UstcCitationInput | null | undefined): string | null {
  if (!book) return null;
  const raw = book.ustc_id;
  if (raw == null) return null;
  const id = String(raw).trim();
  if (!/^\d+$/.test(id)) return null;
  const ext = book.edition_external_ids;
  if (!ext || ext.ustc_scope !== 'edition') return null;
  if (ext.ustc == null || String(ext.ustc).trim() !== id) return null;
  return id;
}

/** The USTC edition URL for a citable number, or null. */
export function citableUstcUrl(book: UstcCitationInput | null | undefined): string | null {
  const id = citableUstcId(book);
  return id ? `https://www.ustc.ac.uk/editions/${id}` : null;
}

/**
 * Mongo projection fragment for routes that build a citation from a projected
 * book: add it next to `ustc_id: 1`.
 */
export const USTC_CITATION_PROJECTION = {
  'edition_external_ids.ustc': 1,
  'edition_external_ids.ustc_scope': 1,
} as const;
