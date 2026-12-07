#!/usr/bin/env node
/**
 * Translation network (#937, part 3): a work-link REVIEW QUEUE for Source Library's own books. Read-only: nothing is
 * written to Mongo. Writing `work_id` or `language` from this queue is a separate, reviewed step under
 * .claude/docs/invariants/work-identity.md and language-fields.md.
 *
 * PRIOR ART: scripts/analysis/work-coverage.mjs reads coverage by `work_id` (no USTC network); scripts/maintenance/
 * merge-work-clusters.mjs queues work_id merges from titles inside our own corpus (work_merge_queue, a store a human
 * reviews: this script does not write there). Neither knows the cross-language USTC clusters of #889, so this is new.
 *
 * For every book with a USTC number (books.ustc_id, else ustc_match.ustc_sn) whose edition sits in a network cluster:
 *   our book → the cluster's other-language versions (USTC numbers, first year), the cluster's original language,
 *   whether we hold the original or another translation (by USTC number, or by a shared existing work_id), and the
 *   evidence of the relation that ties our version in, ranked statement > agy > earliest > composition (ancient counts as
 *   composition: both come from the author's composition language, not from the editions).
 * Separately: our books whose USTC edition the title-language check flags (title-lang.mjs), with agy's reading when the
 * edition was read (adjudicate.mjs --mode langcheck), and whether our own `language` agrees.
 *
 * Reads:  Mongo bookstore.books (read-only; cached to <dir>/holdings-books.jsonl), <dir>/works.jsonl.gz,
 *         components.jsonl, relations.jsonl, title-lang-flags.jsonl, agy-langcheck.jsonl
 * Writes: <out>/holdings-work-link-queue.jsonl, <out>/holdings-language-flags.jsonl, <out>/holdings-report.json;
 *         <dir>/holdings-langcheck-queue.jsonl (flagged holdings editions agy has not read; adjudicate.mjs --queue)
 * Usage:  node --env-file=.env.production.local scripts/analysis/translation-network-889/holdings-queue.mjs --dir $JOB_SCRATCH --out <eval-data dir>
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { MongoClient } from 'mongodb';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir', process.env.JOB_SCRATCH || '.');
const OUT = arg('out', DIR);
fs.mkdirSync(OUT, { recursive: true });
const rd = (f) => fs.existsSync(path.join(DIR, f)) ? fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const capL = (x) => (typeof x === 'string' && x ? x[0].toUpperCase() + x.slice(1).toLowerCase() : x);

// ---------- our books (read-only) ----------
const cacheF = path.join(DIR, 'holdings-books.jsonl');
if (!fs.existsSync(cacheF) || process.argv.includes('--refresh')) {
  const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
  const docs = await c.db('bookstore').collection('books').find(
    { $or: [{ ustc_id: { $exists: true, $nin: [null, ''] } }, { 'ustc_match.ustc_sn': { $exists: true, $ne: null } }, { work_id: { $exists: true, $nin: [null, ''] } }] },
    { projection: { _id: 0, id: 1, ustc_id: 1, 'ustc_match.ustc_sn': 1, 'ustc_match.confidence': 1, language: 1, original_language: 1, work_id: 1, visible: 1, pages_count: 1 } }).toArray();
  await c.close();
  fs.writeFileSync(cacheF, docs.map((d) => JSON.stringify({ id: d.id, sn: Number(d.ustc_id) || Number(d.ustc_match?.ustc_sn) || null, sn_from: d.ustc_id ? 'ustc_id' : d.ustc_match?.ustc_sn ? `ustc_match:${d.ustc_match.confidence || '?'}` : null,
    language: d.language || null, original_language: d.original_language || null, work_id: d.work_id || null, live: d.visible === true && d.pages_count > 0 })).join('\n') + '\n');
}
const books = rd('holdings-books.jsonl');

// ---------- the network ----------
const works = zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'works.jsonl.gz'))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const W = new Map(works.map((w) => [w.i, w]));
const snWork = new Map(); for (const w of works) for (const e of w.eds) snWork.set(e.sn, w);
const workComp = new Map(); for (const c of rd('components.jsonl')) for (const i of c.works) workComp.set(i, c.cid);
const rels = rd('relations.jsonl');
const relsByCid = new Map(); for (const r of rels) { if (!relsByCid.has(r.cid)) relsByCid.set(r.cid, []); relsByCid.get(r.cid).push(r); }
const flags = new Map(rd('title-lang-flags.jsonl').map((r) => [r.sn, r]));
const agyLang = new Map(rd('agy-langcheck.jsonl').filter((r) => r.lang).map((r) => [r.sn, r]));
const RANK = { statement: 1, agy: 2, earliest: 3, composition: 4, ancient: 4 };

// our books by USTC number and by work_id
const bySn = new Map(); const byWork = new Map();
for (const b of books) {
  if (b.sn) { if (!bySn.has(b.sn)) bySn.set(b.sn, []); bySn.get(b.sn).push(b); }
  if (b.work_id) { if (!byWork.has(b.work_id)) byWork.set(b.work_id, []); byWork.get(b.work_id).push(b); }
}

// a cluster's versions: language → USTC numbers (original side + every translation side)
function versions(cid) {
  const V = new Map();
  for (const r of relsByCid.get(cid) || []) {
    if (r.orig_sns?.length) { const v = V.get(r.original) || { lang: r.original, first_year: r.orig_year, ustc: new Set() }; r.orig_sns.forEach((s) => v.ustc.add(s)); V.set(r.original, v); }
    const v = V.get(r.target) || { lang: r.target, first_year: r.trans_year, ustc: new Set() }; r.trans_sns.forEach((s) => v.ustc.add(s)); v.first_year = Math.min(v.first_year, r.trans_year); V.set(r.target, v);
  }
  return V;
}

const queue = [], langFlags = [], hlQ = [];
const rep = { generated: new Date().toISOString(), books_read: books.length, with_ustc: 0, ustc_in_frame: 0, in_network: 0, in_matched_cluster: 0, in_statement_only: 0,
  our_role: {}, holds_original: { by_ustc: 0, by_work_id: 0, either: 0 }, holds_other_translation: { by_ustc: 0, by_work_id: 0, either: 0 },
  original_not_held: 0, evidence: {}, live: 0, language_flags: {} };
for (const b of books) {
  if (!b.sn) continue;
  rep.with_ustc++;
  const w = snWork.get(b.sn);
  // ---- title-language check on our book's USTC edition ----
  const f = flags.get(b.sn);
  if (f && !f.other_label) {
    const a = agyLang.get(b.sn);
    if (!a && w) hlQ.push({ sn: b.sn, L: f.L, others: f.others, author: w.eds.find((e) => e.sn === b.sn)?.a || null, title: w.eds.find((e) => e.sn === b.sn)?.t || '', year: w.eds.find((e) => e.sn === b.sn)?.y, place: w.eds.find((e) => e.sn === b.sn)?.place });
    const agyL = a ? capL(String(a.lang).split(/[ ,(/]/)[0]) : null;
    const verdict = !a ? 'not_read' : a.bilingual ? 'bilingual' : agyL === capL(f.L) ? 'label_right' : 'label_wrong';
    rep.language_flags[verdict] = (rep.language_flags[verdict] || 0) + 1;
    langFlags.push({ book_id: b.id, ustc: b.sn, live: b.live, ustc_label: f.L, title_reads_as: f.pred, margin: f.margin, agy_lang: agyL, agy_bilingual: a ? a.bilingual : null, agy_conf: a?.conf || null, verdict,
      our_language: b.language, ours_agrees_with: b.language ? (capL(b.language) === capL(f.L) ? 'ustc_label' : capL(b.language) === agyL ? 'agy' : 'neither') : null });
  }
  if (!w) continue;
  rep.ustc_in_frame++;
  // ---- the cluster our edition sits in ----
  const ecid = workComp.get(w.i);
  const cid = ecid && relsByCid.has(ecid) ? ecid : relsByCid.has(`w${w.i}`) ? `w${w.i}` : null;
  if (!cid) continue;
  const rs = relsByCid.get(cid);
  rep.in_network++; if (b.live) rep.live++;
  const V = versions(cid);
  // the version our edition is in (after the title check's relabels, an edition can sit in another language's version)
  const mine = [...V.values()].find((v) => v.ustc.has(b.sn)) || null;
  const myLang = mine?.lang || w.L;
  const original = rs[0].original;
  const role = myLang === original ? 'original' : 'translation';
  // the relations that tie our version in: as the translation (target = mine), or as the source of others
  const tie = role === 'translation' ? rs.filter((r) => r.target === myLang) : rs.filter((r) => r.source === myLang || r.original === myLang);
  const best = tie.slice().sort((x, y) => (RANK[x.rule] || 9) - (RANK[y.rule] || 9))[0] || rs[0];
  const evidence = best.rule === 'ancient' ? 'composition' : best.rule;
  if (cid.startsWith('w')) rep.in_statement_only++; else rep.in_matched_cluster++;
  rep.our_role[role] = (rep.our_role[role] || 0) + 1;
  rep.evidence[evidence] = (rep.evidence[evidence] || 0) + 1;
  // held: by USTC number in another version, or by an existing work_id shared with a book in another language
  const others = [...V.values()].filter((v) => v.lang !== myLang);
  const heldBySn = []; for (const v of others) for (const s of v.ustc) for (const o of bySn.get(s) || []) if (o.id !== b.id) heldBySn.push({ book_id: o.id, lang: v.lang, ustc: s, same_work_id: !!b.work_id && o.work_id === b.work_id });
  const heldByWork = b.work_id ? (byWork.get(b.work_id) || []).filter((o) => o.id !== b.id && o.language && capL(o.language) !== capL(myLang)).map((o) => ({ book_id: o.id, lang: capL(o.language), work_id: o.work_id })) : [];
  const isOrig = (x) => capL(x.lang) === original;
  const hoU = role === 'translation' && heldBySn.some(isOrig), hoW = role === 'translation' && heldByWork.some(isOrig);
  const htU = heldBySn.some((x) => !isOrig(x)), htW = heldByWork.some((x) => !isOrig(x));
  if (hoU) rep.holds_original.by_ustc++; if (hoW) rep.holds_original.by_work_id++; if (hoU || hoW) rep.holds_original.either++;
  if (role === 'translation' && !hoU && !hoW) rep.original_not_held++;
  if (htU) rep.holds_other_translation.by_ustc++; if (htW) rep.holds_other_translation.by_work_id++; if (htU || htW) rep.holds_other_translation.either++;
  queue.push({ book_id: b.id, ustc: b.sn, ustc_from: b.sn_from, live: b.live, our_language: b.language, our_original_language: b.original_language, our_work_id: b.work_id,
    cluster: cid, kind: cid.startsWith('w') ? 'statement_only' : 'matched', version_language: myLang, original_language: original, our_role: role,
    evidence, evidence_rank: RANK[evidence] || 9, relation_source: role === 'translation' ? best.source : null,
    other_versions: others.map((v) => ({ lang: v.lang, first_year: v.first_year, ustc: [...v.ustc].slice(0, 20), n: v.ustc.size })),
    held_original: role === 'translation' ? [...heldBySn.filter(isOrig), ...heldByWork.filter(isOrig)] : [],
    held_other_translations: [...heldBySn.filter((x) => !isOrig(x)), ...heldByWork.filter((x) => !isOrig(x))],
    // what a reviewer would do: link to a held version our work_id does not already share, or nothing to link
    proposal: role === 'translation' && heldBySn.some((x) => isOrig(x) && !x.same_work_id) ? 'link_to_held_original'
      : heldBySn.some((x) => !x.same_work_id) ? 'link_to_held_other_version'
      : heldBySn.length || heldByWork.length ? 'already_linked_by_work_id'
      : role === 'translation' ? 'original_not_held' : 'translations_not_held' });
}
queue.sort((a, b) => a.evidence_rank - b.evidence_rank || (b.live - a.live) || a.cluster.localeCompare(b.cluster));
rep.proposal = {}; for (const q of queue) rep.proposal[q.proposal] = (rep.proposal[q.proposal] || 0) + 1;
rep.proposal_by_evidence = {}; for (const q of queue) { const k = `${q.evidence}:${q.proposal}`; rep.proposal_by_evidence[k] = (rep.proposal_by_evidence[k] || 0) + 1; }
rep.language_flags.total = langFlags.length;
rep.language_flags.our_language_agrees = {}; for (const x of langFlags) { const k = `${x.verdict}:${x.ours_agrees_with}`; rep.language_flags.our_language_agrees[k] = (rep.language_flags.our_language_agrees[k] || 0) + 1; }
fs.writeFileSync(path.join(OUT, 'holdings-work-link-queue.jsonl'), queue.map((q) => JSON.stringify(q)).join('\n') + '\n');
fs.writeFileSync(path.join(OUT, 'holdings-language-flags.jsonl'), langFlags.map((q) => JSON.stringify(q)).join('\n') + '\n');
fs.writeFileSync(path.join(OUT, 'holdings-report.json'), JSON.stringify(rep, null, 1));
fs.writeFileSync(path.join(DIR, 'holdings-langcheck-queue.jsonl'), hlQ.map((q) => JSON.stringify(q)).join('\n') + (hlQ.length ? '\n' : ''));
console.log(JSON.stringify({ ...rep, holdings_langcheck_queue: hlQ.length }, null, 1));
