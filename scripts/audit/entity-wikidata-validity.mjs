#!/usr/bin/env node
/**
 * entity-wikidata-validity.mjs — standing, READ-ONLY audit of `entities.wikidata_id`.
 *
 * PRIOR ART: scripts/audit/author-anchor-validity.mjs — same question for `authors.wikidata_id`
 *   (denylist of non-person classes, SPARQL). It does not cover the `entities` collection
 *   (people / places / concepts, ~27.8K ids) and does no name or date check; this one fetches
 *   the full item with wbgetentities so one pass answers type, name and date.
 *
 * WHY: `entities.wikidata_id` is rendered as JSON-LD `sameAs` (src/lib/jsonld.ts) and drives the
 * Wikipedia/DBpedia links. A wrong id tells search engines two different things are the same.
 * Ids that come from a model are often wrong (a proposed id for Mathew Carey was an "edited
 * volume"). Issue #794 item 3.
 *
 * Classes (an entity can fall in several):
 *   missing       item does not exist (deleted) or id is malformed
 *   redirected    item was merged into another QID (the stored id is stale, not necessarily wrong)
 *   type_*        the item's P31 contradicts entity.type (person not human-like, place with no
 *                 geography or a human, concept that is a human or disambiguation page)
 *   name          no label or alias (any language) shares a normalised token with the entity's
 *                 name / canonical_name / aliases
 *   date          (persons only) a year in the entity's own description conflicts with the item's
 *                 P569/P570. The stored wikidata_birth_date/death_date are NOT used: they were
 *                 copied from this same id, so comparing to them is circular.
 *
 * Usage (Hetzner box, detached):
 *   setsid nohup node --env-file=.env.production.local scripts/audit/entity-wikidata-validity.mjs \
 *     --out /root/jobs/entity-wd/rows.jsonl > /root/jobs/entity-wd/run.log 2>&1 & disown
 *   --limit N      first N entities only (smoke test)
 *   --resume       skip entities already in --out (appends)
 *
 * Politeness: <=1 request/second, maxlag=5 (backs off on a maxlag reply), descriptive UA, no email.
 * Exit 2 if any batch could not be fetched (a floor, not a clean bill).
 */
import { MongoClient } from 'mongodb';
import fs from 'node:fs';

const UA = 'SourceLibraryBot/0.1 (https://sourcelibrary.org)';
const args = process.argv.slice(2);
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const OUT = arg('--out', '/tmp/entity-wikidata-validity.jsonl');
const LIMIT = parseInt(arg('--limit', '0'), 10) || 0;
const RESUME = args.includes('--resume');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HUMAN = 'Q5';
// Person-like classes. Attributed / legendary / pseudonymous authors are legitimate person
// entities (see scripts/lib/author-anchor-classes.mjs: Homer, Hermes Trismegistus, Orpheus).
const PERSON_LIKE = new Set([
  'Q5', 'Q21070568', 'Q4271324', 'Q95074', 'Q15632617', 'Q22988604', 'Q178885', 'Q13002315',
  'Q3658341', 'Q61002', 'Q16685255', 'Q10855242', 'Q75855169', 'Q6581097', 'Q729', 'Q2472587',
  'Q41710', 'Q431289', 'Q1071027', 'Q21191270', 'Q14073567', 'Q16334295', 'Q5460604',
]);
const DISAMBIG_LIKE = new Set(['Q4167410', 'Q22808320', 'Q13406463', 'Q4167836', 'Q11266439', 'Q15407973', 'Q11753321']);
const PLACE_EVIDENCE_PROPS = ['P625', 'P17', 'P131', 'P30', 'P36', 'P276', 'P1566'];

const stop = new Set(['the', 'and', 'der', 'die', 'das', 'des', 'von', 'van', 'del', 'della', 'dei', 'de', 'la', 'le', 'les', 'el', 'los', 'las', 'of', 'ibn', 'bin', 'abu', 'saint', 'san', 'sanctus']);
function tokens(s) {
  return String(s || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((t) => t.length >= 3 && !stop.has(t));
}
// loose stem so plurals and Latin case endings do not cause a false name mismatch
const stem = (t) => (t.length > 5 ? t.slice(0, t.length - 2) : t);

const claimIds = (item, prop) => (item.claims?.[prop] || [])
  .map((c) => c.mainsnak?.datavalue?.value?.id).filter(Boolean);
const claimYears = (item, prop) => (item.claims?.[prop] || [])
  .map((c) => c.mainsnak?.datavalue?.value?.time).filter(Boolean)
  .map((t) => { const m = /^([+-])(\d{4,})/.exec(t); return m ? (m[1] === '-' ? -1 : 1) * parseInt(m[2], 10) : null; })
  .filter((y) => y !== null);

function itemNames(item) {
  const out = [];
  for (const l of Object.values(item.labels || {})) out.push(l.value);
  for (const arr of Object.values(item.aliases || {})) for (const a of arr) out.push(a.value);
  return out;
}

function classify(entity, item) {
  const flags = [];
  const p31 = claimIds(item, 'P31');
  const info = {
    p31,
    wd_label: item.labels?.en?.value || Object.values(item.labels || {})[0]?.value || null,
    wd_desc: item.descriptions?.en?.value || null,
  };

  const hasEvidence = (prop) => (item.claims?.[prop] || []).length > 0;
  if (entity.type === 'person') {
    if (p31.length === 0) flags.push('type_person_no_p31');
    else if (!p31.some((x) => PERSON_LIKE.has(x))) flags.push(p31.some((x) => DISAMBIG_LIKE.has(x)) ? 'type_person_disambig' : 'type_person_not_human');
  } else if (entity.type === 'place') {
    if (p31.includes(HUMAN)) flags.push('type_place_is_human');
    else if (p31.some((x) => DISAMBIG_LIKE.has(x))) flags.push('type_place_disambig');
    else if (!PLACE_EVIDENCE_PROPS.some(hasEvidence)) flags.push('type_place_no_geo');
  } else if (entity.type === 'concept') {
    if (p31.some((x) => DISAMBIG_LIKE.has(x))) flags.push('type_concept_disambig');
    else if (p31.includes(HUMAN)) flags.push('type_concept_is_human');
  }

  const mine = new Set();
  for (const n of [entity.name, entity.canonical_name, entity.short_name, ...(entity.aliases || [])]) {
    for (const t of tokens(n)) mine.add(stem(t));
  }
  const theirs = new Set();
  for (const n of itemNames(item)) for (const t of tokens(n)) theirs.add(stem(t));
  if (mine.size && !theirs.size) flags.push('name_no_wd_labels');
  else if (mine.size) {
    let shared = false;
    for (const t of mine) if (theirs.has(t)) { shared = true; break; }
    if (!shared) flags.push('name');
  }

  if (entity.type === 'person' && typeof entity.description === 'string') {
    const ours = [...entity.description.matchAll(/\b(1[0-9]{3}|[5-9][0-9]{2})\b/g)].map((m) => parseInt(m[1], 10));
    const theirYears = [...claimYears(item, 'P569'), ...claimYears(item, 'P570')];
    if (ours.length && theirYears.length && !ours.some((y) => theirYears.some((t) => Math.abs(y - t) <= 5))) {
      flags.push('date'); info.our_years = ours; info.wd_years = theirYears;
    }
  }
  return { flags, info };
}

async function fetchBatch(qids) {
  const url = 'https://www.wikidata.org/w/api.php?' + new URLSearchParams({
    action: 'wbgetentities', ids: qids.join('|'), props: 'labels|aliases|descriptions|claims',
    format: 'json', maxlag: '5', redirects: 'yes',
  });
  for (let attempt = 0; attempt < 6; attempt++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(90000) });
      if (r.status === 429 || r.status >= 500) { await sleep(10000 * (attempt + 1)); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const d = await r.json();
      if (d.error?.code === 'maxlag') { await sleep((parseInt(r.headers.get('retry-after') || '5', 10) + 2) * 1000); continue; }
      if (d.error) throw new Error(`${d.error.code}: ${d.error.info}`);
      return d;
    } catch (e) {
      if (attempt === 5) throw e;
      await sleep(5000 * (attempt + 1));
    }
  }
  throw new Error('exhausted retries');
}

const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect();
const col = mc.db('bookstore').collection('entities');
const proj = { name: 1, canonical_name: 1, short_name: 1, type: 1, aliases: 1, description: 1, wikidata_id: 1, book_count: 1 };
let ents = await col.find({ wikidata_id: { $type: 'string', $ne: '' } }, { projection: proj }).sort({ _id: 1 }).toArray();
if (LIMIT) ents = ents.slice(0, LIMIT);
const done = new Set();
if (RESUME && fs.existsSync(OUT)) {
  for (const l of fs.readFileSync(OUT, 'utf8').split('\n')) { if (l) try { done.add(JSON.parse(l)._id); } catch {} }
} else fs.writeFileSync(OUT, '');
ents = ents.filter((e) => !done.has(String(e._id)));
console.log(`${ents.length} entities to check (resume skipped ${done.size})`);

const byQ = new Map();
for (const e of ents) { const q = e.wikidata_id.trim(); if (!byQ.has(q)) byQ.set(q, []); byQ.get(q).push(e); }
const QID = /^Q[1-9][0-9]*$/;
const valid = [...byQ.keys()].filter((q) => QID.test(q));
const sum = { n: 0, redirected: 0, unchecked: 0, flagged_any: 0, classes: {}, by_type: {} };
const out = fs.createWriteStream(OUT, { flags: 'a' });
const emit = (e, flags, info) => {
  sum.n++; sum.by_type[e.type] = (sum.by_type[e.type] || 0) + 1;
  if (flags.length) sum.flagged_any++;
  for (const f of flags) sum.classes[f] = (sum.classes[f] || 0) + 1;
  out.write(JSON.stringify({ _id: String(e._id), name: e.name, type: e.type, qid: e.wikidata_id, book_count: e.book_count, desc: e.description || null, flags, ...info }) + '\n');
};
for (const [q, es] of byQ) if (!QID.test(q)) for (const e of es) emit(e, ['missing'], { malformed: true });

for (let i = 0; i < valid.length; i += 50) {
  const batch = valid.slice(i, i + 50);
  let d;
  try { d = await fetchBatch(batch); } catch (e) {
    console.error(`batch ${i}: ${e.message} — ${batch.length} ids NOT checked`); sum.unchecked += batch.length; continue;
  }
  for (const q of batch) {
    // redirects=yes: a merged QID comes back keyed by the REQUESTED id, with item.id = the target
    // and `redirects:{from,to}` (positive control: Q50000022 -> Q20248493).
    let item = d.entities?.[q];
    let redirectedTo = item?.redirects?.from === q ? item.redirects.to : null;
    for (const e of byQ.get(q)) {
      if (!item || item.missing !== undefined) { emit(e, ['missing'], {}); continue; }
      const { flags, info } = classify(e, item);
      if (redirectedTo) { flags.push('redirected'); info.redirected_to = redirectedTo; sum.redirected++; }
      emit(e, flags, info);
    }
  }
  if ((i / 50) % 20 === 0) console.log(`  ${Math.min(i + 50, valid.length)}/${valid.length} ids, ${sum.n} rows`);
  await sleep(1100);
}
await new Promise((r) => out.end(r));
const rates = Object.fromEntries(Object.entries(sum.classes).map(([k, v]) => [k, `${v} (${(100 * v / sum.n).toFixed(2)}%)`]));
const summary = { ...sum, rates, at: new Date().toISOString() };
console.log(JSON.stringify(summary, null, 2));
fs.writeFileSync(OUT.replace(/\.jsonl$/, '') + '.summary.json', JSON.stringify(summary, null, 2));
await mc.close();
if (sum.unchecked) { console.error('INCOMPLETE: some ids were never checked; rates are a floor.'); process.exit(2); }
