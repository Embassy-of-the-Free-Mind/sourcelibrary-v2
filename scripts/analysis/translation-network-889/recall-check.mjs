#!/usr/bin/env node
/**
 * Translation network (#889): recall of the network against two external lists.
 *
 * PRIOR ART: scripts/analysis/pace-enumeration-check.mjs (#787) checks an enumerated list against the frame one title at
 * a time with model reads; here both lists are already linked or regex-defined, so the check is a join. None fits.
 *
 * 1. Vernacular → Latin: recall-vernacular-latin.json (hand list). A case is IN FRAME when USTC (the network's filtered
 *    frame, works.jsonl.gz) holds an edition of the source-language original and of the Latin version. It is FOUND when a
 *    relation with target Latin covers one of the Latin editions and names the case's language as source or original
 *    (matched: and covers an original edition too); FOUND_ANY_DIRECTION when both sides sit in one multilingual work.
 *    Cases marked control (no Latin version known) are left out of the counts and reported as false positives if found.
 * 2. → English: the census works (#783/#785/#831, census dataset #882 works.csv) with a confirmed English version first
 *    printed by 1700. FOUND when the work's USTC editions sit in a multilingual work that has an English version.
 *
 * Reads (in --dir): works.jsonl.gz, relations.jsonl, components.jsonl; --census <works.csv>
 * Writes: <dir>/recall-report.json (and prints it)
 */
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir', process.env.JOB_SCRATCH || '.');
const CENSUS = arg('census', null);
const rd = (f) => fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const works = zlib.gunzipSync(fs.readFileSync(path.join(DIR, 'works.jsonl.gz'))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const rels = rd('relations.jsonl');
const comps = rd('components.jsonl');
const snWork = new Map(); for (const w of works) for (const e of w.eds) snWork.set(e.sn, w);
const workComp = new Map(); for (const c of comps) for (const i of c.works) workComp.set(i, c.cid);
const relsByCid = new Map(); for (const r of rels) { if (!relsByCid.has(r.cid)) relsByCid.set(r.cid, []); relsByCid.get(r.cid).push(r); }
const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const report = { generated: new Date().toISOString() };

// ---------- 1. vernacular → Latin ----------
const list = JSON.parse(fs.readFileSync(path.join(__dir, 'recall-vernacular-latin.json'), 'utf8')).cases;
const allEds = works.flatMap((w) => w.eds.map((e) => ({ ...e, L: w.L, wi: w.i })));
const out = [];
for (const c of list) {
  const ar = c.author ? new RegExp(fold(c.author), 'i') : null;
  const sr = new RegExp(fold(c.src_title), 'i'), tr = new RegExp(fold(c.tgt_title), 'i');
  const mine = allEds.filter((e) => (ar ? ar.test(fold(e.a)) : !e.a));
  const src = mine.filter((e) => e.L === c.src && sr.test(fold(e.t)));
  const tgt = mine.filter((e) => e.L === 'Latin' && tr.test(fold(e.t)));
  const row = { id: c.id, control: c.control || undefined, src_lang: c.src, src_editions: src.length, latin_editions: tgt.length,
    src_first: src.length ? Math.min(...src.map((e) => e.y)) : null, latin_first: tgt.length ? Math.min(...tgt.map((e) => e.y)) : null };
  row.in_frame = src.length > 0 && tgt.length > 0;
  const tsn = new Set(tgt.map((e) => e.sn)), ssn = new Set(src.map((e) => e.sn));
  const hits = rels.filter((r) => r.target === 'Latin' && r.trans_sns.some((s) => tsn.has(s)));
  const good = hits.filter((r) => (r.source === c.src || r.original === c.src));
  row.found = good.length > 0;
  const srcComps = new Set(src.map((e) => workComp.get(e.wi)).filter(Boolean)), tgtComps = new Set(tgt.map((e) => workComp.get(e.wi)).filter(Boolean));
  row.same_multilingual_work = [...srcComps].some((x) => tgtComps.has(x));
  row.found_as = good.map((r) => `${r.kind}:${r.source}→${r.target} (${r.rule}${r.reviewed ? ', agy' : ''})`).slice(0, 3);
  row.wrong_direction = !row.found && row.same_multilingual_work ? rels.filter((r) => srcComps.has(r.cid)).map((r) => `${r.source}→${r.target} (${r.rule})`).slice(0, 4) : undefined;
  out.push(row);
}
const inF = out.filter((r) => r.in_frame && !r.control);
report.vernacular_latin = { cases: out.length, in_frame: inF.length, found: inF.filter((r) => r.found).length,
  same_work_any_direction: inF.filter((r) => r.same_multilingual_work || r.found).length,
  // negative controls (a case marked control: no Latin version known): FOUND there is a false positive
  controls: out.filter((r) => r.control).map((r) => ({ id: r.id, in_frame: r.in_frame, false_positive: r.found || r.same_multilingual_work })), rows: out };

// ---------- 2. → English ----------
if (CENSUS) {
  const lines = fs.readFileSync(CENSUS, 'utf8').split('\n').filter(Boolean);
  const parseCsv = (l) => { const o = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ',' && !q) { o.push(cur); cur = ''; } else cur += ch; } o.push(cur); return o; };
  const head = parseCsv(lines[0]);
  const rows = lines.slice(1).map((l) => Object.fromEntries(parseCsv(l).map((v, i) => [head[i], v])));
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const eng = {};
  for (const x of rows) {
    if (x.final_verdict !== 'translated' || x.language === 'chinese' || !['N', 'V'].includes(x.origin)) continue;
    const y = Number(x.first_english_year); if (!(y && y <= 1700)) continue;
    const sns = x.ustc_sns.split('|').map(Number).filter(Boolean);
    const ws = sns.map((s) => snWork.get(s)).filter(Boolean);
    const cids = new Set(ws.map((w) => workComp.get(w.i)).filter(Boolean));
    const eRels = [...cids].flatMap((c) => relsByCid.get(c) || []).filter((r) => r.target === 'English');
    const k = `${x.language}:${x.origin}`;
    eng[k] ||= { n: 0, in_frame: 0, found: 0, found_source_is_work_language: 0, missing: [] };
    const b = eng[k]; b.n++;
    if (!ws.length) continue; // the sampled work's editions fall outside the filtered frame (dissertation, periodical, year)
    b.in_frame++;
    if (eRels.length) { b.found++; if (eRels.some((r) => r.source === cap(x.language))) b.found_source_is_work_language++; }
    else if (b.missing.length < 12) b.missing.push({ key: x.key, sn: sns[0], first_english_year: y });
  }
  const tot = (o) => Object.entries(eng).filter(([k]) => k.endsWith(':' + o)).reduce((a, [, b]) => ({ n: a.n + b.n, in_frame: a.in_frame + b.in_frame, found: a.found + b.found, dir: a.dir + b.found_source_is_work_language }), { n: 0, in_frame: 0, found: 0, dir: 0 });
  report.english = { by_language_origin: eng, total_N: tot('N'), total_V: tot('V') };
}
fs.writeFileSync(path.join(DIR, 'recall-report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify({ vernacular_latin: { ...report.vernacular_latin, rows: undefined }, english: report.english && { total_N: report.english.total_N, total_V: report.english.total_V } }, null, 1));
for (const r of out) console.log(`${r.in_frame ? (r.found ? 'FOUND ' : r.same_multilingual_work ? 'DIR?  ' : 'MISS  ') : 'NOFRAME'} ${r.id} src ${r.src_editions}@${r.src_first} lat ${r.latin_editions}@${r.latin_first} ${r.found_as.join('; ')} ${r.wrong_direction ? 'got ' + r.wrong_direction.join('; ') : ''}`);
