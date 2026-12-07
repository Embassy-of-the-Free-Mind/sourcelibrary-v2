/**
 * PRIOR ART: scripts/lib/acquire-book.mjs insertBookIfNew() — the dedupe-gated insert for TEXTS; it knows nothing
 * of a provider record or of stamps. scripts/lib/catalogue-fields.mjs catalogueStampsForInsert() stamps catalogue
 * fields at birth for books; it reads no stored record and has no artwork rules. This is the artwork twin.
 *
 * artwork-import — how an artwork importer creates a row in the artwork lane (#1362):
 *
 *   const birth = await artworkBirth({ provider: 'met', identifier: '459052', record: { json: obj },
 *                                      fetched_by: SCRIPT, fields: { id, slug, title, …, resource_type } });
 *   const doc = makeBookDoc(birth.doc);            // throws for an artwork without record + stamps
 *   await insertArtwork(db, doc, birth.sourceDoc);  // stores the record, inserts the book, links the two
 *
 * Stage A: the provider record is stored verbatim in `artwork_source_records` (fetched here when the importer does
 * not pass it). Stage B: title, author, date, holder and accession number are taken from that record by the
 * versioned rules in artwork-derive.mjs, each with a `field_provenance` stamp naming the source field. Where the
 * record states nothing for a field the importer's own value is kept, stamped `method: 'importer-fallback'` with no
 * source field, so the stamp never claims a source it did not read.
 *
 * No categories are derived (Derek's rule, #1353/#1358): an importer's `categories` are dropped here.
 */
import { makeSourceRecord, saveSourceRecord, fetchCommonsRecords, fetchMuseumRecord } from './artwork-source-record.mjs';
import { deriveArtwork, RULE_VERSION } from './artwork-derive.mjs';
import { provenanceUpdate } from './field-provenance.mjs';
import { catalogueStampsForInsert, CATALOGUE_FIELDS } from './catalogue-fields.mjs';

/** Derived field -> book path + stamp name (same table as scripts/maintenance/artwork-derive.mjs). */
const TARGETS = {
  title: { path: 'title', stamp: 'title' },
  author: { path: 'author', stamp: 'author' },
  published: { path: 'published', stamp: 'published' },
  holder: { path: 'image_source.contributing_library', stamp: 'contributing_library' },
  accession_number: { path: 'accession_number', stamp: 'accession_number' },
};

export class ArtworkSourceError extends Error {}

/** Fetch one provider record the way the backfill does. */
export async function fetchArtworkSource(provider, identifier, ctx = {}) {
  if (provider === 'commons') {
    const m = await fetchCommonsRecords([identifier]);
    return m.get(identifier) || { status: 'error', error: 'no result' };
  }
  return fetchMuseumRecord(provider, identifier, ctx);
}

const getPath = (o, p) => p.split('.').reduce((x, k) => (x == null ? x : x[k]), o);
function setPath(o, p, v) {
  const ks = p.split('.');
  let x = o;
  for (const k of ks.slice(0, -1)) x = x[k] = x[k] && typeof x[k] === 'object' ? { ...x[k] } : {};
  x[ks.at(-1)] = v;
}

/**
 * Build the book fields and the source record for a new artwork.
 * @param {{ provider: string, identifier: string, record?: object, api_url?: string, fetched_by: string,
 *           fields: object, ctx?: object }} input  `record` = the provider response already in hand (museum
 *           importers pass `{ json: obj }`); omitted, it is fetched.
 * @returns {Promise<{ doc: object, sourceDoc: object, derived: object }>}
 */
export async function artworkBirth({ provider, identifier, record = null, api_url = null, fetched_by, fields, ctx = {} }) {
  if (!provider || identifier == null || identifier === '') throw new ArtworkSourceError('artworkBirth: provider and identifier are required');
  let rec = record;
  let url = api_url;
  if (!rec) {
    const got = await fetchArtworkSource(provider, String(identifier), ctx);
    if (got.status !== 'ok') throw new ArtworkSourceError(`artworkBirth: no source record for ${provider}:${identifier} (${got.status}: ${got.error})`);
    rec = got.record;
    url = got.api_url;
  }
  const sourceDoc = makeSourceRecord({ provider, identifier: String(identifier), record: rec, api_url: url, fetched_by });
  const derived = deriveArtwork(sourceDoc);
  const f = derived.fields;
  if (f.holder) {
    sourceDoc.holder = {
      institution: f.holder.value, institution_from: f.holder.from,
      accession_number: f.accession_number?.value ?? null, accession_from: f.accession_number?.from ?? null,
      rule_version: RULE_VERSION,
    };
  }

  const doc = { ...fields };
  delete doc.categories;
  doc.source_ids = { ...(fields.source_ids || {}), [provider]: String(identifier) };
  const fp = { ...(fields.field_provenance || {}) };
  const fph = { ...(fields.field_provenance_history || {}) };
  const base = { source: provider, record_id: sourceDoc._id, record_url: sourceDoc.record_url, rule_version: RULE_VERSION, script: fetched_by };
  // Title, author and date are stamped through the catalogue gate's insert helper (catalogueStampsForInsert, #8024);
  // holder and accession number, which the gate does not cover, through provenanceUpdate. Same stamp either way.
  const stamp = (name, value, extra) => {
    let entry;
    if (CATALOGUE_FIELDS.includes(name)) entry = catalogueStampsForInsert({ [name]: value }, { ...base, ...extra }).field_provenance[name];
    else entry = provenanceUpdate(name, { ...base, ...extra, previous_value: null }).$set[`field_provenance.${name}`];
    fp[name] = entry;
    fph[name] = [...(fph[name] || []), entry];
  };
  for (const [field, t] of Object.entries(TARGETS)) {
    const d = f[field];
    if (d) {
      setPath(doc, t.path, d.value);
      stamp(t.stamp, d.value, { method: 'artwork-derive', source_field: d.from });
      if (field === 'published' && d.year != null) {
        doc.year = d.year; // imprint-write-ok: an insert doc, stamped on the next line through catalogueStampsForInsert
        stamp('year', d.year, { method: 'artwork-derive', source_field: d.from });
      }
      if (field === 'title' && fields.display_title != null && fields.display_title === fields.title) {
        doc.display_title = d.value; // imprint-write-ok: an insert doc, stamped on the next line through catalogueStampsForInsert
        stamp('display_title', d.value, { method: 'artwork-derive', source_field: d.from });
      }
    } else {
      const cur = getPath(doc, t.path);
      if (cur != null && cur !== '') stamp(t.stamp, cur, { method: 'importer-fallback', source_field: null });
    }
  }
  doc.field_provenance = fp;
  doc.field_provenance_history = fph;
  return { doc, sourceDoc, derived };
}

/**
 * Store the record, insert the book, link the two. The record goes first so a book never exists without one; a
 * failed insert leaves an unlinked record, which the next run of the importer or the backfill links.
 */
export async function insertArtwork(db, doc, sourceDoc) {
  if (!sourceDoc || doc?.source_ids?.[sourceDoc.provider] !== sourceDoc.identifier) {
    throw new ArtworkSourceError('insertArtwork: the book row must carry source_ids.<provider> of its source record');
  }
  await saveSourceRecord(db, sourceDoc);
  const res = await db.collection('books').insertOne(doc);
  await saveSourceRecord(db, sourceDoc, { bookId: doc.id || String(doc._id ?? res.insertedId) });
  return res;
}
