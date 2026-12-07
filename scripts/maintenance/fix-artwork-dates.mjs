#!/usr/bin/env node
/**
 * PRIOR ART: scripts/maintenance/fix-era-year.mjs and fix-hijri-bracketed-year.mjs repair `year` on BOOKS from
 * their `published` text; neither knows Commons camera timestamps or Wikidata QS strings, and neither looks up
 * a second source. backfill-artwork-metadata.mjs re-fetches Commons metadata, which is where the bad dates came
 * from. Date rules live in scripts/lib/artwork-date.mjs.
 *
 * fix-artwork-dates — give museum artworks the date of the WORK, not of the photograph (#1344).
 *
 * Three repairs, over every artwork row (visible and hidden):
 *   camera  "2006-01-30 13:17:58", "Taken on …", a Commons bare year ≥ 1990 → ask Wikidata for the inception (P571)
 *           of the item whose image (P18) is this Commons file; if there is none, clear the date.
 *   qs      "16th centurydate QS:P571,+1550-…" → "16th century", year 1550.
 *   year    `published` is a good date but `year` is missing → fill it.
 *
 * Every change writes one `sweep_log` row with the before and after values, so it can be reversed.
 *
 *   node --env-file=.env.production.local scripts/maintenance/fix-artwork-dates.mjs            # dry run, report only
 *   node --env-file=.env.production.local scripts/maintenance/fix-artwork-dates.mjs --apply
 *   … --limit 200 --no-wikidata
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import { cleanArtworkDate, wikidataTimeToDate } from '../lib/artwork-date.mjs';
import { yearFromPublished } from '../lib/catalogue-year.mjs';
import { recordSweepActions } from '../lib/sweep-log.mjs';
import { provenanceUpdate } from '../lib/field-provenance.mjs';

const APPLY = process.argv.includes('--apply');
const STAMP_FROM_LOG = process.argv.includes('--stamp-from-log');
const NO_WD = process.argv.includes('--no-wikidata');
const li = process.argv.indexOf('--limit');
const LIMIT = li > -1 ? Number(process.argv[li + 1]) : Infinity;
const SWEEP = 'fix-artwork-dates-1344';
const UA = 'SourceLibrary-artwork-dates/1.0 (https://sourcelibrary.org)';

const fileTitle = (d) => {
  const t = d.source_ids?.commons || d.commons_page_title || '';
  return t ? t.replace(/^File:/, '').replace(/_/g, ' ') : null;
};
const filePathUri = (name) =>
  `<http://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(name.replace(/ /g, '_')).replace(/_/g, '%20')}>`;

/** file name → { time, precision } for the Wikidata item whose P18 image is that file and which has a P571. */
async function inceptionsByFile(names) {
  const out = new Map();
  for (let i = 0; i < names.length; i += 80) {
    const batch = names.slice(i, i + 80);
    const query = `SELECT ?img ?time ?precision WHERE {
      VALUES ?img { ${batch.map(filePathUri).join(' ')} }
      ?item wdt:P18 ?img ; p:P571/psv:P571 [ wikibase:timeValue ?time ; wikibase:timePrecision ?precision ] .
    }`;
    for (let attempt = 0; attempt < 3; attempt++) {
      const res = await fetch('https://query.wikidata.org/sparql', {
        method: 'POST',
        headers: { 'User-Agent': UA, Accept: 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ query }),
      });
      if (res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, 15000)); continue; }
      if (!res.ok) throw new Error(`WDQS ${res.status}`);
      const json = await res.json();
      for (const b of json.results.bindings) {
        const name = decodeURIComponent(b.img.value.split('/Special:FilePath/')[1]).replace(/_/g, ' ');
        // Several inception statements: keep the most precise.
        const prev = out.get(name);
        const precision = Number(b.precision.value);
        if (!prev || precision > prev.precision) out.set(name, { time: b.time.value, precision });
      }
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
    process.stdout.write(`\r  wikidata ${Math.min(i + 80, names.length)}/${names.length}, matched ${out.size}`);
  }
  process.stdout.write('\n');
  return out;
}

const SCRIPT = 'scripts/maintenance/fix-artwork-dates.mjs';
const METHOD = {
  camera: 'cleared: the stored date was the photograph\'s (camera or file timestamp), not the work\'s; no Wikidata inception found',
  'camera-wikidata': 'Wikidata P571 (inception) of the item whose P18 image is this Commons file; replaced a camera timestamp',
  'restore-wikidata': 'Wikidata P571 (inception) of the item whose P18 image is this Commons file; replaced a camera timestamp',
  qs: 'split a Wikidata QuickStatements string into its human text and year',
  year: 'year read from the stored `published` text',
};

/** field_provenance stamps for the fields this action changed, merged into the same update as the value. */
function stampsFor(action, before, after, { date, commonsFile } = {}) {
  const $set = {};
  const $push = {};
  for (const field of ['published', 'year']) {
    if ((before[field] ?? null) === (after[field] ?? null)) continue;
    const u = provenanceUpdate(field, {
      source: action.includes('wikidata') ? 'wikidata' : 'date_repair',
      script: SCRIPT,
      issue: '#1344',
      method: METHOD[action] || action,
      evidence: { published_before: before.published ?? null, ...(commonsFile ? { commons_file: commonsFile } : {}) },
      previous_value: before[field] ?? null,
      ...(date ? { date } : {}),
    });
    Object.assign($set, u.$set);
    Object.assign($push, u.$push);
  }
  return { $set, $push };
}

const mc = new MongoClient(process.env.MONGODB_URI);
await mc.connect();
const db = mc.db('bookstore');
const books = db.collection('books');

// Backfill: the 2026-11-29 run wrote sweep_log rows but no field_provenance. Stamp each row whose value is
// still the one the sweep wrote (a stamp must describe the value next to it), dated by the sweep row.
if (STAMP_FROM_LOG) {
  const logRows = await db.collection('sweep_log')
    .find({ sweep: SWEEP, action: /^artwork-date-/ }).sort({ _id: 1 }).toArray();
  const last = new Map(); // a book touched twice (clear, then restore) is stamped with its final change
  for (const r of logRows) last.set(r.book_id, r);
  const ops = [];
  let stale = 0, already = 0;
  for (const r of last.values()) {
    const action = r.action.replace(/^artwork-date-/, '');
    const { before, after } = r.detail || {};
    if (!before || !after) continue;
    const doc = await books.findOne({ id: r.book_id }, { projection: { _id: 1, published: 1, year: 1, field_provenance: 1, source_ids: 1, commons_page_title: 1 } });
    if (!doc) continue;
    if ((doc.published ?? null) !== (after.published ?? null) || (doc.year ?? null) !== (after.year ?? null)) { stale++; continue; }
    if (doc.field_provenance?.published?.script === SCRIPT || doc.field_provenance?.year?.script === SCRIPT) { already++; continue; }
    const u = stampsFor(action, before, after, { date: r._id.getTimestamp(), commonsFile: fileTitle(doc) });
    if (!Object.keys(u.$set).length) continue;
    ops.push({ updateOne: { filter: { _id: doc._id }, update: u } });
  }
  console.log(`stamp-from-log: ${last.size} books in the log, ${ops.length} to stamp, ${stale} changed since (skipped), ${already} already stamped`);
  if (APPLY && ops.length) {
    let modified = 0;
    for (let i = 0; i < ops.length; i += 500) modified += (await books.bulkWrite(ops.slice(i, i + 500), { ordered: false })).modifiedCount;
    console.log(`stamped ${modified} of ${ops.length}`);
    const check = await books.countDocuments({ 'field_provenance.published.script': SCRIPT });
    console.log(`rows whose published stamp names this script: ${check}`);
  }
  await mc.close();
  process.exit(0);
}

const rows = await books
  .find({ resource_type: { $exists: true }, content_type: { $ne: 'book' } })
  .project({ id: 1, title: 1, author: 1, published: 1, year: 1, visible: 1, source_ids: 1, commons_page_title: 1, commons_url: 1 })
  .toArray();

// A date this sweep already took from Wikidata is the work's date, even when it is recent (a 2013 bust):
// a rerun must never clear it as a camera date.
const wikidataDated = new Set(
  await db.collection('sweep_log').distinct('book_id', {
    sweep: SWEEP,
    action: { $in: ['artwork-date-camera-wikidata', 'artwork-date-restore-wikidata'] },
  }),
);

const plan = [];
for (const d of rows) {
  if (plan.length >= LIMIT) break;
  if (wikidataDated.has(String(d.id ?? d._id))) continue;
  const fromCommons = !!(d.source_ids?.commons || d.commons_page_title || d.commons_url);
  const c = cleanArtworkDate(d.published, { fromCommons });
  const before = { published: d.published ?? null, year: d.year ?? null };
  if (c.kind === 'camera') plan.push({ d, action: 'camera', before, after: { published: null, year: null } });
  else if (c.kind === 'qs') plan.push({ d, action: 'qs', before, after: { published: c.published, year: c.year } });
  else if (c.kind === 'ok' && (d.year == null) && c.year != null) plan.push({ d, action: 'year', before, after: { published: d.published, year: c.year } });
}

// Second source for camera rows: the work's inception on Wikidata.
const camera = plan.filter((p) => p.action === 'camera');
if (!NO_WD && camera.length) {
  const names = [...new Set(camera.map((p) => fileTitle(p.d)).filter(Boolean))];
  console.log(`camera-dated rows: ${camera.length}; Commons files to look up: ${names.length}`);
  const found = await inceptionsByFile(names);
  for (const p of camera) {
    const hit = found.get(fileTitle(p.d) || '');
    const date = hit && wikidataTimeToDate(hit.time, hit.precision);
    if (date) { p.action = 'camera-wikidata'; p.after = date; }
  }
}

const tally = {};
for (const p of plan) tally[`${p.action}|${p.d.visible ? 'visible' : 'hidden'}`] = (tally[`${p.action}|${p.d.visible ? 'visible' : 'hidden'}`] || 0) + 1;
console.log('planned', plan.length, tally);
for (const a of ['camera', 'camera-wikidata', 'qs', 'year']) {
  for (const p of plan.filter((x) => x.action === a).slice(0, 4)) {
    console.log(`  ${a.padEnd(16)} ${String(p.d.title).slice(0, 40).padEnd(40)} | ${p.d.author || ''} | ${JSON.stringify(p.before)} → ${JSON.stringify(p.after)}`);
  }
}

fs.mkdirSync('scripts/output', { recursive: true });
const report = `scripts/output/fix-artwork-dates-${new Date().toISOString().slice(0, 10)}${APPLY ? '' : '-dry'}.json`;
fs.writeFileSync(report, JSON.stringify(plan.map((p) => ({ id: p.d.id ?? String(p.d._id), title: p.d.title, author: p.d.author, action: p.action, before: p.before, after: p.after })), null, 1));
console.log('report', report);

if (APPLY && plan.length) {
  let modified = 0;
  for (let i = 0; i < plan.length; i += 500) {
    const chunk = plan.slice(i, i + 500);
    const res = await books.bulkWrite(chunk.map((p) => {
      const set = { updated_at: new Date() };
      const unset = {};
      for (const k of ['published', 'year']) {
        if (p.after[k] == null) unset[k] = '';
        else set[k] = p.after[k];
      }
      const prov = stampsFor(p.action, p.before, p.after, { commonsFile: fileTitle(p.d) });
      Object.assign(set, prov.$set);
      const update = { $set: set };
      if (Object.keys(prov.$push).length) update.$push = prov.$push;
      if (Object.keys(unset).length) update.$unset = unset;
      return { updateOne: { filter: { _id: p.d._id, published: p.d.published }, update } };
    }), { ordered: false });
    modified += res.modifiedCount;
    await recordSweepActions(db, chunk.map((p) => ({
      sweep: SWEEP,
      book_id: String(p.d.id ?? p.d._id),
      action: `artwork-date-${p.action}`,
      detail: { before: p.before, after: p.after },
    })));
  }
  console.log(`modified ${modified} of ${plan.length}`);
  // Shape check: no visible artwork may still carry a camera timestamp or a QS string.
  const left = await books.countDocuments({ resource_type: { $exists: true }, content_type: { $ne: 'book' }, published: { $regex: /^\s*\d{4}[-:]\d{2}[-:]\d{2}[ T]\d{2}:\d{2}|QS:P/ } });
  console.log(`rows still carrying a timestamp or QS date: ${left}`);
}
await mc.close();
// Unused import guard: yearFromPublished is used via artwork-date; kept explicit for readers.
void yearFromPublished;
