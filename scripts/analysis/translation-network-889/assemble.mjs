#!/usr/bin/env node
/**
 * Translation network (#889), step 3: matched works → multilingual works → dated, directed translation relations.
 *
 * PRIOR ART: build-network.mjs (step 1, this directory) makes the candidate edges; adjudicate.mjs (step 2) holds the agy
 * reads. No earlier script orders language versions of one work (the #783/#785 reads ask about English only).
 *
 * Inputs (in --dir): works.jsonl.gz, edges-hi.jsonl, borderline.jsonl, group-meta.json, and when present the agy reads:
 *   agy-match.jsonl (borderline pairs: same work or not), agy-author.jsonl (composition language of pre-print authors),
 *   agy-direction.jsonl (multilingual works sent to review: original language and each version's source).
 * Each relation records the rule that decided it:
 *   statement     a title-page statement (named source, or a target-only formula marking that version as translated)
 *   composition   a pre-print author (dead before 1450) or Greek/Hebrew/Arabic present: the composition language (agy, per author)
 *   earliest      the language of the earliest dated edition (provisional default)
 *   agy           an agy direction read of the whole multilingual work (disputes, ties, native-language flags)
 *   #937 adds: title-lang-flags.jsonl (title-lang.mjs) and agy-langcheck.jsonl (the agy read of the flagged editions),
 *   agy-era.jsonl (death year and composition language of author groups the thesaurus has no death year for).
 *   ancient       (#937) the author died before 1450: the original is the composition language, whatever the earliest
 *                 printed edition or a title page says; a version's own named source still sets its source
 * Writes (in --dir): relations.jsonl (one per translation: target-language version of a work), review-queue.jsonl
 * (multilingual works for agy-direction), author-queue.jsonl (author groups for agy-author), assemble-report.json.
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir', process.env.JOB_SCRATCH || '.');
const rd = (f) => fs.existsSync(path.join(DIR, f)) ? fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const works = zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'works.jsonl.gz'))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
// USTC has a few lowercase language values ('latin', 'italian'): one language, so fold them before grouping versions
for (const w of works) if (w.L && w.L[0] !== w.L[0].toUpperCase()) w.L = w.L[0].toUpperCase() + w.L.slice(1);
const W = new Map(works.map((w) => [w.i, w]));
const gmeta = JSON.parse(fs.readFileSync(path.join(DIR, 'group-meta.json'), 'utf8'));
const CLASSICAL = new Set(['Greek', 'Hebrew', 'Arabic', 'Aramaic', 'Syriac']);
const report = { generated: new Date().toISOString() };
const capL0 = (x) => (typeof x === 'string' && x ? x[0].toUpperCase() + x.slice(1).toLowerCase() : x);

// ---------- #937: the title-language check on every edition ----------
// title-lang.mjs flags an edition whose title reads as another language than its USTC label; agy reads each flagged
// edition the network uses; only an agy answer moves an edition. #889's guessLang() set editions aside on its own
// (3,728); here a guessLang hit is only another reason to send the edition to agy.
const flags = new Map(rd('title-lang-flags.jsonl').map((r) => [r.sn, r]));
const agyLang = new Map(rd('agy-langcheck.jsonl').filter((r) => r.lang).map((r) => [r.sn, { ...r, lang: capL0(r.lang.split(/[ ,(/]/)[0]) }]));
const langQ = new Map();
// the language an edition's text is in: its label, unless agy read it as another single language
function edLang(e, L) {
  const g = guessLang(e.t), f = flags.get(e.sn);
  if (!(f || (g && g !== L))) return L;
  const a = agyLang.get(e.sn);
  if (!a) { langQ.set(e.sn, { sn: e.sn, L, others: f?.others || (e.L2 ? [e.L2] : undefined), author: e.a, title: e.t.slice(0, 240), year: e.y, place: e.place }); return L; }
  return a.bilingual || a.lang === L ? L : a.lang;
}
const eraOf = new Map(rd('agy-era.jsonl').map((r) => [r.g, r]));
const eraQ = new Map();

// ---------- filters found by the precision check (2026-11-24, first draw: 44 of 189 matches wrong) ----------
// 1. A wrong USTC language field: the "translation" carries the original's own title, or a title in another language
//    than its label ("Commentarii literales … in librum Judicum" labelled French). Not a translation.
// 2. Serial annuals (calendars, prognostications) for different years under one name: different texts.
const foldT = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/ſ/g, 's').replace(/v/g, 'u').replace(/j/g, 'i').replace(/[^a-z ]+/g, ' ');
const toks = (s) => new Set(foldT(s).split(/\s+/).filter((w) => w.length >= 4));
const jacc = (a, b) => { let k = 0; for (const x of a) if (b.has(x)) k++; return a.size && b.size ? k / (a.size + b.size - k) : 0; };
const FN = {
  Latin: 'et in de ad cum qui quae quod ex ab per est sunt pro sive seu atque nec libri liber libro ac eius quam tum uel item quibus omnibus',
  German: 'und der die das von mit auff auf zu den dem des ist ein eine eines einer auß aus durch wie welche sampt nach vnd vom zum zur',
  French: 'et le la les des du de en avec par pour sur une un au aux est qui que ou dans contenant plusieurs tres',
  Italian: 'e il la le lo gli della delle dello del di in con per nel nella che si sopra degli alla al dal dalla',
  Spanish: 'y el la los las del de en con por para que se sobre una un al nuestro señor senor',
  Dutch: 'ende van het een der den met tot op inde vanden wt uyt ofte oft door ghe vande',
  English: 'and the of to in with by for his which that this an or vpon upon from being',
  Portuguese: 'e o a os as do da dos das de em com por para que hum huma ao',
};
const FNS = Object.fromEntries(Object.entries(FN).map(([L, s]) => [L, new Set(foldT(s).split(' ').filter(Boolean))]));
function guessLang(title) {
  const w = foldT(title).split(/\s+/).filter(Boolean).slice(0, 40);
  // Latin titles carry few function words: count its case endings too (no other print language ends words this way)
  const sc = Object.entries(FNS).map(([L, S]) => [L, w.filter((x) => S.has(x) || (L === 'Latin' && x.length >= 5 && /(orum|arum|ibus|tionis|tionum|ensium|ae)$/.test(x))).length]).sort((a, b) => b[1] - a[1]);
  return sc[0][1] >= 3 && sc[0][1] >= 2 * sc[1][1] ? sc[0][0] : null;
}
const SERIAL = /\b(practica|practick|prognostic\w*|prognosticon|prognostication\w*|progno\w*|calendari\w*|calender|kalender\w*|schreibcalender|schreibkalender|almanach\w*|almanac\w*|almanak\w*|iudicium astrolog\w*|judicium astrolog\w*|ephemerid\w*|wandcalender|minutien)\b/;
const isSerial = (t) => SERIAL.test(foldT(t));
const filtRows = [];
const filt = { editions_relabelled_moved: 0, editions_relabelled_out: 0, versions_emptied_by_relabel: 0, components_collapsed_by_relabel: 0, statement_relabelled: 0, title_language: 0, same_title: 0, editions_same_title: 0, serial_annual: 0, statement_title_language: 0, editions_set_aside_title_language: 0 };
// Edition level: an edition whose title reads confidently as another language than its label is set aside (a wrong
// language field); an edition of a translation whose title repeats one of the original's titles (≥ 4 title words, so
// "Religio medici" in both languages survives) is the original's text under a wrong label. A version with no edition
// left is not a translation.
const longTok = (t) => { const x = toks(t); return x.size >= 4 ? x : null; };
const dupOf = (e, origEds) => { const a = longTok(e.t); return !!a && origEds.some((o) => { const b = longTok(o.t); return b && jacc(a, b) >= 0.6; }); };

// ---------- edges: hi + borderline accepted by agy ----------
const hi = rd('edges-hi.jsonl'), bl = rd('borderline.jsonl');
const agyMatch = new Map(rd('agy-match.jsonl').filter((r) => r.same != null).map((r) => [`${r.a}-${r.b}`, r]));
const edges = hi.map((e) => ({ ...e, via: 'score' }));
let blJudged = 0, blYes = 0;
for (const e of bl) { const r = agyMatch.get(`${e.a}-${e.b}`); if (!r) continue; blJudged++; if (r.same === true) { blYes++; edges.push({ ...e, via: 'agy' }); } }
// the translated-title check (agy, small oeuvres): pairs it names that no edge has yet
const have = new Set(edges.map((e) => `${Math.min(e.a, e.b)}-${Math.max(e.a, e.b)}`));
let titleAdded = 0;
for (const r of rd('agy-titles.jsonl')) for (const [x, y] of r.pairs || []) {
  const k = `${Math.min(x, y)}-${Math.max(x, y)}`; if (have.has(k) || !W.has(x) || !W.has(y)) continue;
  // a borderline pair agy already rejected stays rejected
  const prior = agyMatch.get(`${x}-${y}`) || agyMatch.get(`${y}-${x}`); if (prior && prior.same === false) continue;
  have.add(k); titleAdded++; edges.push({ a: x, b: y, sc: null, via: 'agy-title' });
}
report.edges = { title_check_added: titleAdded, hi: hi.length, borderline: bl.length, borderline_judged: blJudged, borderline_accepted: blYes, used: edges.length };

// ---------- components (multilingual works) ----------
const par = new Map();
const find = (x) => { if (!par.has(x)) par.set(x, x); while (par.get(x) !== x) { par.set(x, par.get(par.get(x))); x = par.get(x); } return x; };
for (const e of edges) { const a = find(e.a), b = find(e.b); if (a !== b) par.set(a, b); }
const comps = new Map();
for (const e of edges) for (const x of [e.a, e.b]) { const r = find(x); if (!comps.has(r)) comps.set(r, new Set()); comps.get(r).add(x); }
const edgeOf = new Map(); for (const e of edges) { const r = find(e.a); if (!edgeOf.has(r)) edgeOf.set(r, []); edgeOf.get(r).push(e); }

const agyAuthor = new Map(rd('agy-author.jsonl').filter((r) => r.lang).map((r) => [r.g, { ...r, lang: r.lang[0].toUpperCase() + r.lang.slice(1) }]));
// agy answers in free text: 'latin' and 'Latin' are one language
const capL = (x) => (typeof x === 'string' && x ? x[0].toUpperCase() + x.slice(1) : x);
const agyDir = new Map(rd('agy-direction.jsonl').filter((r) => r.original).map((r) => [r.cid, { ...r, original: capL(r.original), sources: Object.fromEntries(Object.entries(r.sources || {}).map(([k, v]) => [capL(k), capL(v)])), not_translation: (r.not_translation || []).map(capL) }]));

const relations = [], reviewQ = [], authorQ = new Map(), compRows = [];
const stat = { components: 0, rule: {}, review_reason: {}, versions: 0 };
for (const [root, set] of comps) {
  const ws = [...set].map((i) => W.get(i));
  const g = ws[0].g, meta = gmeta[g] || {};
  const byL = new Map();
  for (const w of ws) { if (!byL.has(w.L)) byL.set(w.L, []); byL.get(w.L).push(w); }
  if (byL.size < 2) continue;
  // #937: each edition goes to the version of the language its text is in (agy-confirmed relabel); an edition relabelled
  // to a language the work has no version in is set aside (it may be the original or a third translation: unknown)
  const edsByL = new Map([...byL.keys()].map((L) => [L, []]));
  for (const w of ws) for (const e of w.eds) {
    const L2 = edLang(e, w.L);
    if (L2 === w.L) edsByL.get(w.L).push(e);
    else if (edsByL.has(L2)) { edsByL.get(L2).push(e); filt.editions_relabelled_moved++; filtRows.push({ cid: `c${Math.min(...set)}`, sn: e.sn, why: 'edition_relabelled', from: w.L, to: L2 }); }
    else { filt.editions_relabelled_out++; filtRows.push({ cid: `c${Math.min(...set)}`, sn: e.sn, why: 'edition_relabelled_out', from: w.L, to: L2 }); }
  }
  for (const [L, list] of edsByL) if (!list.length) { edsByL.delete(L); filt.versions_emptied_by_relabel++; }
  if (edsByL.size < 2) { filt.components_collapsed_by_relabel++; continue; }
  stat.components++;
  const cid = `c${Math.min(...set)}`;
  compRows.push({ cid, works: [...set] });
  const V = [...edsByL].map(([L, edl]) => {
    const list = byL.get(L) || [];
    const eds = edl.slice().sort((a, b) => a.y - b.y), all = eds, clean = eds;
    const st = list.map((w) => w.stmt).filter(Boolean);
    return { L, works: list.map((w) => w.i), y: eds[0].y, eds, mislabelled_all: !clean.length, set_aside: all.length - clean.length, n: eds.length, sns: eds.map((e) => e.sn), first_sn: eds[0].sn, first_title: eds[0].t, first_place: eds[0].place,
      stmt: st.length ? { from: st.find((s) => s.from)?.from || null, phrase: st[0].phrase, sns: st.flatMap((s) => s.sns).slice(0, 3) } : null };
  }).sort((a, b) => a.y - b.y || a.L.localeCompare(b.L));
  for (const v of V) filt.editions_set_aside_title_language += v.set_aside;
  const langs = V.map((v) => v.L);
  const earliest = V[0].L;
  // #937: the death year from the thesaurus (Wikidata), else agy's era read; queued when neither is known
  const era = eraOf.get(g);
  // a low-confidence era read never makes an author ancient
  const death = meta.death ?? (era?.conf === 'high' ? era.died : null) ?? null;
  if (meta.death == null && !era) eraQ.set(g, { g, author: ws[0].eds[0].a, langs: [...new Set([...(eraQ.get(g)?.langs || []), ...langs])], first: V[0].y });
  const prePrint = death != null && death < 1450;
  const classicalPresent = langs.some((l) => CLASSICAL.has(l));

  // rule cascade
  let original = null, rule = null; const reasons = [];
  const marked = V.filter((v) => v.stmt);
  const namedSources = marked.map((v) => v.stmt.from).filter(Boolean);
  if (marked.length) {
    const unmarked = V.filter((v) => !v.stmt).map((v) => v.L);
    const tally = {}; for (const s of namedSources) tally[s] = (tally[s] || 0) + 1;
    const named = Object.entries(tally).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
    original = named.find((l) => unmarked.includes(l)) || named[0] || (unmarked.length === 1 ? unmarked[0] : null);
    if (original) rule = 'statement';
    if (original && original !== earliest && !prePrint) reasons.push('statement_vs_earliest');
    if (!original) reasons.push('statement_unresolved');
  }
  if (!original && (prePrint || classicalPresent)) {
    const a = agyAuthor.get(g) || (era?.composed_in ? { lang: capL0(era.composed_in) } : null);
    if (a && !/^(mixed|unknown)$/i.test(a.lang)) { original = a.lang; rule = 'composition'; }
    else { if (!a) authorQ.set(g, { g, author: ws[0].eds[0].a, death: meta.death ?? null, langs: [...new Set([...authorQ.get(g)?.langs || [], ...langs])] }); reasons.push(prePrint ? 'pre_print_author' : 'classical_language_present'); }
  }
  if (!original) {
    original = earliest; rule = 'earliest';
    if (V.length > 1 && V[1].y - V[0].y <= 1) reasons.push('earliest_tie');
    if (meta.native && langs.includes(meta.native) && earliest !== meta.native && earliest !== 'Latin') reasons.push('native_not_earliest');
  }
  // an agy direction read overrides when the work was sent to review
  const ad0 = agyDir.get(cid);
  let ad = ad0;
  if (ad) { original = ad.original; rule = 'agy'; }
  // #937 ancient-original rule: an author dead before 1450 wrote the original in their composition language (agy-author,
  // else agy-era), whatever the earliest printed edition, a title page or a read of the editions says. A mixed or unknown
  // composition language leaves the work to the agy direction read (queued with reason ancient_mixed).
  if (prePrint) {
    const raw = agyAuthor.get(g)?.lang || era?.composed_in || null;
    const comp = raw && !/^(mixed|unknown)$/i.test(raw) ? capL0(raw) : null;
    if (comp) {
      if (original !== comp) stat.ancient_changed_original = (stat.ancient_changed_original || 0) + 1;
      // an agy read that names another original also gave sources relative to that original: do not reuse them
      if (ad && ad.original !== comp) ad = { ...ad, sources: {} };
      original = comp; rule = 'ancient';
    } else if (!ad) reasons.push('ancient_mixed');
  }
  if (!ad0 && reasons.length && rule !== 'ancient') { reviewQ.push({ cid, g, author: ws[0].eds[0].a, death, native: meta.native ?? null, reasons, versions: V.map((v) => ({ L: v.L, y: v.y, n: v.n, title: v.first_title.slice(0, 220), place: v.first_place, stmt: v.stmt?.phrase?.slice(0, 160) || null })) }); for (const r of reasons) stat.review_reason[r] = (stat.review_reason[r] || 0) + 1; }
  stat.rule[rule] = (stat.rule[rule] || 0) + 1;

  const orig = V.find((v) => v.L === original) || null;
  for (const v of V) {
    if (v.L === original) continue;
    // source: the version's own title page if it names a language, else the agy read's per-version source, else the original
    const src = (v.stmt?.from && v.stmt.from !== v.L ? v.stmt.from : null) || ad?.sources?.[v.L] || original;
    // a version the agy read calls NOT a translation of this work (a different work, a bilingual edition) is dropped
    if (ad?.not_translation?.includes(v.L)) continue;
    const drop = (why) => { filt[why]++; filtRows.push({ cid, target: v.L, original, why, author: ws[0].eds[0].a, t: v.first_title.slice(0, 120), ot: orig?.first_title.slice(0, 120) }); };
    if (v.mislabelled_all) { drop('title_language'); continue; }
    if (orig) {
      const keep = v.eds.filter((e) => !dupOf(e, orig.eds));
      if (!keep.length) { drop('same_title'); continue; }
      if (keep.length < v.eds.length) { filt.editions_same_title += v.eds.length - keep.length; v.eds = keep; v.y = keep[0].y; v.n = keep.length; v.sns = keep.map((e) => e.sn); v.first_sn = keep[0].sn; v.first_title = keep[0].t; }
    }
    if (orig && isSerial(v.first_title) && isSerial(orig.first_title)) { drop('serial_annual'); continue; }
    stat.versions++;
    relations.push({ cid, kind: 'matched', author: ws[0].eds[0].a, g, source: src, target: v.L, original, rule: v.stmt?.from ? 'statement' : rule,
      orig_year: orig ? orig.y : null, orig_sn: orig ? orig.first_sn : null, orig_title: orig ? orig.first_title.slice(0, 200) : null,
      trans_year: v.y, trans_sn: v.first_sn, trans_title: v.first_title.slice(0, 200), trans_sns: v.sns.slice(0, 50), orig_sns: orig ? orig.sns.slice(0, 50) : [],
      lag: orig ? v.y - orig.y : null, via: [...new Set(edgeOf.get(root)?.map((e) => e.via))], reviewed: !!ad, review_reasons: reasons.length ? reasons : undefined });
  }
}

// ---------- statement-only relations ----------
// a work whose title names its source language, with no matched version in that language
const inComp = new Set(); for (const set of comps.values()) for (const i of set) inComp.add(i);
const compLangs = new Map(); for (const [root, set] of comps) { const L = new Set([...set].map((i) => W.get(i).L)); for (const i of set) compLangs.set(i, L); }
let soCount = 0, soTargetOnly = 0;
for (const w of works) {
  if (!w.stmt) continue;
  if (!w.stmt.from) { if (!inComp.has(w.i)) soTargetOnly++; continue; }
  if (compLangs.get(w.i)?.has(w.stmt.from)) continue; // already a matched relation
  if (w.stmt.from === w.L) continue;
  // the title is not in the edition's labelled language: a wrong language field, so the statement's target is unknown
  // (#937: the agy-confirmed language of the first edition, as for matched versions)
  { const g = edLang(w.eds[0], w.L); if (g !== w.L) { filt.statement_title_language++; filtRows.push({ cid: `w${w.i}`, target: w.L, why: 'statement_title_language', author: w.eds[0].a, sn: w.eds[0].sn, g }); continue; } }
  soCount++;
  relations.push({ cid: `w${w.i}`, kind: 'statement_only', author: w.eds[0].a || null, g: w.g, source: w.stmt.from, target: w.L, original: w.stmt.from, rule: 'statement',
    orig_year: null, orig_sn: null, orig_title: null, trans_year: w.y, trans_sn: w.eds[0].sn, trans_title: w.eds[0].t.slice(0, 200), trans_sns: w.eds.map((e) => e.sn).slice(0, 50),
    orig_sns: [], lag: null, anonymous: !w.g, phrase: w.stmt.phrase?.slice(0, 160) });
}
report.components = stat;
report.filtered = filt;
report.statement_only = { relations: soCount, target_only_statements_unplaced: soTargetOnly };
report.review_queue = reviewQ.length;
report.author_queue = authorQ.size;
report.langcheck_queue = langQ.size;
report.era_queue = eraQ.size;
report.title_check = { editions_flagged_read_by_agy: [...agyLang.keys()].length };
report.relations = { total: relations.length, matched: relations.filter((r) => r.kind === 'matched').length, statement_only: soCount };
fs.writeFileSync(path.join(DIR, 'relations.jsonl'), relations.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(DIR, 'components.jsonl'), compRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(DIR, 'review-queue.jsonl'), reviewQ.map((r) => JSON.stringify(r)).join('\n') + (reviewQ.length ? '\n' : ''));
fs.writeFileSync(path.join(DIR, 'author-queue.jsonl'), [...authorQ.values()].map((r) => JSON.stringify(r)).join('\n') + (authorQ.size ? '\n' : ''));
fs.writeFileSync(path.join(DIR, 'langcheck-queue.jsonl'), [...langQ.values()].map((r) => JSON.stringify(r)).join('\n') + (langQ.size ? '\n' : ''));
fs.writeFileSync(path.join(DIR, 'era-queue.jsonl'), [...eraQ.values()].map((r) => JSON.stringify(r)).join('\n') + (eraQ.size ? '\n' : ''));
fs.writeFileSync(path.join(DIR, 'filtered.jsonl'), filtRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(DIR, 'assemble-report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
