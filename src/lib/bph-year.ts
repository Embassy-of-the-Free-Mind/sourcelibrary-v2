/**
 * BPH year of publication: two columns, one meaning.
 *
 * `year_raw` is the date as the cataloguer wrote it, carried over from Memorix
 * ("jaar van uitgave"): `1578`, `[1737]`, `[ca. 1670]`, `1903-1912`, `n.d.`.
 * About 2,900 records hold something a number cannot say. Brackets are
 * bibliographic notation: the date is supplied by the cataloguer, not printed
 * in the book.
 *
 * `year` is an integer derived from it, for sorting and the year-range filter.
 *
 * Client-safe (no server imports): the edit form, the entry page and the
 * catalogue list all use it.
 */

/** The integer year a cataloguer's date sorts and filters by: its first four-digit number. */
export function yearFromRaw(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  const m = String(raw).match(/\d{4}/);
  return m ? parseInt(m[0], 10) : null;
}

/** The year to show a reader: the cataloguer's wording when there is one, else the number. */
export function displayYear(work: { year?: number | null; year_raw?: string | null }): string | null {
  const raw = typeof work.year_raw === 'string' ? work.year_raw.trim() : '';
  if (raw) return raw;
  return work.year !== null && work.year !== undefined ? String(work.year) : null;
}

type Change = { from: unknown; to: unknown; source?: string; evidence?: string };

/**
 * Keep the two columns in step when one of them is edited.
 *
 * - `year_raw` edited alone: `year` follows it (null for "n.d.").
 * - `year` edited alone (scripts, older clients): `year_raw` becomes that number,
 *   so the page does not go on showing the old wording.
 *
 * Returns a new map; the derived change is recorded like any other field, so
 * the revision history shows both.
 */
export function withDerivedYear(changes: Record<string, Change>): Record<string, Change> {
  const hasRaw = 'year_raw' in changes;
  const hasYear = 'year' in changes;
  if (hasRaw && !hasYear) {
    const raw = changes.year_raw.to;
    const text = typeof raw === 'string' ? raw.trim() : raw;
    return {
      ...changes,
      year_raw: { ...changes.year_raw, to: text === '' ? null : text },
      year: { from: null, to: yearFromRaw(text), source: 'derived from year_raw' },
    };
  }
  if (hasYear && !hasRaw) {
    const y = changes.year.to;
    return {
      ...changes,
      year_raw: { from: null, to: y === null || y === undefined || y === '' ? null : String(y), source: 'derived from year' },
    };
  }
  return changes;
}
