// PRIOR ART: src/lib/iiif-manifest-metadata.ts — flattenIiifValue / splitImprint for the IIIF import route; it is
// TypeScript (a .mjs sweep cannot import it) and its splitImprint returns no place for a bare `[Antwerpen]` and keeps
// brackets and `s.l.` verbatim, which is right for an importer and wrong for a fill. The flattening below mirrors it.
// scripts/lib/bib-record.mjs parses MARC-XML from LoC for the translation registry, not IIIF or IA records.
// scripts/lib/catalogue-year.mjs (yearFromPublished) is reused for the year.
/**
 * Read place of publication, publisher and date out of the record a source library publishes for the item we
 * scanned (#504, tier 1 of #494). Pure functions, no I/O: the sweep (scripts/enrichment/fill-imprint-from-source-
 * records.mjs) fetches, these parse, and tests/unit/source-record-imprint.test.ts pins each provider on saved records.
 *
 * Providers and the record shapes seen (2026-11-18):
 *   mdz / bsb    IIIF v2 manifest. Current shape: `Published` = "Cassellae : Jacob Estienne", `Date` = "1695".
 *                Older stored copies: `Creation` = "Bulsani : Khuen<br/>1697" (imprint and date in one value).
 *                A bare `Published` ("[Antwerpen]") is a place: RDA 264 $a with no $b.
 *   e-rara       IIIF v2 manifest, `Impressum` = "Tiguri : apud Christoph. Froschouerum, 1578".
 *   goettingen   IIIF v2 manifest, `Ort` / `Verlag` / `Jahr` as separate pairs.
 *   internet_archive  archive.org/metadata/<id>: `publisher` (often "Place : Printer", or a publisher alone) and `date`.
 *
 * WRITE RULES this module encodes (from the #504 brief):
 *   - the place stays as printed ("Cassellae", "Lugduni Batavorum"); nothing is translated here;
 *   - "[s.l.]", "s.n." and the like are statements that the book names none: not a value;
 *   - brackets are dropped. A bracketed gloss after the printed form ("Argentorati [Strassburg]") is the
 *     cataloguer's modern name and goes; a bracket inside a word ("Nur[e]mberga") expands an abbreviation and its
 *     letters stay; a fully bracketed value ("[Rom]") is unwrapped. The raw string is kept in the provenance stamp;
 *   - a value with "?" is a cataloguer's guess, and is not filled (the batched model tier, #498, can weigh it);
 *   - trailing punctuation goes.
 */
import { yearFromPublished } from './catalogue-year.mjs';

// ── IIIF label/value flattening (mirrors src/lib/iiif-manifest-metadata.ts) ──────────────────────────────────────

function isLangTagged(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v) && '@value' in v;
}

/** Strip HTML, keeping `<br>` as a newline: MDZ's older `Creation` value is "imprint<br/>date". */
export function stripHtml(s) {
  return String(s)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/** A IIIF label or value (string, v2 `@value` object or array of them, v3 language map) as plain text. */
export function flattenIiifValue(v) {
  if (typeof v === 'string') return stripHtml(v);
  if (typeof v === 'number') return String(v);
  if (Array.isArray(v)) {
    const tagged = v.filter(isLangTagged);
    if (tagged.length > 0 && tagged.length === v.length) {
      const langs = tagged.map((t) => t['@language']);
      const pick = langs.includes('en') ? 'en' : langs.some((l) => !l || l === 'none') ? undefined : langs[0];
      const chosen = tagged.filter((t) => (pick === undefined ? !t['@language'] || t['@language'] === 'none' : t['@language'] === pick));
      return chosen.map((t) => flattenIiifValue(t['@value'])).filter(Boolean).join(' / ');
    }
    return v.map(flattenIiifValue).filter(Boolean).join(' / ');
  }
  if (isLangTagged(v)) return flattenIiifValue(v['@value']);
  if (v && typeof v === 'object') {
    const en = v.en || v.none || Object.values(v)[0];
    if (Array.isArray(en)) return en.map(flattenIiifValue).filter(Boolean).join(' / ');
    if (typeof en === 'string') return stripHtml(en);
  }
  return '';
}

/** All `metadata` pairs of a manifest, as {label, value} plain text, in document order. */
export function manifestPairs(manifest) {
  const out = [];
  for (const item of Array.isArray(manifest?.metadata) ? manifest.metadata : []) {
    const label = flattenIiifValue(item?.label).trim();
    // A value that is an array of plain strings is several values; keep each.
    const values = Array.isArray(item?.value) && item.value.every((x) => typeof x === 'string')
      ? item.value.map(flattenIiifValue)
      : [flattenIiifValue(item?.value)];
    for (const value of values) if (label && value) out.push({ label, value });
  }
  return out;
}

/** Every value whose label is one of `names` (case-insensitive, exact). */
function valuesFor(pairs, ...names) {
  const want = names.map((n) => n.toLowerCase());
  return pairs.filter((p) => want.includes(p.label.toLowerCase())).map((p) => p.value);
}

// ── Cleaning ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** "the book names none" markers, tested with brackets stripped (same family as src/lib/imprint.ts NO_VALUE_STATED). */
const NO_VALUE = /^(n\.?\s*p\.?|s\.?\s*l\.?|z\.?\s*p\.?|s\.?\s*n\.?|s\.?\s*d\.?|o\.?\s*o\.?|o\.?\s*n\.?|sine\s+loco|sine\s+nomine|zonder\s+plaats|ohne\s+ort|no\s+place|place\s+of\s+(publication|manufacture)\s+not\s+identified|publisher\s+not\s+identified|unknown|not\s+identified|n\/a|(erscheinungsort|verlag|drucker|ort)\s+nicht\s+ermittel\w*|lieu\s+non\s+identifi\w*|[ée]diteur\s+non\s+identifi\w*)(\b|$)/i;

/** Names of scanners and aggregators that IA sometimes files as `publisher`. Never an imprint. */
const NOT_AN_IMPRINT = /digital library|internet archive|archive\.org|hathi ?trust|google|universal library|public\.resource|million books|scanned by|digitized by|digitised by/i;

/**
 * Remove a trailing date clause from a publisher statement: ", 1578", ", MDLX [1560]", ", MIIID [1497] I June]".
 * Only the last comma-clause, and only when it carries a year or a run of roman numerals.
 */
export function stripTrailingDate(s) {
  return s.replace(/,\s*[^,]*(?:\b\d{3,4}\b|\b[MDCLXVI]{4,}\b)[^,]*$/, '').trim();
}

/**
 * Clean one place or publisher value per the write rules above. Returns {value, reason}: value null with a reason
 * when the record states none, hedges, or names a scanner.
 */
export function cleanImprintValue(raw, { role = 'publisher' } = {}) {
  if (raw == null) return { value: null, reason: 'absent' };
  let s = stripHtml(raw).replace(/\s*\n\s*/g, ' ').trim();
  if (!s) return { value: null, reason: 'absent' };
  if (NO_VALUE.test(s.replace(/[[\]"'()]/g, '').trim())) return { value: null, reason: 'stated-absent' };
  if (s.includes('?')) return { value: null, reason: 'conjectural' };
  if (NOT_AN_IMPRINT.test(s)) return { value: null, reason: 'scanner-not-imprint' };
  // MDZ gives alternate forms as "Antverpiae//Antwerpen//": the first is the form as printed.
  if (s.includes('//')) s = s.split('//').map((x) => x.trim()).find(Boolean) ?? '';
  // A bracketed gloss after the printed form goes; an in-word bracket is an expansion and keeps its letters.
  const outside = s.replace(/\[[^\]]*\]/g, '').replace(/[\s.,:;/]+/g, '');
  if (outside) s = s.replace(/\s+\[[^\]]*\]/g, '');
  s = s.replace(/[[\]]/g, '');
  // Drop an embedded "s.l." / "s.n." left beside a real value ("[S.l.] : Smith" is split before it gets here).
  s = s.replace(/^[\s.,:;/]+|[\s.,:;/]+$/g, '').replace(/\s+/g, ' ').trim();
  // "Franckfurt; [Ulm]; Leipzig" → after the gloss goes, no empty or repeated segments ("A; A" is one place).
  if (s.includes(';')) s = [...new Set(s.split(';').map((x) => x.trim()).filter(Boolean))].join('; ');
  if (!s) return { value: null, reason: 'absent' };
  if (NO_VALUE.test(s)) return { value: null, reason: 'stated-absent' };
  if (s.length > 200) return { value: null, reason: 'too-long' };
  // A place with a comma is usually a misfiled name ("[Cruse, Louis] : [Genève]" — e-rara 12028281); leave it.
  if (role === 'place' && s.includes(',')) return { value: null, reason: 'place-has-comma' };
  if (role === 'place') {
    // "London u.a." = London and others: the first place is the place.
    s = s.replace(/\s+(?:u\.\s?a|etc|e\.a|et al)\.?$/i, '').trim();
    // A colophon sentence or "Place Printer und Printer" is not a place (bsb "Impressum ... per Johannem ...",
    // "Venedig Andreas Torresanus und Bartholomaeus de Blavis", IA "La presente carta ... ciudad de Seuilla").
    if (/\b(?:impress\w*|gedruckt|per|apud|typis|excud\w*|fue|vrbe|urbe|in aedibus)\b/i.test(s)
      || s.split(';').some((seg) => seg.trim().split(/\s+/).length > 4)) {
      return { value: null, reason: 'place-not-a-place-name' };
    }
  }
  return { value: s, reason: null };
}

/** The date text as a reader-facing `published` string: unwrapped, no trailing punctuation, or null. */
export function cleanDateText(raw) {
  if (raw == null) return null;
  const s = stripHtml(raw).replace(/\s*\n\s*/g, ' ').replace(/[[\]]/g, '').replace(/^[\s.,:;]+|[\s.,:;]+$/g, '').replace(/\s+/g, ' ').trim();
  return s || null;
}

/**
 * Split "Place : Publisher" (ISBD). With no " : ", the whole statement is a place (`bare: 'place'`, the MDZ and
 * Göttingen convention) or a publisher (`bare: 'publisher'`, the IA convention, where "Oxford University Press"
 * alone is common). "Place : Pub ; Place2 : Pub2" keeps the first pair and says so in `notes`.
 */
export function splitImprintStatement(statement, { bare = 'place' } = {}) {
  const notes = [];
  let s = stripHtml(statement || '').replace(/\s*\n\s*/g, ' ').trim();
  if (!s) return { place: null, publisher: null, notes };
  const i = s.search(/\s:\s|\s:$|^\[?s\.\s*l\.?\]?\s*:/i);
  if (i < 0) {
    return bare === 'place' ? { place: s, publisher: null, notes } : { place: null, publisher: s, notes };
  }
  const colon = s.indexOf(':', i);
  const place = s.slice(0, colon).trim();
  let publisher = s.slice(colon + 1).trim();
  // A second "Place2 : Pub2" after " ; " is a second imprint, not part of the first publisher.
  const second = publisher.search(/\s;\s[^:;]+\s:\s/);
  if (second >= 0) {
    notes.push(`second imprint dropped: ${publisher.slice(second + 3).trim()}`);
    publisher = publisher.slice(0, second).trim();
  }
  return { place, publisher: publisher || null, notes };
}

// ── The result shape ─────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Turn raw place / publisher / date strings into what may be filled.
 * @returns {{place: string|null, publisher: string|null, year: number|null, published: string|null,
 *            raw: {place: string|null, publisher: string|null, date: string|null}, notes: string[]}}
 */
export function finishImprint({ place, publisher, date, notes = [] }) {
  const out = { place: null, publisher: null, year: null, published: null, raw: { place: place ?? null, publisher: publisher ?? null, date: date ?? null }, notes: [...notes] };
  const p = cleanImprintValue(place, { role: 'place' });
  if (p.value) out.place = p.value; else if (place) out.notes.push(`place not used (${p.reason}): ${place}`);
  const pub = cleanImprintValue(publisher ? stripTrailingDate(stripHtml(publisher)) : publisher);
  if (pub.value) out.publisher = pub.value; else if (publisher) out.notes.push(`publisher not used (${pub.reason}): ${publisher}`);
  const dateText = cleanDateText(date);
  if (dateText) {
    // "1519 [i.e. 1619]": the record corrects a misprinted date; the corrected year is the year.
    const ie = dateText.match(/\bi\.\s?e\.?\s*(\d{4})\b/i);
    const y = ie ? Number(ie[1]) : yearFromPublished(dateText);
    const now = new Date().getUTCFullYear();
    if (Number.isInteger(y) && y >= 500 && y <= now) {
      out.year = y;
      // The record's own wording ("ca. 1471/74") when it is short; a colophon sentence is not a date line.
      out.published = dateText.length <= 30 ? dateText : String(y);
    } else if (y != null) out.notes.push(`date not used (year ${y} out of range): ${dateText}`);
    else out.notes.push(`date has no usable year: ${dateText}`);
  }
  return out;
}

/** Keep the first of several values; note the rest (the brief: two `Published` entries → first, note both). */
function firstOf(values, label, notes) {
  const vs = values.filter(Boolean);
  if (vs.length > 1) notes.push(`${vs.length} ${label} entries: ${vs.map((v) => JSON.stringify(v)).join(' | ')}; kept the first`);
  return vs[0] ?? null;
}

// ── Providers ────────────────────────────────────────────────────────────────────────────────────────────────────

/** MDZ / BSB manifest (either label generation). */
export function parseMdzManifest(manifest) {
  const pairs = manifestPairs(manifest);
  const notes = [];
  const manuscript = isMdzManuscript(pairs);
  const withKind = (r) => (r && manuscript ? { ...r, manuscript: true } : r);
  const published = firstOf(valuesFor(pairs, 'Published', 'Erschienen'), 'Published', notes);
  const date = firstOf(valuesFor(pairs, 'Date', 'Zeit'), 'Date', notes);
  if (published || date) {
    const { place, publisher, notes: n } = splitImprintStatement(published, { bare: 'place' });
    return withKind(finishImprint({ place, publisher, date, notes: [...notes, ...n] }));
  }
  // Older generation: `Creation` = "imprint\ndate" (stripHtml turned the <br/> into "\n").
  const creation = firstOf(valuesFor(pairs, 'Creation', 'Entstehung'), 'Creation', notes);
  if (!creation) return null;
  const lines = creation.split('\n').map((l) => l.trim()).filter(Boolean);
  let imprint = null;
  let dateLine = null;
  if (lines.length >= 2) { imprint = lines[0]; dateLine = lines.slice(1).join(' '); }
  else if (/^\[?\s*(ca\.?\s*)?\d{3,4}\b/.test(lines[0] ?? '') && !/\s:\s/.test(lines[0])) dateLine = lines[0];
  else imprint = lines[0] ?? null;
  const { place, publisher, notes: n } = splitImprintStatement(imprint, { bare: 'place' });
  return withKind(finishImprint({ place, publisher, date: dateLine, notes: [...notes, ...n] }));
}

/**
 * MDZ serves its manuscripts with the same labels: `Creation` = "Konstantinopel<br/>1. Drittel 15. Jh." is where a
 * codex was WRITTEN (BSB Cod.graec. 157), not where anything was published. The record says which it is.
 */
export function isMdzManuscript(pairs) {
  return pairs.some((p) => (/^identifier$/i.test(p.label) && /^BSB-Hss\b/.test(p.value))
    || (/^(note|anmerkung)$/i.test(p.label) && /Handschrift/i.test(p.value)));
}

/** e-rara manifest: `Impressum` = "Place : Printer, date". */
export function parseEraraManifest(manifest) {
  const pairs = manifestPairs(manifest);
  const notes = [];
  const impressum = firstOf(valuesFor(pairs, 'Impressum', 'Imprint', 'Published'), 'Impressum', notes);
  if (!impressum) return null;
  const { place, publisher, notes: n } = splitImprintStatement(impressum, { bare: 'place' });
  // The date is the tail of the statement after the last comma (", MDLX [1560]", ", 1578").
  const tail = (publisher ?? place ?? '').match(/,\s*([^,]*(?:\d{3,4}|[MDCLXVI]{4,})[^,]*)$/);
  const date = tail ? tail[1] : null;
  const placeOnly = publisher == null && place ? stripTrailingDate(place) : place;
  return finishImprint({ place: placeOnly, publisher, date, notes: [...notes, ...n] });
}

/** Göttingen (GDZ) manifest: separate `Ort` / `Verlag` / `Jahr`. */
export function parseGoettingenManifest(manifest) {
  const pairs = manifestPairs(manifest);
  const notes = [];
  const place = firstOf(valuesFor(pairs, 'Ort', 'Place'), 'Ort', notes);
  const publisher = firstOf(valuesFor(pairs, 'Verlag', 'Publisher', 'Drucker'), 'Verlag', notes);
  const date = firstOf(valuesFor(pairs, 'Jahr', 'Year', 'Date'), 'Jahr', notes);
  if (!place && !publisher && !date) return null;
  return finishImprint({ place, publisher, date, notes });
}

/** archive.org/metadata/<id> — accepts the whole response or its `metadata` / `result` object. */
export function parseIaMetadata(record) {
  const md = record?.metadata ?? record?.result ?? record;
  if (!md || typeof md !== 'object') return null;
  const notes = [];
  const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);
  const publisherStmt = firstOf(list(md.publisher), 'publisher', notes);
  const date = firstOf(list(md.date).length ? list(md.date) : list(md.year), 'date', notes);
  if (!publisherStmt && !date) return null;
  const { place, publisher, notes: n } = splitImprintStatement(publisherStmt, { bare: 'publisher' });
  // A "Place, Publisher, 1890" statement with no colon stays a publisher: commas are ambiguous ("Smith, Elder").
  return finishImprint({ place, publisher, date, notes: [...notes, ...n] });
}

export const PARSERS = Object.freeze({
  mdz: parseMdzManifest,
  bsb: parseMdzManifest,
  'e-rara': parseEraraManifest,
  goettingen: parseGoettingenManifest,
  internet_archive: parseIaMetadata,
});

/** `field_provenance.<field>.source` for a provider: '<provider>-record' (the #504 brief). */
export function recordSource(provider) {
  return `${String(provider).replace(/_/g, '-')}-record`;
}

// ── What to fill ─────────────────────────────────────────────────────────────────────────────────────────────────

export const PLACE_FAMILY = Object.freeze(['publication_place', 'place_of_publication', 'place_published', 'place']);
const empty = (v) => v == null || (typeof v === 'string' && v.trim() === '');

/**
 * Decide the fields to write on one book from one parsed record. Fill ONLY where empty:
 *   place_of_publication  when the whole place family is empty (src/lib/imprint.ts reads all four);
 *   publisher             when both `publisher` and `printer` are empty;
 *   year                  when empty;
 *   published             when empty or 'Unknown'.
 * Edition guard: when the book already has a year and the record's year differs by more than 2, the record may
 * describe another printing (IA holds many reprints), so nothing is filled. IA must also STATE a year when the book
 * has one: an undated IA record cannot show it is the same edition.
 *
 * @returns {{fields: object, skipped: string[]}}
 */
export function planFill(book, parsed, { provider } = {}) {
  const skipped = [];
  const fields = {};
  if (!parsed) return { fields, skipped: ['no imprint in record'] };
  // A manuscript's place is where it was written; the place field reads "Place Published" to a reader.
  const manuscript = parsed.manuscript === true || book.book_class?.class === 'handwritten';
  if (manuscript && (parsed.place || parsed.publisher)) {
    skipped.push('manuscript: place of origin is not a place of publication');
    parsed = { ...parsed, place: null, publisher: null };
  }
  const ownYear = Number.isInteger(book.year) ? book.year : (typeof book.year === 'string' && /^\d{3,4}$/.test(book.year.trim()) ? Number(book.year) : null);
  // No `year` but a dated `published` ("1747") still says which edition this is.
  const publishedYear = ownYear == null && typeof book.published === 'string' ? yearFromPublished(book.published) : null;
  const bookYear = ownYear ?? (Number.isInteger(publishedYear) ? publishedYear : null);
  // A range that names the book's year ("1764-1781" for a 1781 book) is the same edition, not another one.
  const rangeNamesBookYear = bookYear != null && new RegExp(`\\b${bookYear}\\b`).test(String(parsed.raw?.date ?? ''));
  if (bookYear != null && parsed.year != null && Math.abs(bookYear - parsed.year) > 2 && !rangeNamesBookYear) {
    return { fields, skipped: [`edition guard: book year ${bookYear}, record year ${parsed.year}`] };
  }
  if (provider === 'internet_archive' && bookYear != null && parsed.year == null && (parsed.place || parsed.publisher)) {
    return { fields, skipped: [`edition guard: book year ${bookYear}, IA record states no year`] };
  }
  if (parsed.place) {
    if (PLACE_FAMILY.every((f) => empty(book[f]))) fields.place_of_publication = parsed.place;
    else skipped.push('place already present');
  }
  if (parsed.publisher) {
    if (empty(book.publisher) && empty(book.printer)) fields.publisher = parsed.publisher;
    else skipped.push('publisher already present');
  }
  if (parsed.year != null) {
    if (empty(book.year)) fields.year = parsed.year;
    if (empty(book.published) || /^\s*unknown\s*$/i.test(book.published)) fields.published = parsed.published ?? String(parsed.year);
  }
  return { fields, skipped };
}
