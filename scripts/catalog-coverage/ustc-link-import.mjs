#!/usr/bin/env node
/**
 * Import the open scans USTC links to, as hidden catalogue-only books that carry
 * the USTC number of the record the link came from (#1779).
 *
 * PRIOR ART: scripts/iiif-discovery/import-wave.mjs + lib/wave-import.mjs — the
 * canonical bulk path for manifest-only books (import-workflow.md "Bulk waves").
 * Its importCandidate() needs an import_candidates row and marks it imported; this
 * pilot may not write to import_candidates, and most USTC links have no row there.
 * So this script reuses that module's pieces unchanged (buildWaveBook, holdAtInsert,
 * candidateKey, the same hold, manifest-only state and archive block) and the same
 * gate (insertBookIfNew), and differs only in where the record comes from: the USTC
 * edition record (`ustc_holdings`), stamped as such.
 *
 * What a book gets:
 *   - hidden + visible:false, pages_state manifest_only, NO page docs, NO images copied
 *     (archive_metadata.blocked), pipeline hold `manifest-only-lazy-pages` written in the insert;
 *   - title, author, published (USTC imprint), year, place_published, publisher (USTC printer),
 *     each stamped `source_catalogue` / method `ustc_edition_record` / record_url the USTC edition;
 *   - straight after the insert, by dotted path: ustc_id and edition_external_ids.{ustc, ustc_scope,
 *     ustc_reason} (makeBookDoc does not take them at insert), scope always `unverified`. Edition scope needs an
 *     imprint check quoted from our page text (#1796, edition-identity.md), and these books have none
 *     yet; promotion belongs to ustc-edition-link.mjs once they do;
 *   - one sweep_log row (sweep = --sweep) naming the USTC number, the link and the work.
 *
 * Steps:
 *   sample   (#1868) turn what the standing harvest found into works: every `ustc_holdings` row with
 *            status `links` whose number is in --work-map (ustc-link-pilot-sample.mjs --work-map), grouped
 *            by work, editions earliest first; writes DIR/sns.txt (the input of ustc-link-sort.mjs) and
 *            DIR/sample.jsonl (the --sample of select). A work the graph says we hold is left out.
 *   select   pick at most one link per work (the best open scan), write DIR/import-plan.jsonl
 *   select   drops a whole work when ANY link of ANY of its editions points at something we hold
 *            (a held sibling scan means we hold the edition, or the work), and holds back a work whose
 *            importable link only near-matches a title of ours (related_title; --include-related to take them)
 *   import   fetch each planned manifest (1 request/s per host), gate, insert; DIR/import.jsonl
 *            (--dry-run: fetch and count canvases, no gate, no write). A gate decline ends the work:
 *            the gate found the object or edition held, so no other edition of it is tried.
 *   reconcile  books of the campaign vs sweep_log rows vs import.jsonl; a book a dead run left half
 *            done (an `inserting` intent line, no `imported` line) gets its USTC number and sweep row
 *            from the intent line; prints the three counts
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-link-import.mjs sample --out=DIR --work-map=work-map.jsonl
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-link-import.mjs select --out=DIR --sample=sample.jsonl --max=400 [--exclude=held-by-eye.tsv]
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-link-import.mjs import --out=DIR --sweep=ustc-scan-links-1779 [--dry-run] [--limit=N]
 *   node --env-file=.env.production.local scripts/catalog-coverage/ustc-link-import.mjs reconcile --out=DIR --sweep=ustc-scan-links-1779
 *
 * Undo: every inserted book is listed in DIR/import.jsonl and in sweep_log (sweep, action
 * imported-catalogue-only). Removal is a person's call, through deleteBookArchived().
 */
import fs from 'node:fs';
import path from 'node:path';
import { ObjectId } from 'mongodb';
import { getScriptClient } from '../lib/mongo.mjs';
import { rateLimitedFetch, capDomainLimit } from '../lib/iiif-utils.mjs';
import { insertBookIfNew } from '../lib/acquire-book.mjs';
import { catalogueStampsForInsert } from '../lib/catalogue-fields.mjs';
import { recordSweepAction } from '../lib/sweep-log.mjs';
import { HOLD_EVENT, HOLD_STATUS, parseReleaseWhen, makeHoldMarker } from '../lib/pipeline-hold.mjs';
import { buildWaveBook, hostOf } from '../iiif-discovery/lib/wave-import.mjs';
import { getCanvases } from '../iiif-discovery/lib/manifest-store.mjs';
import { parseManifestBody } from '../lib/derived-manifest.mjs';

const argVal = (name) => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const STEP = process.argv[2];
const OUT = argVal('out');
const DRY = process.argv.includes('--dry-run');
const SWEEP = argVal('sweep') || 'ustc-scan-links-1779';
const IMPORTER = 'script:catalog-coverage/ustc-link-import';
const SCRIPT = 'scripts/catalog-coverage/ustc-link-import.mjs';
const UA = 'SourceLibrary/1.0 (https://sourcelibrary.org; derek@sourcelibrary.org) ustc-link-import';   // #7771
const CAMPAIGN = 'ustc-scan-links-1779';
const HOLD = {
  reason: 'manifest-only-lazy-pages', issue: 1779,
  // Same reason as the wave imports, so hold-release-check counts these as not-acquired catalogue
  // records; a release of that class releases these too: find them by acquisition_campaign.
  release: 'Derek or the #6553 planner releases them for OCR (with them the books of acquisition_campaign ustc-scan-links-1779: the 2026-12-04 pilot is about 56 books, about 14,300 pages)',
  release_when: parseReleaseWhen('decision:release manifest-only-lazy-pages'),
};
const MIN_CANVASES = 5;

// The earliest edition with a good link first (#1868); among its links the best open scan, then the
// link's order on the record. (The pilot ranked the library first; Derek's brief for the backlog asks
// for the earliest edition.)
const PROVIDER_RANK = ['bsb', 'e-rara', 'sbb', 'goettingen', 'heidelberg', 'onb', 'vatican', 'internet-archive', 'hab', 'duesseldorf', 'wlb-stuttgart', 'slub'];
const PROVIDER_NAME = {
  bsb: 'Bayerische Staatsbibliothek', 'e-rara': 'e-rara.ch', sbb: 'Staatsbibliothek zu Berlin',
  goettingen: 'SUB Göttingen', heidelberg: 'Universitätsbibliothek Heidelberg', onb: 'Österreichische Nationalbibliothek',
  vatican: 'Biblioteca Apostolica Vaticana', 'internet-archive': 'Internet Archive', hab: 'Herzog August Bibliothek Wolfenbüttel',
  duesseldorf: 'Universitäts- und Landesbibliothek Düsseldorf', 'wlb-stuttgart': 'Württembergische Landesbibliothek Stuttgart',
  slub: 'Sächsische Landesbibliothek – Staats- und Universitätsbibliothek Dresden',
};
// Holdings verdicts that mean we may already hold the object or the edition: not imported.
const HELD = new Set(['same_object', 'same_edition', 'possible_same_edition', 'other_edition']);

const readJsonl = f => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const yearOf = v => { const m = /\d{4}/.exec(String(v ?? '')); return m ? parseInt(m[0], 10) : null; };
const blankPrinter = p => !p || /^s\.\s?n\.?$/i.test(p.trim()) || /^\[?s\.n\.\]?$/i.test(p.trim());
const blankPlace = p => !p || /^s\.\s?l\.?/i.test(p.trim());

// USTC labels some Hebrew incunabula `language_1: Latin` (Soncino and Naples presses: Torah, Ikkarim,
// Mishnayot; #1868 found 8 in the first backlog). The importer stamps Latin, so they are left out.
const HEBREW_IMPRINT = /Soncino|Gunzenhauser|\bben\s+[A-Z]|\bibn\s+[A-Z]/;
export const hebrewImprint = e => !!e && HEBREW_IMPRINT.test(`${e.printer || ''} ${e.imprint || ''} ${e.title || ''}`);

/** Why a link is or is not importable today; null = eligible. Pure. */
export function ineligible(l, edition = null) {
  if (hebrewImprint(edition)) return 'not Latin: a Hebrew imprint USTC lists as Latin';
  if (l.class !== 'importable') return `class ${l.class}`;
  if (l.link_status === undefined) return 'link not checked';
  if (!l.link_ok) return 'link does not answer';
  if (!l.manifest_url) return 'no manifest derived';
  if (!l.holdings) return 'holdings not checked';
  if (l.holdings.verdict === 'error') return 'holdings check failed';
  if (HELD.has(l.holdings.verdict)) return `held: ${l.holdings.verdict}`;
  if (l.candidate?.status === 'imported') return 'import_candidates says imported';
  return null;
}

// ── sample ──────────────────────────────────────────────────────────────────
async function sample() {
  const mapFile = argVal('work-map');
  if (!mapFile) throw new Error('--work-map is required');
  const workOf = new Map(), works = new Map();
  for (const l of fs.readFileSync(mapFile, 'utf8').split('\n')) {
    if (!l) continue;
    const w = JSON.parse(l);
    works.set(w.work, w);
    for (const sn of w.sns) workOf.set(String(sn), w.work);
  }
  const { client, db } = await getScriptClient({ noTimeout: true });
  const rows = await db.collection('ustc_holdings').find({ status: 'links' }, { projection: { ustc_sn: 1 } }).toArray();
  await client.close();
  const found = new Map(), why = {};
  for (const r of rows) {
    const work = workOf.get(String(r.ustc_sn));
    const k = work == null ? 'number not in the work map' : works.get(work).held ? 'work held (graph)' : works.get(work).newspaper ? 'newspaper' : null;
    if (k) { why[k] = (why[k] || 0) + 1; continue; }
    if (!found.has(work)) found.set(work, new Set());
    found.get(work).add(String(r.ustc_sn));
  }
  const out = [];
  for (const [work, sns] of [...found].sort((a, b) => a[0] - b[0])) {
    out.push({ work, sns: works.get(work).sns.map(String).filter(sn => sns.has(sn)) });
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, 'sample.jsonl'), out.map(o => JSON.stringify(o)).join('\n') + (out.length ? '\n' : ''));
  fs.writeFileSync(path.join(OUT, 'sns.txt'), out.flatMap(o => o.sns).join('\n') + '\n');
  console.log(JSON.stringify({ rows_with_links: rows.length, works: out.length, numbers: out.reduce((n, o) => n + o.sns.length, 0), left_out: why }, null, 1));
}

// ── select ──────────────────────────────────────────────────────────────────
function select() {
  const links = readJsonl(path.join(OUT, 'links.jsonl'));
  const eds = new Map(readJsonl(path.join(OUT, 'editions.jsonl')).map(e => [String(e.sn), e]));
  const sample = readJsonl(argVal('sample'));
  const max = parseInt(argVal('max') || '400', 10);
  // --exclude=<file>: "<ustc number>\t<reason>" lines a person wrote after reading the plan by eye
  // (a near-title match the holdings check called related_title that is in fact the work we hold).
  const excludeWork = new Map();
  const excludeSn = new Map((argVal('exclude') ? fs.readFileSync(argVal('exclude'), 'utf8').split('\n') : [])
    .filter(l => l.trim() && !l.startsWith('#')).map(l => { const [sn, ...r] = l.split('\t'); return [sn.trim(), r.join(' ').trim()]; }));
  const workOf = new Map(), edRank = new Map();
  for (const w of sample) w.sns.forEach((sn, i) => { workOf.set(String(sn), w.work); edRank.set(String(sn), i); });

  for (const [sn, r] of excludeSn) if (workOf.has(sn)) excludeWork.set(workOf.get(sn), r);
  const heldWorks = new Set();
  for (const l of links) if (HELD.has(l.holdings?.verdict) && workOf.has(String(l.sn))) heldWorks.add(workOf.get(String(l.sn)));
  // A near-title match (`related_title`: title alone, no author or edition agreement) is held back, the
  // whole work, unless --include-related (#1868). Read side by side, 4-6 of 30 such matches were a work
  // we hold (Lombard's Sentences, Jerome's Epistolae, missals and breviaries), and a stricter title/author
  // rule still let 6 of 25 through, so this needs a work-level check, not a rule. Listed in
  // DIR/held-back-related.jsonl for one.
  const relatedWorks = new Map();
  if (!process.argv.includes('--include-related')) {
    for (const l of links) {
      if (l.holdings?.verdict !== 'related_title' || l.class !== 'importable' || !workOf.has(String(l.sn))) continue;
      const w = workOf.get(String(l.sn));
      if (!heldWorks.has(w) && !relatedWorks.has(w)) relatedWorks.set(w, { work: w, sn: l.sn, url: l.url, edition: eds.get(String(l.sn)) || null, ours: l.holdings });
    }
  }
  const byWork = new Map();
  const why = {};
  links.forEach((l, i) => {
    const r = ineligible(l, eds.get(String(l.sn)));
    if (r) { why[r] = (why[r] || 0) + 1; return; }
    const work = workOf.get(String(l.sn));
    if (work == null) { why['not in sample'] = (why['not in sample'] || 0) + 1; return; }
    if (excludeWork.has(work)) { why['excluded by eye (--exclude)'] = (why['excluded by eye (--exclude)'] || 0) + 1; return; }
    if (heldWorks.has(work)) { why['another link of the work is held'] = (why['another link of the work is held'] || 0) + 1; return; }
    if (relatedWorks.has(work)) { why['held back: a near-title match of the work (related_title)'] = (why['held back: a near-title match of the work (related_title)'] || 0) + 1; return; }
    if (!byWork.has(work)) byWork.set(work, []);
    byWork.get(work).push({ ...l, work, order: i });
  });
  const plan = [];
  for (const [work, ls] of [...byWork].sort((a, b) => a[0] - b[0])) {
    ls.sort((a, b) => (edRank.get(String(a.sn)) - edRank.get(String(b.sn)))
      || (PROVIDER_RANK.indexOf(a.provider) - PROVIDER_RANK.indexOf(b.provider)) || (a.order - b.order));
    // Every eligible link of the work, best first: the importer falls back to the next one
    // when a manifest fails or is too short. One book per work at most.
    plan.push({ work, options: ls.map(l => ({ sn: l.sn, provider: l.provider, url: l.url, final_url: l.final_url || null,
      manifest_url: l.manifest_url, source: l.candidate?.source || l.source, source_id: l.candidate?.source_id ?? l.source_id ?? null,
      candidate_id: l.candidate?.id ?? null, holdings: l.holdings.verdict, edition: eds.get(String(l.sn)) })) });
  }
  plan.splice(max);
  fs.writeFileSync(path.join(OUT, 'import-plan.jsonl'), plan.map(p => JSON.stringify(p)).join('\n') + (plan.length ? '\n' : ''));
  fs.writeFileSync(path.join(OUT, 'held-back-related.jsonl'), [...relatedWorks.values()].map(r => JSON.stringify(r)).join('\n') + (relatedWorks.size ? '\n' : ''));
  console.log(JSON.stringify({ works_with_an_eligible_link: byWork.size, planned: plan.length, works_with_a_held_link: heldWorks.size, works_held_back_related_title: relatedWorks.size, works_excluded_by_eye: excludeWork.size, not_eligible: why }, null, 1));
}

// ── import ──────────────────────────────────────────────────────────────────
const capped = new Set();
async function fetchManifest(url) {
  const host = hostOf(url);
  if (!capped.has(host)) { capDomainLimit(host, 1); capped.add(host); }
  const buf = await rateLimitedFetch(url, { timeout: 60_000, maxMs: 180_000, retries: 2, userAgent: UA });
  return parseManifestBody(url, buf.toString('utf8'));   // HAB prints: facsimile.xml → manifest (#1873)
}

/** The book fields for one planned option. Pure apart from `now`/ids passed in. */
export function buildUstcBook(o, manifest, { slug, now, bookId }) {
  const e = o.edition;
  const printer = blankPrinter(e.printer) ? null : e.printer;
  const place = blankPlace(e.place) ? null : e.place;
  const c = {
    source: o.source, source_id: o.source_id || undefined, manifest_url: o.manifest_url,
    source_url: o.url, provider_name: PROVIDER_NAME[o.provider] || o.provider,
    title: e.title, author: e.author, date_text: e.imprint || String(e.year || ''),
  };
  const fields = buildWaveBook(c, manifest, { language: 'Latin', campaign: CAMPAIGN, hold: HOLD, slug, now, bookId });
  // The record is USTC's edition record, not an import_candidates row: replace the wave stamps.
  const year = yearOf(e.year);
  const values = {
    title: fields.title, ...(e.author ? { author: fields.author } : {}),
    ...(e.imprint ? { published: fields.published } : {}), ...(year ? { year } : {}),
    ...(place ? { place_published: place } : {}), ...(printer ? { publisher: printer } : {}),
  };
  const stamp = {
    source: 'source_catalogue', script: SCRIPT, importer: IMPORTER, method: 'ustc_edition_record',
    provider: 'ustc', record_kind: 'ustc_edition', record_id: String(o.sn),
    record_url: `https://www.ustc.ac.uk/editions/${o.sn}`, date: now,
  };
  const prov = catalogueStampsForInsert(values, stamp, now);
  const copy = catalogueStampsForInsert({ display_title: fields.title }, { ...stamp, note: "the record's title, copied as the display title at import" }, now);
  Object.assign(prov.field_provenance, copy.field_provenance);
  Object.assign(prov.field_provenance_history, copy.field_provenance_history);
  return {
    ...fields, ...prov,
    ...(year ? { year } : {}),
    ...(place ? { place_published: place } : {}), ...(printer ? { publisher: printer } : {}),
  };
}

// By dotted path, never the whole object (vd16/vd17/vd18 live there too); Mongo refuses a dotted
// $set under a null parent, so a missing or null object becomes {} first (#1796).
export function ustcIdUpdate(sn, scope, reason) {
  return [
    { $set: { edition_external_ids: { $cond: [{ $eq: [{ $type: '$edition_external_ids' }, 'object'] }, '$edition_external_ids', {}] } } },
    { $set: { ustc_id: String(sn), 'edition_external_ids.ustc': String(sn), 'edition_external_ids.ustc_scope': scope, 'edition_external_ids.ustc_reason': reason } },
  ];
}
const UNVERIFIED_REASON = 'ustc_digitisation_link (#1779): imported from the scan link on this USTC edition record; no page text yet, so no imprint check (#1796)';

const slugify = (t, max = 70) => (t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, max).replace(/-$/, '');
async function uniqueSlug(db, base) {
  let slug = base || 'item', i = 2;
  while (await db.collection('books').findOne({ slug }, { projection: { _id: 1 } })) slug = `${base}-${i++}`;
  return slug;
}

async function importStep() {
  makeHoldMarker(HOLD);
  const plan = readJsonl(path.join(OUT, 'import-plan.jsonl'));
  const ckFile = path.join(OUT, DRY ? 'import-dry.jsonl' : 'import.jsonl');
  const doneWorks = new Set(readJsonl(ckFile).filter(r => ['imported', 'dry_run', 'all_options_failed', 'gate_declined', 'gate_declined_all'].includes(r.outcome)).map(r => r.work));
  const limit = parseInt(argVal('limit') || '0', 10) || Infinity;
  const { client, db } = await getScriptClient({ noTimeout: true });
  const tally = {};
  let n = 0;
  // A host that refuses twice (403/429, or e-rara's latched stop) is skipped for the rest of the run
  // (#1868 fallback rule). A work whose only options are on such a host is not marked done: the
  // next pass tries it again.
  const refusals = new Map();
  const refusedHost = h => (refusals.get(h) || 0) >= 2;
  for (const p of plan) {
    if (doneWorks.has(p.work)) continue;
    if (n++ >= limit) break;
    let final = null;
    const tried = [];
    for (const o of p.options) {
      const host = hostOf(o.manifest_url);
      if (refusedHost(host)) { tried.push({ sn: o.sn, provider: o.provider, outcome: 'host_skipped', host }); continue; }
      let manifest;
      try { manifest = await fetchManifest(o.manifest_url); } catch (e) {
        const msg = String(e?.message || e);
        if (/HTTP (403|429)\b/.test(msg) || e?.name === 'EraraStoppedError') {
          refusals.set(host, (refusals.get(host) || 0) + 1);
          if (refusedHost(host)) console.log(`${new Date().toISOString()} host ${host} refused twice: skipped for the rest of this run`);
        }
        tried.push({ sn: o.sn, provider: o.provider, outcome: 'fetch_failed', error: msg.slice(0, 160) }); continue;
      }
      const canvases = getCanvases(manifest).length;
      if (canvases < MIN_CANVASES) { tried.push({ sn: o.sn, provider: o.provider, outcome: 'too_few_canvases', canvases }); continue; }
      if (DRY) { final = { outcome: 'dry_run', sn: o.sn, provider: o.provider, manifest_url: o.manifest_url, canvases }; break; }

      const now = new Date();
      const bookId = new ObjectId();
      const slug = await uniqueSlug(db, slugify(o.edition.title) || `ustc-${o.sn}`);
      const fields = buildUstcBook(o, manifest, { slug, now, bookId });
      // Intent first: if the run dies between the insert and the log rows, `reconcile` finishes the book.
      fs.appendFileSync(ckFile, JSON.stringify({ at: now.toISOString(), work: p.work, outcome: 'inserting', book_id: String(bookId), sn: o.sn, provider: o.provider, link: o.url, manifest_url: o.manifest_url, canvases }) + '\n');
      if (fields.pages_state?.state !== 'manifest_only') throw new Error('a catalogue-only book must be born manifest_only');
      const acq = await insertBookIfNew(db, fields, { importer: IMPORTER, sourceIdentifier: fields.source_fingerprint, sourceUrl: o.manifest_url });
      if (!acq.inserted) {
        // The gate found this object or edition held (or another importer claiming it): the work
        // is not "not held", so no other edition of it is tried.
        tried.push({ sn: o.sn, provider: o.provider, outcome: 'gate_declined', reason: acq.reason, error: acq.message });
        final = { outcome: 'gate_declined', reason: acq.reason, sn: o.sn, match: acq.matches?.[0]?.book_id ?? null };
        break;
      }
      const id = acq.bookId;
      await db.collection('books').updateOne({ id }, ustcIdUpdate(o.sn, 'unverified', UNVERIFIED_REASON));
      const stored = await db.collection('books').findOne({ id }, { projection: { ustc_id: 1, hidden: 1 } });
      if (stored?.ustc_id !== String(o.sn) || stored?.hidden !== true) throw new Error(`book ${id} was not stored hidden with ustc_id ${o.sn}`);
      await db.collection('book_events').insertOne({ book_id: id, type: HOLD_EVENT, at: now, source: IMPORTER, details: { reason: HOLD.reason, issue: HOLD.issue, from_status: null, release: HOLD.release, release_when: fields.pipeline_auto.hold.release_when } });
      await db.collection('audit_log').insertOne({ action: 'pipeline_status_changed', book_id: id, book_title: fields.title, metadata: { from: 'none', to: HOLD_STATUS, source: IMPORTER, reason: HOLD.reason }, timestamp: now }).catch(() => {});
      await recordSweepAction(db, { sweep: SWEEP, book_id: id, action: 'imported-catalogue-only', detail: {
        ustc_sn: String(o.sn), ustc_scope: 'unverified', work: p.work, provider: o.provider, link: o.url, manifest_url: o.manifest_url,
        canvases, holdings_verdict: o.holdings, candidate_id: o.candidate_id, issue: 1779,
      } });
      final = { outcome: 'imported', book_id: id, slug, sn: o.sn, provider: o.provider, manifest_url: o.manifest_url, canvases };
      break;
    }
    if (!final) final = tried.some(t => t.outcome === 'host_skipped') ? { outcome: 'host_refused' } : { outcome: 'all_options_failed' };
    tally[final.outcome] = (tally[final.outcome] || 0) + 1;
    fs.appendFileSync(ckFile, JSON.stringify({ at: new Date().toISOString(), work: p.work, ...final, tried }) + '\n');
    if (n % 20 === 0) console.log(`${new Date().toISOString()} ${n} ${JSON.stringify(tally)}`);
  }
  await client.close();
  const refused = Object.fromEntries([...refusals].filter(([, c]) => c >= 2));
  console.log(JSON.stringify({ ...tally, ...(Object.keys(refused).length ? { hosts_refused_twice: Object.keys(refused) } : {}) }));
}

// ── reconcile ───────────────────────────────────────────────────────────────
async function reconcile() {
  const { client, db } = await getScriptClient({ noTimeout: true });
  const books = await db.collection('books').find({ acquisition_campaign: CAMPAIGN }, { projection: { id: 1, ustc_id: 1, hidden: 1, visible: 1, 'pipeline_auto.status': 1, source_url: 1, manifest_url: 1 } }).toArray();
  const rows = await db.collection('sweep_log').find({ sweep: SWEEP, action: 'imported-catalogue-only' }, { projection: { book_id: 1 } }).toArray();
  const logged = new Set(rows.map(r => r.book_id));
  const lines = readJsonl(path.join(OUT, 'import.jsonl')).filter(r => r.outcome === 'imported');
  const listed = new Set(lines.map(r => r.book_id));
  const intents = new Map(readJsonl(path.join(OUT, 'import.jsonl')).filter(r => r.outcome === 'inserting').map(r => [r.book_id, r]));
  let wrote = 0, numbered = 0;
  for (const b of books.filter(b => !logged.has(b.id) || !b.ustc_id)) {
    const it = intents.get(b.id);
    if (!it) { console.log(`no intent line for ${b.id}: left for a person`); continue; }
    if (DRY) { wrote++; continue; }
    if (!b.ustc_id) { await db.collection('books').updateOne({ id: b.id }, ustcIdUpdate(it.sn, 'unverified', UNVERIFIED_REASON)); b.ustc_id = String(it.sn); numbered++; }
    if (!logged.has(b.id)) {
      await recordSweepAction(db, { sweep: SWEEP, book_id: b.id, action: 'imported-catalogue-only', detail: {
        ustc_sn: String(it.sn), ustc_scope: 'unverified', work: it.work, provider: it.provider, link: it.link, manifest_url: it.manifest_url, canvases: it.canvases, issue: 1779,
        note: 'written by reconcile: the run stopped between the insert and its log row' } });
      wrote++;
    }
    fs.appendFileSync(path.join(OUT, 'import.jsonl'), JSON.stringify({ at: new Date().toISOString(), work: it.work, outcome: 'imported', book_id: b.id, sn: it.sn, provider: it.provider, manifest_url: it.manifest_url, canvases: it.canvases, by: 'reconcile' }) + '\n');
  }
  const bad = books.filter(b => !b.ustc_id || b.hidden !== true || b.visible !== false || b.pipeline_auto?.status !== 'held');
  await client.close();
  console.log(JSON.stringify({ books: books.length, sweep_rows: logged.size, import_lines: listed.size,
    books_not_in_import_jsonl: books.filter(b => !listed.has(b.id)).map(b => b.id),
    not_hidden_held_or_numbered: bad.map(b => b.id), sweep_rows_written: wrote, numbers_written: numbered }, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!OUT) { console.error('--out=DIR is required'); process.exit(2); }
  const steps = { sample, select, import: importStep, reconcile };
  if (!steps[STEP]) { console.error(`step must be one of ${Object.keys(steps).join(', ')}`); process.exit(2); }
  Promise.resolve(steps[STEP]()).catch(e => { console.error(e); process.exit(1); });
}
