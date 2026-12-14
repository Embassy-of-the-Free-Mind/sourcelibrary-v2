#!/usr/bin/env node
// PRIOR ART: scripts/enrichment/enrich-from-catalogs.mjs — fills place/printer/year from USTC and BPH (Supabase),
// matched by title and year; it never reads the record of the library we scanned from. scripts/enrichment/
// fetch-bib-records.mjs queries LoC by author for the translation registry. scripts/maintenance/
// correct-imprint-from-titlepage.mjs fixes ONE book from a person's reading of the title page. src/lib/import-utils.ts
// reads a manifest's place at import time only, so every book imported before that (or by another door) has none.
/**
 * Fill place of publication, publisher and year from each book's SOURCE RECORD (#504, tier 1 of #494).
 *
 * WHO IT SERVES: a reader on a book page that shows no place or year, although the library we scanned from states
 * both. MDZ's manifest for Papin 1695 says `Published: Cassellae : Jacob Estienne`, `Date: 1695`.
 *
 * WHAT IT WRITES, only where empty, on live readable books (visible, pages_count > 0, not artwork,
 * translation_state.rung readable|complete), or with --scope=live on every live book (the same filter without
 * the rung; #504 round 2, 2026-12-07):
 *   place_of_publication  when publication_place, place_of_publication, place_published and place are all empty
 *   publisher             when publisher and printer are both empty
 *   year                  when empty
 *   published             when empty or 'Unknown'
 * through setCatalogueFields() (scripts/lib/catalogue-fields.mjs): each field gets field_provenance.<field> =
 * { source: '<provider>-record', url, raw, via, … previous_value } plus a history entry, in the same compare-and-set
 * write. One sweep_log row per book (sweep 'catalogue-records-504', action filled | nothing-to-fill | no-record).
 * Parsing and the fill rules live in scripts/lib/source-record-imprint.mjs (unit-tested on saved records).
 *
 * WHERE THE RECORD COMES FROM:
 *   internet_archive   https://archive.org/metadata/<id> (live; cached on disk under --cache)
 *   mdz, bsb           the manifest copy in `iiif_manifests` when it states an imprint, else the live manifest
 *   e-rara             stored copies only (www.e-rara.ch answers this box 403): the manifest in `iiif_manifests`,
 *                      `catalog_metadata.metadata_pairs`, else `dublin_core.dc_publisher`, which the importer copied
 *                      from the manifest's Impressum ("Basileae : typis Georgii Deckeri, [ca. 1644]")
 *   goettingen         the stored manifest copy, else the live manifest
 *   heidelberg         the stored manifest copy, else the live manifest (`Location` / `Date`; manuscripts and
 *                      charters keep no place: it is where they were written or issued)
 *   vatican            the stored manifest copy, else the live manifest, slowly (digi.vatlib.it trips on bursts);
 *                      manuscripts (MSS_) give a year at most
 * Not swept, and why: harvard (its "Place of Origin" is a MARC country, "Korea (South)" for a 1430 print, and
 * the host 403s), bl / bodleian / manchester / etcsl (manuscripts and tablets: no place of publication), gallica
 * (Date only, host 403s), slub_dresden (the stored URL is an HTML viewer, no manifest), erara (no stored copy: its
 * dublin_core holds only the DOI; host 403s).
 *
 * NO MODEL CALLS. Free hosts, low concurrency, a User-Agent with no personal details, back-off on 429/5xx, and a
 * host that answers 403 twice is skipped for the rest of the run (those books get no sweep_log row, so a later
 * run retries them).
 *
 * Usage (on a box, never through a Vercel route — import-cost-and-egress.md):
 *   node --env-file=.env.production.local scripts/enrichment/fill-imprint-from-source-records.mjs \
 *     --providers=mdz,bsb --limit=200 --out=$JOB_SCRATCH/dry.jsonl            # dry run: reads, writes nothing
 *   … --scope=live                                                              # every live book, not only readable
 *   … --apply                                                                   # live
 *   … --book-id=<id> --apply
 * Books that already have a row for this sweep are skipped (pass --redo to read them again).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns';
import { getScriptClient } from '../lib/mongo.mjs';
import { recordSweepActions } from '../lib/sweep-log.mjs';
import { setCatalogueFields, ProvenanceError } from '../lib/catalogue-fields.mjs';
import { PARSERS, planFill, recordSource, PLACE_FAMILY } from '../lib/source-record-imprint.mjs';

const SCRIPT = 'scripts/enrichment/fill-imprint-from-source-records.mjs';
const SWEEP = 'catalogue-records-504';
const UA = 'SourceLibrary-catalogue-sweep/1.0 (+https://sourcelibrary.org)';

const arg = (n, d = null) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : d;
};
const APPLY = process.argv.includes('--apply');
const REDO = process.argv.includes('--redo');
const PROVIDERS = (arg('providers') ?? 'internet_archive,mdz,bsb,e-rara,goettingen').split(',').map((s) => s.trim()).filter(Boolean);
const LIMIT = arg('limit') ? Number(arg('limit')) : null;
const BOOK_ID = arg('book-id');
const CONCURRENCY = Number(arg('concurrency', '2'));
const SCOPE = arg('scope', 'readable');
if (!['readable', 'live'].includes(SCOPE)) { console.error(`--scope must be readable or live, not '${SCOPE}'`); process.exit(1); }
const CACHE = arg('cache', path.join(process.env.JOB_SCRATCH || process.env.TMPDIR || '/tmp', 'source-record-cache'));
const OUT = arg('out', path.join(process.env.JOB_SCRATCH || process.env.TMPDIR || '/tmp', `${SWEEP}-${APPLY ? 'live' : 'dry'}.jsonl`));
for (const p of PROVIDERS) if (!PARSERS[p]) { console.error(`no parser for provider '${p}' (have: ${Object.keys(PARSERS).join(', ')})`); process.exit(1); }

// This box resolves archive.org to IPv6 first and each request then waits ~2.3 s to fall back (measured 2026-11-18).
dns.setDefaultResultOrder('ipv4first');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const emptyQ = (f) => ({ $or: [{ [f]: { $exists: false } }, { [f]: null }, { [f]: '' }] });

// ── HTTP: polite, cached, per-host 403 breaker ─────────────────────────────────────────────────────────────────

fs.mkdirSync(CACHE, { recursive: true });
const host403 = new Map();
const blockedHosts = new Set();
const lastHit = new Map();
const MIN_GAP_MS = 350; // per host
const HOST_GAP_MS = { 'digi.vatlib.it': 1500 }; // tripped on bursts in the 2026-10-29 rights sweep

class HostBlocked extends Error {}

async function fetchJson(url) {
  const file = path.join(CACHE, crypto.createHash('sha1').update(url).digest('hex') + '.json');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const host = new URL(url).host;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (blockedHosts.has(host)) throw new HostBlocked(host);
    const wait = (lastHit.get(host) ?? 0) + (HOST_GAP_MS[host] ?? MIN_GAP_MS) - Date.now();
    lastHit.set(host, Date.now() + Math.max(0, wait));
    if (wait > 0) await sleep(wait);
    let res;
    try {
      res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(45_000) });
    } catch (e) {
      console.error(`  ${host}: ${e.name === 'TimeoutError' ? 'timeout' : e.message}; retry ${attempt + 1}`);
      await sleep(2000 * 2 ** attempt);
      if (attempt === 4) throw e;
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      const ra = Number(res.headers.get('retry-after'));
      console.error(`  ${host}: HTTP ${res.status}; backing off (retry ${attempt + 1})`);
      await sleep(Number.isFinite(ra) && ra > 0 ? ra * 1000 : 5000 * 2 ** attempt);
      continue;
    }
    if (res.status === 403) {
      const n = (host403.get(host) ?? 0) + 1;
      host403.set(host, n);
      if (n >= 2) { blockedHosts.add(host); console.error(`  host ${host} answered 403 twice: skipping it for this run`); }
      throw new HostBlocked(host);
    }
    if (res.status === 404 || res.status === 410) {
      const body = { __status: res.status };
      fs.writeFileSync(file, JSON.stringify(body));
      return body;
    }
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { throw new Error(`${url}: not JSON (${text.slice(0, 60).replace(/\s+/g, ' ')})`); }
    fs.writeFileSync(file, JSON.stringify(body));
    return body;
  }
  throw new Error(`${url}: gave up after retries`);
}

// ── Record lookup per provider ─────────────────────────────────────────────────────────────────────────────────

function iaIdentifier(book) {
  if (book.ia_identifier) return book.ia_identifier;
  if (book.image_source?.identifier) return book.image_source.identifier;
  const m = String(book.image_source?.source_url ?? '').match(/archive\.org\/details\/([^/?#]+)/);
  return m ? m[1] : null;
}

async function storedManifest(db, book) {
  const url = book.image_source?.iiif_manifest;
  const or = [{ book_id: book.id }];
  if (url) or.push({ manifest_url: url });
  const docs = await db.collection('iiif_manifests')
    .find({ $or: or, raw: { $exists: true, $ne: null } }, { projection: { 'raw.metadata': 1, 'raw.@id': 1, 'raw.id': 1, manifest_url: 1, fetched_at: 1, book_id: 1 } })
    .toArray();
  // Prefer the copy of this book's own manifest URL, then any copy keyed to the book.
  docs.sort((a, b) => (b.manifest_url === url) - (a.manifest_url === url));
  for (const d of docs) {
    let raw = d.raw;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch { continue; } }
    if (Array.isArray(raw?.metadata) && raw.metadata.length) return { manifest: raw, url: d.manifest_url, fetched_at: d.fetched_at ?? null };
  }
  // Last resort: the metadata pairs the importer kept on the book (e-rara has these where iiif_manifests has none).
  let cm = book.catalog_metadata;
  if (typeof cm === 'string') { try { cm = JSON.parse(cm); } catch { cm = null; } }
  if (Array.isArray(cm?.metadata_pairs) && cm.metadata_pairs.length && !cm.metadata_pairs.some((p) => /^en \/ de/.test(String(p.label)))) {
    return { manifest: { metadata: cm.metadata_pairs }, url: cm.manifest_url ?? url, fetched_at: null, via: 'books.catalog_metadata' };
  }
  return null;
}

/** e-rara's importer kept the manifest's Impressum as `dublin_core.dc_publisher`: the last stored copy we have. */
function eraraDublinCore(book) {
  const v = book.dublin_core?.dc_publisher;
  if (typeof v !== 'string' || !v.trim()) return null;
  return { manifest: { metadata: [{ label: 'Impressum', value: v }] }, url: book.dublin_core.dc_source ?? book.image_source?.iiif_manifest ?? null, fetched_at: null, via: 'books.dublin_core' };
}

/** @returns {Promise<{status:'ok'|'no-record'|'skip', parsed?, url?, via?, record_date?, reason?}>} */
async function readRecord(db, book, provider) {
  const parse = PARSERS[provider];
  try {
    if (provider === 'internet_archive') {
      const id = iaIdentifier(book);
      if (!id) return { status: 'no-record', reason: 'no IA identifier on the book' };
      const url = `https://archive.org/metadata/${encodeURIComponent(id)}`;
      const body = await fetchJson(`${url}/metadata`);
      if (body.__status || !body.result || !Object.keys(body.result).length) return { status: 'no-record', url, reason: `IA has no metadata for ${id}` };
      return { status: 'ok', parsed: parse(body), url, via: 'live' };
    }
    const copies = [await storedManifest(db, book), provider === 'e-rara' ? eraraDublinCore(book) : null].filter(Boolean);
    for (const stored of copies) {
      const parsed = parse(stored.manifest);
      if (parsed) return { status: 'ok', parsed, url: stored.url, via: stored.via ?? 'iiif_manifests', record_date: stored.fetched_at };
    }
    if (provider === 'e-rara' && copies.length) return { status: 'no-record', url: copies[0].url, via: copies[0].via ?? 'iiif_manifests', reason: 'stored record states no imprint' };
    if (provider === 'e-rara') return { status: 'no-record', reason: 'no stored copy and www.e-rara.ch refuses this box' };
    const url = book.image_source?.iiif_manifest;
    if (!url) return { status: 'no-record', reason: 'no manifest URL' };
    const body = await fetchJson(url);
    if (body.__status) return { status: 'no-record', url, reason: `manifest HTTP ${body.__status}` };
    const parsed = parse(body);
    return { status: parsed ? 'ok' : 'no-record', parsed, url, via: 'live', reason: parsed ? undefined : 'record states no imprint' };
  } catch (e) {
    if (e instanceof HostBlocked) return { status: 'skip', reason: `host ${e.message} refused (403)` };
    return { status: 'skip', reason: `fetch error: ${e.message}` };
  }
}

// ── Main ───────────────────────────────────────────────────────────────────────────────────────────────────────

const { client, db } = await getScriptClient({ maxPoolSize: 4, noTimeout: true, socketTimeoutMs: 300_000 });
const books = db.collection('books');

const readable = {
  visible: true,
  pages_count: { $gt: 0 },
  content_type: { $ne: 'artwork' },
  ...(SCOPE === 'readable' ? { 'translation_state.rung': { $in: ['readable', 'complete'] } } : {}),
};
const somethingToFill = {
  $or: [
    { $and: PLACE_FAMILY.map(emptyQ) },
    { $and: [emptyQ('publisher'), emptyQ('printer')] },
    emptyQ('year'),
    emptyQ('published'),
    { published: { $regex: /^\s*unknown\s*$/i } },
  ],
};
const query = BOOK_ID
  ? { $or: [{ id: BOOK_ID }, { _id: BOOK_ID }] }
  : { ...readable, ...somethingToFill, 'image_source.provider': { $in: PROVIDERS } };
const projection = {
  id: 1, year: 1, published: 1, publisher: 1, printer: 1, ia_identifier: 1, catalog_metadata: 1, 'book_class.class': 1,
  'dublin_core.dc_publisher': 1, 'dublin_core.dc_source': 1,
  'image_source.provider': 1, 'image_source.iiif_manifest': 1, 'image_source.identifier': 1, 'image_source.source_url': 1,
  ...Object.fromEntries(PLACE_FAMILY.map((f) => [f, 1])),
};
let cohort = await books.find(query, { projection }).sort({ _id: 1 }).toArray();
for (const b of cohort) b.id = b.id ?? String(b._id);

if (!REDO) {
  const done = new Set(await db.collection('sweep_log').distinct('book_id', { sweep: SWEEP }));
  const before = cohort.length;
  cohort = cohort.filter((b) => !done.has(b.id));
  if (before !== cohort.length) console.log(`skipping ${before - cohort.length} book(s) already in sweep_log for ${SWEEP} (--redo to re-read)`);
}
if (LIMIT) cohort = cohort.slice(0, LIMIT);
console.log(`${APPLY ? 'LIVE' : 'DRY RUN'} · scope ${SCOPE} · ${cohort.length} book(s) · providers ${PROVIDERS.join(',')} · concurrency ${CONCURRENCY}`);
console.log(`report → ${OUT}`);

const out = fs.createWriteStream(OUT, { flags: 'w' });
const pendingRows = [];
const tally = {};
const bump = (p, k) => { tally[p] ??= { books: 0, filled: 0, 'nothing-to-fill': 0, 'no-record': 0, skipped: 0, place: 0, publisher: 0, year: 0, published: 0 }; tally[p][k]++; };

async function flushRows(force = false) {
  if (!APPLY || (!force && pendingRows.length < 200)) return;
  const rows = pendingRows.splice(0, pendingRows.length);
  if (rows.length) await recordSweepActions(db, rows);
}

let doneCount = 0;
async function handle(book) {
  const provider = book.image_source?.provider;
  bump(provider, 'books');
  const rec = PARSERS[provider] ? await readRecord(db, book, provider) : { status: 'skip', reason: `no parser for ${provider}` };
  const line = { book_id: book.id, provider, url: rec.url ?? null, via: rec.via ?? null, status: rec.status, reason: rec.reason ?? null };
  if (rec.status === 'skip') {
    bump(provider, 'skipped');
    out.write(JSON.stringify(line) + '\n');
    return;
  }
  let action = rec.status === 'no-record' ? 'no-record' : 'nothing-to-fill';
  let fields = {};
  let skipped = [];
  if (rec.status === 'ok') {
    ({ fields, skipped } = planFill(book, rec.parsed, { provider }));
    if (Object.keys(fields).length) {
      action = 'filled';
      if (APPLY) {
        try {
          await setCatalogueFields(db, book.id, fields, {
            source: recordSource(provider),
            script: SCRIPT,
            url: rec.url,
            via: rec.via,
            ...(rec.record_date ? { record_fetched_at: rec.record_date } : {}),
            raw: rec.parsed.raw,
            issue: 504,
          });
        } catch (e) {
          if (!(e instanceof ProvenanceError)) throw e;
          action = 'nothing-to-fill';
          skipped.push(`write refused: ${e.message}`);
          fields = {};
        }
      }
    }
  }
  bump(provider, action);
  if (fields.place_of_publication) bump(provider, 'place');
  if (fields.publisher) bump(provider, 'publisher');
  if (fields.year != null) bump(provider, 'year');
  if (fields.published) bump(provider, 'published');
  const detail = {
    provider,
    url: rec.url ?? null,
    via: rec.via ?? null,
    fields,
    ...(rec.parsed ? { raw: rec.parsed.raw, notes: rec.parsed.notes } : {}),
    ...(skipped.length ? { skipped } : {}),
    ...(rec.reason ? { reason: rec.reason } : {}),
  };
  pendingRows.push({ sweep: SWEEP, book_id: book.id, action, detail });
  out.write(JSON.stringify({ ...line, action, before: { year: book.year ?? null, published: book.published ?? null, publisher: book.publisher ?? null }, ...detail }) + '\n');
  await flushRows();
  if (++doneCount % 250 === 0) console.log(`  ${doneCount}/${cohort.length} ${JSON.stringify(tally)}`);
}

// IA and the IIIF hosts are different servers: interleave providers so each host sees ~1 request at a time.
let next = 0;
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (next < cohort.length) {
    const book = cohort[next++];
    await handle(book);
  }
}));
await flushRows(true);
out.end();

console.log('\n─── per provider ─────────────────────────────────────────────');
console.table(tally);
if (blockedHosts.size) console.log(`hosts skipped after two 403s: ${[...blockedHosts].join(', ')}`);
if (!APPLY) console.log('DRY RUN: nothing written to books or sweep_log. Re-run with --apply.');
await client.close();
