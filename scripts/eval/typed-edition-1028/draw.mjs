// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs draw (draws from the live router frames, not from the ground-truth-5935
// Kanripo pages, whose windows this run reuses); scripts/eval/ground-truth-5935/kanripo.mjs (its own seeded draw of 1,201 books).
// #1028: writes $JOB_SCRATCH/{zh,tib}/sample.json in judge.mjs shape: 40 seeded Kanripo books (zh-dice cell, paddle>agy-flash-low
// and paddle>opus-correct) and the tibetan-30 folios whose Yigdzin draft is unchanged. Run from the repo root with --env-file.
import { MongoClient } from 'mongodb'; import zlib from 'node:zlib'; import fs from 'node:fs'; import crypto from 'node:crypto';
import { contentHash } from '../../lib/write-provenance.mjs';
const S = process.env.JOB_SCRATCH;
const E = JSON.parse(zlib.gunzipSync(fs.readFileSync('scripts/eval/estimator/router-table/evidence/typed-edition/ground-truth-5935.json.gz')));
const R = new Map(zlib.gunzipSync(fs.readFileSync('scripts/eval/output/ground-truth-5935-2026-10-06.jsonl.gz')).toString().split('\n').filter(Boolean).map(JSON.parse).filter((r) => r.ref === 'kanripo-wyg').map((r) => [r.page_id, r]));
const K = E.filter((e) => e.cell === 'kanripo-dice-lt090|manuscript');
const c = new MongoClient(process.env.MONGODB_URI); await c.connect(); const db = c.db('bookstore');
const ps = new Map((await db.collection('pages').find({ id: { $in: K.map((k) => k.page_id) } }, { projection: { _id: 0, id: 1, page_number: 1, 'ocr.data': 1, 'ocr.source': 1, 'ocr.model': 1, 'ocr.qa_screen': 1 } }).toArray()).map((p) => [p.id, p]));
const pool = K.filter((k) => ps.get(k.page_id)?.ocr?.source === 'paddle');
const key = (b) => crypto.createHash('sha256').update('kanripo-1028:' + b).digest('hex');
pool.sort((a, b) => key(a.book_id).localeCompare(key(b.book_id)));
const pick = pool.slice(0, 40);
const pages = pick.map((k) => { const p = ps.get(k.page_id), r = R.get(k.page_id); return { page_id: k.page_id, book_id: k.book_id, page_number: p.page_number, draft_model: p.ocr.model, draft_sha: contentHash(p.ocr.data).slice(0, 16), qa_dice: p.ocr.qa_screen?.dice, qa_pb: p.ocr.qa_screen?.pb, ref_pb: r.ref_pb, ref_repo: r.ref_repo, leaf: r.leaf, cer_5935: k.cer_fold }; });
const AGY = (m) => ({ by: 'agy', model: m });
const cell = { task: 'ocr', lang: 'Chinese', paired: true, kind: 'router-test', draft_route: 'paddle', routes: ['paddle', 'paddle>agy-flash-low', 'paddle>opus-correct'], correctors: { 'paddle>agy-flash-low': AGY('gemini-3.8-flash-low'), 'paddle>opus-correct': { by: 'opus' } }, kanripo: true,
  frame: { rule: 'ground-truth-5935 Kanripo pages in the zh-paddle-dice-lt090 frame (own #5600 Dice < 0.90, manuscript), one a book, whose stored OCR is still the raw Paddle draft (331 of 368); seeded order sha256("kanripo-1028:"+book_id), first 40', pool: pool.length, of: K.length }, pages };
fs.writeFileSync(`${S}/zh/sample.json`, JSON.stringify({ drawn_at: new Date().toISOString(), n: pages.length, cells: { 'zh-dice': cell } }, null, 1));
// Tibetan: the router's tibetan-30 folios whose stored draft is still the Yigdzin read
const T = JSON.parse(fs.readFileSync('scripts/eval/route-judge-6740/results/tibetan-30-2026-10-27/sample.json'));
const tc = T.cells['tib-kangyur'];
const tp = new Map((await db.collection('pages').find({ id: { $in: tc.pages.map((p) => p.page_id) } }, { projection: { _id: 0, id: 1, 'ocr.data': 1 } }).toArray()).map((p) => [p.id, p]));
tc.pages = tc.pages.filter((p) => contentHash(tp.get(p.page_id).ocr.data).startsWith(p.draft_sha));
tc.planted = []; delete tc.frame.marked_seam;
fs.writeFileSync(`${S}/tib/sample.json`, JSON.stringify({ drawn_at: T.drawn_at, n: tc.pages.length, router_tests: true, cells: { 'tib-kangyur': tc } }, null, 1));
console.log('zh', pages.length, 'books', new Set(pages.map((p) => p.book_id)).size, 'tib', tc.pages.length);
await c.close();
