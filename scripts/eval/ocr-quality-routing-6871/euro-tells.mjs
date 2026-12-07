#!/usr/bin/env node
// PRIOR ART: scripts/batch/cli-ocr.mjs apply's own guards ("letters outside the book's scripts", the #8296 marker
// refusal) run at WRITE time on the reply. This counts, read-only, what is in the STORED text of the pages three live
// lanes wrote: pipeline markers and CJK characters in Latin-script books. Both turned up in pages the judge rejected
// (euro-edit-size-live.json). Counts and page ids only; no write.
/** node --env-file=<env> euro-tells.mjs <judge DIR> <out.json> */
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(`${process.env.SL_ROOT || process.cwd()}/package.json`);
const { MongoClient } = require('mongodb');
const [, , DIR, OUT] = process.argv;
const LANES = ['euro-es19-6871', 'euro-fr19-6871', 'jcb-campaign-8049'];
const led = [];
for (const lane of LANES) for (const l of fs.readFileSync(`/root/jobs/${lane}/armc-ledger.jsonl`, 'utf8').split('\n')) { if (!l) continue; const r = JSON.parse(l); if (r.outcome === 'written') led.push({ page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, lane }); }
const laneOf = new Map(led.map((r) => [r.page_id, r]));
const c = await MongoClient.connect(process.env.MONGODB_URI); const db = c.db('bookstore');
const MARK = /<<<\s*(BEGIN|END)\s*>>>|^\s*UNCHANGED\s*$/m, CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u, CYR = /[\p{Script=Cyrillic}\p{Script=Arabic}\p{Script=Devanagari}\p{Script=Thai}]/u;
const hits = { marker: [], cjk: [], other_script: [] }; const n = {}; const ids = [...laneOf.keys()];
for (let i = 0; i < ids.length; i += 500) for await (const p of db.collection('pages').find({ id: { $in: ids.slice(i, i + 500) } }, { projection: { id: 1, 'ocr.data': 1, 'ocr.pipeline': 1 } }).batchSize(1000)) {
  const r = laneOf.get(p.id); if (!/gpu-agy/.test(p.ocr?.pipeline || '')) continue;
  n[r.lane] = (n[r.lane] || 0) + 1; const t = p.ocr?.data || '';
  if (MARK.test(t)) hits.marker.push(r);
  const body = t.replace(/<image-desc>[\s\S]*?<\/image-desc>/g, '');
  const m = body.match(CJK); if (m) hits.cjk.push({ ...r, sample: body.slice(Math.max(0, m.index - 20), m.index + 12).replace(/\n/g, ' ') });
  if (CYR.test(body)) hits.other_script.push(r);
}
const judged = new Map(JSON.parse(fs.readFileSync(`${DIR}/key.json`, 'utf8')).filter((k) => k.kind === 'item').map((k) => [k.page_id, k.judged_as]));
const V = new Map(fs.readFileSync(`${DIR}/verdicts-opus.jsonl`, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.verdict).map((r) => [r.id, r.verdict.accept]));
const sum = (a) => ({ pages: a.length, books: new Set(a.map((r) => r.book_id)).size, by_lane: a.reduce((m, r) => { m[r.lane] = (m[r.lane] || 0) + 1; return m; }, {}),
  judged_here: a.filter((r) => judged.has(r.page_id)).length, of_those_rejected: a.filter((r) => judged.has(r.page_id) && V.get(judged.get(r.page_id)) === false).length });
const out = { pages_checked: n, marker: sum(hits.marker), cjk_in_latin_script_text: sum(hits.cjk), other_script: sum(hits.other_script), marker_pages: hits.marker, cjk_pages: hits.cjk };
fs.writeFileSync(OUT, JSON.stringify(out, null, 1));
console.log(JSON.stringify({ ...out, marker_pages: hits.marker.length, cjk_pages: hits.cjk.slice(0, 12) }, null, 1));
await c.close();
