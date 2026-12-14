#!/usr/bin/env node
// Step 2b of #2111: for sampled records judged A (English translation of a pre-1800 work; the Bible excluded), find
// (1) k = how many English printed editions of the same work matched the signal in the record's decade, the record's
// inclusion weight (a work with k editions is k times as likely to be drawn; 1/k turns the edition sample into a
// work sample); (1b) d = the same in the record's own year, the stand-in for "records of this edition": hand-press
// books carry many WorldCat records per edition (library copies, microfilm; the 1580s have 10,996 signal records), so
// 1/d turns records into editions; and (2) the earliest English records of the work in WorldCat (date ascending, 10 shown), for a judge
// to pick the first that really is an English translation of that work.
// PRIOR ART: worldcat-check.mjs (#954) builds author+title queries per work the same way (AND-joined tokens; a quoted
// full name finds far less). Input: classifier output rows {id, t, q:{au, ti[]}} joined to the sample by slot.
// At most --cap A records per decade (seeded), to stay inside the call budget. Output --out <jsonl>, resumable by id.
import fs from 'node:fs';
import { brief, calls } from './wc.mjs';
import { makeRng } from '../../eval/lib/paired-stats.mjs';
const arg = (k, d) => (process.argv.includes(`--${k}`) ? process.argv[process.argv.indexOf(`--${k}`) + 1] : d);
const SIGNAL = 'kw:translated';
const out = arg('out'), cap = Number(arg('cap', 15));
const cls = arg('cls').split(',').flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const sample = new Map(fs.readFileSync(arg('sample'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.slot, r]));
const done = new Set(fs.existsSync(out) ? fs.readFileSync(out, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id) : []);
const clean = (s) => String(s || '').replace(/["():;,.?!\[\]'’]/g, ' ').replace(/\s+/g, ' ').trim();
const tok = (s) => (s.includes(' ') ? `"${s}"` : s);
export function workQuery(q) {
  const parts = [];
  if (q?.au) parts.push(...clean(q.au).split(' ').filter((t) => t.length > 2).slice(0, 2).map((t) => `au:${t}`));
  for (const t of (q?.ti || []).slice(0, 2)) if (clean(t)) parts.push(`ti:${tok(clean(t))}`);
  return parts.length ? parts.join(' AND ') : null;
}
const byDecade = new Map();
for (const c of cls) {
  if (c.t !== 'A' || c.lang === 'bible' || !c.q) continue;
  const d = Number(String(c.id).split('|')[0]); (byDecade.get(d) || byDecade.set(d, []).get(d)).push(c);
}
for (const [d, rows] of [...byDecade].sort((a, b) => a[0] - b[0])) {
  const rnd = makeRng(2111 + d); const order = rows.map((r) => [rnd(), r]).sort((a, b) => a[0] - b[0]).map((x) => x[1]).slice(0, cap);
  for (const c of order) {
    if (done.has(c.id)) continue;
    const s = sample.get(c.id); const rec = s?.records?.[0];
    const q = workQuery(c.q);
    const row = { id: c.id, decade: d, q, rec_oclc: rec?.oclc, rec_date: rec?.date, rec_title: rec?.title, work: c.work };
    if (q) {
      const kr = await brief({ q: `${q} AND ${SIGNAL}`, inLanguage: 'eng', itemSubType: 'book-printbook', datePublished: `${d}-${d + 9}`, limit: 1 });
      row.k = kr.numberOfRecords ?? null;
      const y = Number(String(rec?.date || '').match(/1[4-9]\d\d|20[0-2]\d/)?.[0]);
      if (y >= d && y <= d + 9) { row.year = y; row.d = (await brief({ q: `${q} AND ${SIGNAL}`, inLanguage: 'eng', itemSubType: 'book-printbook', datePublished: `${y}-${y}`, limit: 1 })).numberOfRecords ?? null; }
      const er = await brief({ q, inLanguage: 'eng', orderBy: 'publicationDateAsc', limit: 10 });
      row.status = er.status; row.total = er.numberOfRecords ?? null;
      row.earliest = (er.briefRecords || []).map((b) => ({ oclc: b.oclcNumber, date: b.date, creator: b.creator, title: String(b.title || '').slice(0, 160), lang: b.language }));
    }
    fs.appendFileSync(out, JSON.stringify(row) + '\n');
  }
  console.log(d, 'calls', calls);
}
