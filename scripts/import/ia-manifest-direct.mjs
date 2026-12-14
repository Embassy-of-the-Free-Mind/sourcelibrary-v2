#!/usr/bin/env node
/**
 * PRIOR ART: scripts/import/syriac-canon-direct.mjs — this is that script made reusable. It hard-codes
 * its manifest path and ALWAYS holds each book off the pipeline (a Syriac-OCR decision), so it cannot
 * import an English shelf that should go straight to the OCR lane. Same IA metadata → makeBookDoc →
 * insertBookIfNew → pages shape, unchanged. scripts/import/ia-bundle-import.mjs is the bundled-item
 * pattern (one IA item holding many books) — not this shape. src/app/api/import/ia/route.ts is the
 * one-book UI route; a shelf never goes through a Vercel function (invariants/import-cost-and-egress.md).
 *
 * ia-manifest-direct — import a curated list of Internet Archive items straight into Mongo.
 *
 * Manifest JSON (see scripts/import/manifests/*.json):
 *   { "campaign": "<acquisition_campaign tag>", "collections": ["slug", ...],
 *     "BOOKS": [ { "id": "<ia identifier>", "title", "author", "year", "lang", "languages"?, "note"? } ] }
 * `lang` is the EDITION language (invariants/language-fields.md); `languages` lists the substantial
 * languages of a facing-text edition. text_role is deliberately NOT set — classify-text-role owns it.
 *
 * Lands HIDDEN (visible:false, hidden:true); Phase 0 auto-enrols the book on the OCR lane on its next
 * tick unless --hold <reason> is given, which parks it via scripts/lib/pipeline-hold.mjs IN THE INSERT DOCUMENT
 * (the wave-import.mjs holdAtInsert shape), so the book never exists unheld — not even between the insert
 * and a follow-up update (#8049: the dial was $5 that day, and a paid lane could enrol an unheld book) (release with
 * `hold-pipeline-books.mjs --release-held --reason <reason> --to queued --apply` — --to queued is
 * REQUIRED for books that never had a status, or OCR is skipped). Making a book public is a QA step.
 *
 *   set -a; source .env.production.local; set +a
 *   node scripts/import/ia-manifest-direct.mjs --manifest scripts/import/manifests/<x>.json --dry-run
 *   node scripts/import/ia-manifest-direct.mjs --manifest <x>.json --commit [--limit N] [--only <ia-id>] [--hold <reason>]
 *     --hold needs --release-when issue:<N> | decision:<words> | test:<check> | date:YYYY-MM-DD (#7860)
 *     [--out <results.jsonl>] [--concurrency N] [--hold-release "<the release sentence>"]
 *
 * Optional manifest keys (#8053): `issue` (number, stamped on the hold), `hold_release` (the hold's release sentence),
 * `work_id_source` (default for BOOKS[].work_id), `sweep` (kebab-case: a sweep_log row is written BEFORE each insert,
 * lesson "a sweep logs before it writes"). Per book: `work_id` (e.g. kr:KR2a0001, set at insert) and `work_id_source`.
 * IA pacing: two consecutive 429/503 answers back the run off (1, 2, 4 … 16 min, then exit 75 so the caller resumes
 * from the manifest); every volume ends in the results file as imported, already-held, gate-declined or a failure reason.
 * Per-book manifest keys beyond the required ones: `allow_duplicate: "<why>"` passes the acquisition gate's
 * explicit opt-out (a same-edition copy imported because ours is incomplete; the gate still writes its
 * `dedup_skips` row with allowed_duplicate: true), `processing_priority` (number) and `collections` (array,
 * added to the manifest-level list).
 */
import { MongoClient, ObjectId } from 'mongodb';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { makeBookDoc, makePageDoc } from '../lib/book-docs.mjs';
import { insertBookIfNew } from '../lib/acquire-book.mjs';
import { holdBook, makeHoldMarker, parseReleaseWhen, HOLD_STATUS, HOLD_EVENT } from '../lib/pipeline-hold.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';

const COMMIT = process.argv.includes('--commit');
const argAfter = (flag) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : null; };
const LIMIT = argAfter('--limit') ? +argAfter('--limit') : Infinity;
const ONLY = argAfter('--only');
const HOLD_REASON = argAfter('--hold');
const MANIFEST = argAfter('--manifest');
if (!MANIFEST) { console.error('Required: --manifest <path to manifest json>'); process.exit(1); }
const HERE = path.dirname(fileURLToPath(import.meta.url));
const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'));
const { BOOKS } = manifest;
const IMPORTER = manifest.campaign || path.basename(MANIFEST, '.json');
const COLLECTIONS = Array.isArray(manifest.collections) ? manifest.collections : [];
if (!Array.isArray(BOOKS) || !BOOKS.length) { console.error('Manifest needs a non-empty BOOKS[]'); process.exit(1); }
const OUT = argAfter('--out') || path.join(HERE, '..', '..', 'scratchpad', 'acq', `${IMPORTER}-results.jsonl`);
const CONCURRENCY = Math.max(1, Math.min(4, +(argAfter('--concurrency') || 1)));
const SWEEP = manifest.sweep || null;
if (SWEEP && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(SWEEP)) { console.error(`manifest.sweep must be kebab-case: ${SWEEP}`); process.exit(1); }
const HOLD = HOLD_REASON ? {
  reason: HOLD_REASON,
  release: manifest.hold_release || argAfter('--hold-release') || `Held at import by ia-manifest-direct.mjs (--hold ${HOLD_REASON}); release with --to queued so OCR runs from scratch.`,
  ...(manifest.issue ? { issue: Number(manifest.issue) } : {}),
  release_when: parseReleaseWhen(argAfter('--release-when')),
  source: IMPORTER,
} : null;
// An issue-kind release condition is also the hold's issue (the /admin held list and hold-release-check group by it).
if (HOLD?.release_when?.kind === 'issue') HOLD.issue = Number(HOLD.release_when.ref) || null;
// Refuse before the first insert: a hold that throws after insertBookIfNew leaves the book imported and unheld (#7860).
if (HOLD) { try { makeHoldMarker(HOLD); } catch (e) { console.error(`${e.message}\n  pass --release-when issue:<N> | decision:<words> | test:<check> | date:YYYY-MM-DD`); process.exit(2); } }
const UA = 'SourceLibrary acquisition (+https://sourcelibrary.org)';
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Two-failures rule for IA: two 429/503 in a row → back off (shared across workers), doubling to 16 min; past that, exit 75.
let throttled = 0, backoffMin = 1, pausedUntil = 0;
async function iaFetch(url, ms) {
  for (;;) {
    if (Date.now() < pausedUntil) { await sleep(pausedUntil - Date.now()); continue; }
    const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(ms) });
    if (r.status !== 429 && r.status !== 503) { throttled = 0; return r; }
    if (++throttled < 2) { await sleep(15000); continue; }
    if (backoffMin > 16) { console.error(`IA throttling persists (${r.status}); exiting 75 — re-run to resume from the manifest`); process.exit(75); }
    console.log(`BACKOFF ${r.status} from IA — pausing ${backoffMin} min`);
    pausedUntil = Date.now() + backoffMin * 60000; backoffMin *= 2; throttled = 0;
  }
}

const slugify = (t, m = 70) => t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').substring(0, m).replace(/-$/, '');
const uniqueSlug = async (db, base) => { let s = base || 'book', i = 2;
  while (await db.collection('books').findOne({ slug: s }, { projection: { _id: 1 } })) s = `${base}-${i++}`; return s; };

// IIIF manifest first: it is the leaf set the page URLs below address, and scandata-excluded
// leaves are skipped by IIIF (memory: IA leaf offset is always 0 — count the manifest, not imagecount).
async function pageCountFor(ia, metadata) {
  try {
    // 90 s, not 30: a cold IIIF manifest for a 200-leaf item regularly takes longer than 30 s to
    // build on archive.org's side, and the abort surfaced as `FAIL … operation was aborted due to
    // timeout` — indistinguishable from a dead item. Six of seven such failures across the
    // 2026-09-22 shelf imports (#4966) imported fine on a plain retry once the manifest was warm.
    const r = await iaFetch(`https://iiif.archive.org/iiif/${ia}/manifest.json`, 90000);
    if (r.ok) { const m = await r.json();
      if (Array.isArray(m.items)) return { n: m.items.length, src: 'iiif_v3' };
      if (m.sequences?.[0]?.canvases) return { n: m.sequences[0].canvases.length, src: 'iiif_v2' }; }
  } catch {}
  const meta = metadata.metadata || {};
  if (meta.imagecount) return { n: parseInt(meta.imagecount, 10), src: 'imagecount' };
  return { n: 0, src: 'none' };
}

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const rec = o => { fs.appendFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), ...o }) + '\n'); };

async function main() {
  if (!process.env.MONGODB_URI) { console.error('MONGODB_URI missing — source .env.production.local'); process.exit(1); }
  const client = new MongoClient(process.env.MONGODB_URI, { maxPoolSize: 3 });
  await client.connect();
  const db = client.db('bookstore');

  const ias = BOOKS.map(b => b.id);
  const held = new Set();
  for (const d of await db.collection('books').find(
    { $or: [{ ia_identifier: { $in: ias } }, { source_fingerprint: { $in: ias.map(i => `ia:${i}`) } }] },
    { projection: { ia_identifier: 1, source_fingerprint: 1, id: 1 } }).toArray()) {
    if (d.ia_identifier) held.add(d.ia_identifier);
    if (d.source_fingerprint) held.add(d.source_fingerprint);
  }
  console.log(`${IMPORTER}: ${BOOKS.length} books · already held by ia id: ${held.size} · hold: ${HOLD_REASON || 'none'} · mode ${COMMIT ? 'COMMIT' : 'DRY-RUN'}\n`);

  let imported = 0, declined = 0, skipped = 0, failed = 0, pagesTotal = 0, heldOk = 0;
  const queue = BOOKS.filter(b => !ONLY || b.id === ONLY).slice(0, LIMIT);
  const one = async (b) => {
    if (held.has(b.id) || held.has(`ia:${b.id}`)) { console.log(`SKIP  ${b.id} — already held`); skipped++; rec({ id: b.id, outcome: 'already-held' }); return; }
    let metadata;
    try {
      const mr = await iaFetch(`https://archive.org/metadata/${b.id}`, 30000);
      if (!mr.ok) { console.log(`FAIL  ${b.id} — metadata ${mr.status}`); failed++; rec({ id: b.id, outcome: 'metadata-http', status: mr.status }); if (mr.status === 403) await sleep(30000); return; }
      metadata = await mr.json();
    } catch (e) { console.log(`FAIL  ${b.id} — ${e.message}`); failed++; rec({ id: b.id, outcome: 'metadata-error', reason: e.message }); return; }
    await sleep(500);
    const meta = metadata.metadata || {};
    if (meta.mediatype !== 'texts') { console.log(`FAIL  ${b.id} — mediatype ${meta.mediatype}`); failed++; rec({ id: b.id, outcome: 'not-text' }); return; }
    if (meta['access-restricted-item'] === 'true' || meta['access-restricted-item'] === true) { console.log(`FAIL  ${b.id} — access-restricted`); failed++; rec({ id: b.id, outcome: 'access-restricted' }); return; }
    const { n: pageCount, src: pageCountSource } = await pageCountFor(b.id, metadata);
    if (!pageCount) { console.log(`FAIL  ${b.id} — no page count`); failed++; rec({ id: b.id, outcome: 'no-page-count' }); return; }
    await sleep(500);

    const stripText = s => String(s).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    const firstOf = v => { const raw = Array.isArray(v) ? (typeof v[0] === 'string' ? v[0] : null) : (typeof v === 'string' ? v : null); return raw ? stripText(raw) || null : null; };
    const arrOf = v => { const raw = Array.isArray(v) ? v.filter(x => typeof x === 'string') : (typeof v === 'string' ? [v] : []); return raw.map(stripText).filter(Boolean); };
    const iaCatalog = { source: 'internet_archive', identifier: b.id, ark: meta['identifier-ark'] || null,
      mediatype: meta.mediatype || null, collections: arrOf(meta.collection),
      access_restricted: false,
      publisher: firstOf(meta.publisher), place: firstOf(meta.publishplace) || firstOf(meta.place),
      creator: firstOf(meta.creator), description: firstOf(meta.description), subjects: arrOf(meta.subject),
      oclc_id: firstOf(meta['oclc-id']), lccn: firstOf(meta.lccn), date_iso: firstOf(meta.date),
      scan_date: firstOf(meta.scandate), scraped_at: new Date().toISOString() };
    for (const k of Object.keys(iaCatalog)) { const v = iaCatalog[k];
      if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) delete iaCatalog[k]; }

    const licenseUrl = meta.licenseurl || meta.license || null;
    // IA spells the key with hyphens (`possible-copyright-status: NOT_IN_COPYRIGHT`); the underscore
    // form never matched, so a 1929–30 imprint with no licenseurl was refused despite the statement.
    const rights = meta.rights || meta['possible-copyright-status'] || meta.possible_copyright_status || null;
    // contributing_library is a NAME (memory: credit-holding-institutions). IA's `contributor` is
    // the holding library for library scans; a bare "Internet Archive" or an e-mail is a scanner or
    // an uploader, not a holder, and is left unset rather than credited wrongly.
    const contributorRaw = typeof meta.contributor === 'string' ? stripText(meta.contributor) : null;
    const contributor = contributorRaw && !/@|^internet archive$|^unknown library$/i.test(contributorRaw) ? contributorRaw : null;
    const sponsor = typeof meta.sponsor === 'string' ? stripText(meta.sponsor) : null;
    // rights: the manifest year is the imprint read from the scan; the IA date is the uploader's claim.
    const imprintYear = b.year;
    const iaYear = parseInt(String(meta.date || meta.year || '').match(/\d{4}/)?.[0] || '0', 10);
    const pd = /publicdomain|public domain|cc0|creativecommons|not_in_copyright/i.test(String(licenseUrl || rights || ''));
    // US public-domain line: everything published before 1931 is PD as of 2026-01-01 (the line
    // advances one year every January — bump this constant then). Later imprints need a stated licence.
    const PD_LINE = 1931;
    if ((imprintYear >= PD_LINE || iaYear >= PD_LINE) && !pd) { console.log(`FAIL  ${b.id} — rights: imprint ${imprintYear}, IA date ${iaYear}`); failed++; rec({ id: b.id, outcome: 'rights-refused', imprintYear, iaYear }); return; }

    // A multi-volume item names its volume in IA's `volume`, not in its title. Without it every volume carries
    // the set's one title, keys to one edition_key, and the gate refuses volumes 2..n as duplicates of volume 1
    // (#8049: Siete Partidas, Münster's Cosmographie, 18 volumes refused). extractVolume() reads "(vol. N)".
    // A library's copy note is not a volume: Wellcome scans carry `volume: "Copy 1"`, which made a one-volume book
    // "Lives of the Necromancers (vol. Copy 1)" (#2359). A value that opens with a copy word is not appended.
    const iaVolumeRaw = firstOf(meta.volume);
    const iaVolume = iaVolumeRaw && !/^\s*(cop(y|ies)|another copy|ex(emplar)?\.?)\b/i.test(iaVolumeRaw) ? iaVolumeRaw : null;
    if (iaVolume && !/\b(vol(ume)?|tom(us|o|e)?|band|teil|deel|pt|part|liber)\b\.?\s*\(?\s*[\divxlcdm]/i.test(b.title)) b.title = `${b.title} (vol. ${iaVolume})`; // imprint-write-ok: the manifest input row before insert, not a books write
    const bookId = new ObjectId(), bookIdStr = bookId.toHexString();
    const slug = await uniqueSlug(db, slugify(`${b.title} ${b.author}`));
    const now = new Date();
    const photo = i => `https://archive.org/download/${b.id}/page/n${i}/full/full/0/default.jpg`;
    const thumb = i => `https://archive.org/download/${b.id}/page/n${i}/full/pct:15/0/default.jpg`;
    const multi = Array.isArray(b.languages) && b.languages.length > 1;

    const fields = { _id: bookId, id: bookIdStr, slug, title: b.title, author: b.author,
      language: b.lang,
      languages: multi ? b.languages : [b.lang],
      ...(multi ? { language_multi: true } : {}),
      field_provenance: { language: 'caller', languages: 'caller' },
      // An undated manuscript has `year: null` in its manifest row: write no year rather than a placeholder
      // that would read as an imprint (#95, eGangotri). The rights check above treats it as pre-PD-line.
      ...(b.year != null ? { published: String(b.year), year: b.year } : {}),
      ia_identifier: b.id, thumbnail: thumb(0),
      pages_count: pageCount, pages_ocr: 0, pages_translated: 0, content_type: 'book',
      ...(b.work_id ? { work_id: b.work_id, work_id_source: b.work_id_source || manifest.work_id_source || IMPORTER } : {}),
      ...(b.note ? { curator_notes: b.note } : {}),
      acquisition_campaign: IMPORTER,
      ...(typeof b.processing_priority === 'number' ? { processing_priority: b.processing_priority } : {}),
      ...((COLLECTIONS.length || b.collections?.length) ? { collections: [...new Set([...COLLECTIONS, ...(b.collections || [])])] } : {}),
      dublin_core: { dc_identifier: [`IA:${b.id}`, ...(iaCatalog.ark ? [String(iaCatalog.ark)] : []),
        ...(iaCatalog.oclc_id ? [`OCLC:${iaCatalog.oclc_id}`] : []), ...(iaCatalog.lccn ? [`LCCN:${iaCatalog.lccn}`] : [])],
        dc_source: `https://archive.org/details/${b.id}`,
        ...(iaCatalog.publisher ? { dc_publisher: iaCatalog.publisher } : {}),
        ...(iaCatalog.description ? { dc_description: iaCatalog.description } : {}),
        ...(iaCatalog.subjects?.length ? { dc_subject: iaCatalog.subjects } : {}) },
      catalog_metadata: iaCatalog,
      ...(iaCatalog.place ? { place_published: String(iaCatalog.place) } : {}),
      ...(iaCatalog.publisher ? { publisher: String(iaCatalog.publisher) } : {}),
      ...(contributor ? { contributing_library: contributor } : {}),
      image_source: { provider: 'internet_archive', provider_name: 'Internet Archive',
        source_url: `https://archive.org/details/${b.id}`, identifier: b.id,
        license: licenseUrl || 'publicdomain', license_url: licenseUrl, rights,
        ...(contributor ? { contributing_library: contributor } : {}), ...(sponsor ? { sponsor } : {}),
        access_date: now },
      page_count_source: pageCountSource,
      status: 'draft', hidden: true, visible: false, created_at: now, updated_at: now };

    if (!COMMIT) {
      makeBookDoc(fields);   // validate the shape without writing
      console.log(`DRY   ${b.id.padEnd(64)} ${String(pageCount).padStart(4)}pp  ${b.lang.padEnd(8)} ${(contributor || '-').slice(0, 34).padEnd(34)} "${b.title.slice(0, 48)}"`);
      imported++; pagesTotal += pageCount; return;
    }

    if (SWEEP) await recordSweepAction(db, { sweep: SWEEP, book_id: bookIdStr, action: 'import-hidden-held',
      detail: { ia: b.id, pages: pageCount, work_id: b.work_id || null, hold: HOLD_REASON || null, campaign: IMPORTER } });
    if (HOLD) fields.pipeline_auto = { status: HOLD_STATUS, hold: makeHoldMarker({ ...HOLD, detail: null }, { from: null, now }), last_updated: now };
    let res;
    try { res = await insertBookIfNew(db, fields, { importer: IMPORTER, sourceIdentifier: b.id, sourceUrl: `https://archive.org/details/${b.id}` },
      b.allow_duplicate ? { allowDuplicate: true } : {}); }
    catch (e) { console.log(`FAIL  ${b.id} — insert ${e.message}`); failed++; rec({ id: b.id, outcome: 'insert-error', reason: e.message }); return; }
    if (!res.inserted) {
      console.log(`GATE  ${b.id} — ${res.reason}: ${(res.message || '').slice(0, 90)}`);
      declined++; rec({ id: b.id, outcome: 'gate-declined', reason: res.reason, message: res.message, matches: res.matches?.slice(0, 3) }); return;
    }
    const realId = res.bookId;
    // The hold went in with the insert; record it the way holdBook() does, and confirm it is there.
    let h = { outcome: 'not-held' };
    if (HOLD) {
      await db.collection('book_events').insertOne({ book_id: realId, type: HOLD_EVENT, at: now, source: IMPORTER,
        details: { reason: HOLD.reason, issue: HOLD.issue ?? null, from_status: null, release: HOLD.release, release_when: fields.pipeline_auto.hold.release_when, at_insert: true } });
      const back = await db.collection('books').findOne({ id: realId }, { projection: { 'pipeline_auto.hold.reason': 1 } });
      h = { outcome: back?.pipeline_auto?.hold?.reason === HOLD.reason ? 'held' : 'MISSING' };
      // Not there (the gate built its own document): hold it now, before any page exists, as the importer did before.
      if (h.outcome !== 'held') { h = await holdBook(db, realId, HOLD); console.log(`WARN  ${b.id} — hold not found after insert; holdBook: ${h.outcome}`); }
      if (h.outcome === 'held') heldOk++;
    }
    const CHUNK = 500;
    for (let s = 0; s < pageCount; s += CHUNK) {
      const docs = [];
      for (let k = 0; k < CHUNK && s + k < pageCount; k++) {
        const i = s + k, pid = new ObjectId();
        docs.push(makePageDoc({ _id: pid, id: pid.toHexString(), book_id: realId, page_number: i + 1,
          photo: photo(i), thumbnail: thumb(i), photo_original: photo(i), created_at: now, updated_at: now }));
      }
      await db.collection('pages').insertMany(docs, { ordered: false });
    }
    const written = await db.collection('pages').countDocuments({ book_id: realId });
    console.log(`OK    ${b.id.padEnd(64)} ${String(pageCount).padStart(4)}pp (${written} written)  hold=${h.outcome}  → ${realId}`);
    imported++; pagesTotal += pageCount;
    rec({ id: b.id, outcome: 'imported', book_id: realId, pages: pageCount, pages_written: written, hold: h.outcome, language: b.lang, contributing_library: contributor, work_id: b.work_id || null });
  };
  let next = 0;
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < queue.length) { const b = queue[next++]; try { await one(b); } catch (e) { console.log(`FAIL  ${b.id} — ${e.message}`); failed++; rec({ id: b.id, outcome: 'error', reason: e.message }); } }
  }));
  await client.close();
  console.log(`\n=== ${COMMIT ? 'COMMITTED' : 'DRY-RUN'} — imported:${imported} held:${heldOk} gate-declined:${declined} already-held:${skipped} failed:${failed} · ${pagesTotal.toLocaleString()} pages ===`);
}
main().catch(e => { console.error(e); process.exit(1); });
