/**
 * PRIOR ART: scripts/lib/catalogue-year.mjs (yearFromPublished — reused here for the year of a clean date string;
 * it does not know Commons' camera timestamps or Wikidata QS strings). scripts/lib/date-works.mjs dates WORKS
 * from book OCR with a model; artworks have no pages, so it does not fit.
 *
 * artwork-date — what an artwork's `published` / `year` should be, given the date text a source gave us (#1344).
 *
 * Wikimedia Commons hands back two kinds of "date" that are not the date of the work:
 *   1. a CAMERA date: `DateTime` is the file's upload/modification time, and for a photograph of a statue or a
 *      fresco `DateTimeOriginal` is the EXIF moment the shutter fired ("2006-01-30 13:17:58", "Taken on …").
 *      Both importers fell back to `DateTime`, so ~5,000 artworks by Raphael, Blake and Klinger were dated to the
 *      2000s and showed as 20th/21st-century works.
 *   2. a Wikidata QS STRING: the Artwork template renders "16th centurydate QS:P571,+1550-00-00T00:00:00Z/7",
 *      human text glued to a machine statement. The human half is the date; the machine half has the year.
 *
 * A camera date is never the date of a historical work, so it becomes NO date: an empty year is better than a wrong
 * one, and the sweep then asks Wikidata for the work's inception (P571).
 */
import { yearFromPublished } from './catalogue-year.mjs';

/** "2006-01-30 13:17:58", "2007:10:26 18:46", "2018-06-30T13:10:22" — a clock time means a camera or a server. */
const TIMESTAMP = /^\s*\d{4}[-:]\d{2}[-:]\d{2}[ T]\d{2}:\d{2}/;
/** Commons' own wording for an EXIF date. */
const TAKEN = /^\s*taken (on|in)\b/i;
/** The machine half of an Artwork-template date. */
const QS = /date\s*QS:P\d*,\s*([+-]\d{1,5})-\d{2}-\d{2}T[^\s]*/i;
/** The machine half of an era statement (P2348), which carries no date of its own. */
const ERA_QS = /era\s*QS:P2348,Q\d+/g;
/** Digital photography: a Commons date this late on a historical artwork is the photo, not the work. */
export const CAMERA_ERA_FROM = 1990;

/**
 * Classify a date string as the source gave it.
 * @returns {{ kind: 'camera'|'qs'|'ok'|'empty', published: string|null, year: number|null }}
 *   `published` / `year` are what to store (null = store nothing).
 */
export function cleanArtworkDate(text, { fromCommons = false } = {}) {
  const s = typeof text === 'string' ? text.trim() : text == null ? '' : String(text);
  if (!s) return { kind: 'empty', published: null, year: null };

  if (TIMESTAMP.test(s) || TAKEN.test(s)) return { kind: 'camera', published: null, year: null };

  // "1717 AD (1121 AH) (Ottoman Empireera QS:P2348,Q12560)": an era statement glued on; the year is already in the text.
  if (ERA_QS.test(s)) {
    const published = s.replace(ERA_QS, '').trim();
    return { kind: 'qs', published, year: yearFromPublished(published) ?? null };
  }

  const qs = s.match(QS);
  if (qs) {
    const human = s.slice(0, qs.index).trim();
    const year = Number(qs[1]);
    // "date QS:P,+1932…" with nothing before it: show the year itself.
    return { kind: 'qs', published: human || String(year), year };
  }

  const year = yearFromPublished(s);
  // A bare year or ISO date from Commons in the digital-camera era is the photograph's date.
  if (fromCommons && year != null && year >= CAMERA_ERA_FROM && /^\s*\d{4}(-\d{2}(-\d{2})?)?\s*$/.test(s)) {
    return { kind: 'camera', published: null, year: null };
  }
  return { kind: 'ok', published: s, year: year ?? null };
}

/**
 * The creation date to take from a Commons `extmetadata` block at import time. `DateTime` is the file's own
 * timestamp and is never used; `DateTimeOriginal` is kept only when it is not a camera date.
 */
export function commonsCreationDate(ext, stripHtml = (x) => x) {
  const raw = stripHtml(ext?.DateTimeOriginal?.value || '');
  return cleanArtworkDate(raw, { fromCommons: true });
}

/** A Wikidata time value + precision as display text and year: 9 = year, 8 = decade, 7 = century. */
export function wikidataTimeToDate(time, precision) {
  const m = String(time || '').match(/^([+-]?)(\d{1,5})-/);
  if (!m) return null;
  const year = Number(m[2]) * (m[1] === '-' ? -1 : 1);
  const era = year < 0 ? ' BCE' : '';
  const abs = Math.abs(year);
  if (precision >= 9) return { published: `${abs}${era}`, year };
  if (precision === 8) return { published: `${abs - (abs % 10)}s${era}`, year };
  if (precision === 7) {
    const c = Math.ceil(abs / 100);
    const suffix = c % 100 >= 11 && c % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' })[c % 10] || 'th';
    return { published: `${c}${suffix} century${era}`, year };
  }
  return null; // millennium or coarser: not a date a reader can use
}
