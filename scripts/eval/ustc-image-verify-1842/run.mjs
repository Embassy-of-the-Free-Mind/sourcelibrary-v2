// PRIOR ART: $JOB_SCRATCH/imgcheck/build.mjs (#1804 third check: one leaf + one record per call, decoys from the
// row's own candidates). Here the read is blind and decoys cost no image call, so decoys also come from
// ustc_editions: other editions of the same work, and other books of the same place and year.
//
// #1842 steps 1-2 driver. Runs scripts/catalog-coverage/ustc-image-check.mjs checkRow() over
//   set=the70  the gate rows judged same_edition with no place and no printer read from the OCR
//   set=pos    positive controls: rows the linker verifies from the OCR (place and printer agree), the cited leaf read blind
// with extra decoy records, and writes <work>/<set>-out.jsonl plus <work>/<set>-key.json (which record is real).
//   node --env-file=/root/sourcelibrary/.env.production.local run.mjs <set> <jfinal.jsonl> <work> <cap> [n_pos] [seed]
import fs from 'node:fs';
import crypto from 'node:crypto';
import { MongoClient } from 'mongodb';
import { newPgClient } from '../../lib/pg-client.mjs';
import { checkRow, makeCaller } from '../../catalog-coverage/ustc-image-check.mjs';
import { foldLetters } from '../../catalog-coverage/ustc-imprint-check.mjs';

const [, , SET, JUDGE, WORK, CAP, NPOS = '30', SEED = 'iv1842'] = process.argv;
const rows = fs.readFileSync(JUDGE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const unread = (r) => r.verdict === 'same_edition' && r.imprint_check?.place === 'not_on_page' && r.imprint_check?.printer === 'not_on_page';
const chosenOf = (r) => (r.candidates ?? []).find((c) => String(c.sn) === String(r.sn));
let set;
if (SET === 'the70') set = rows.filter(unread);
else if (SET === 'pos') {
  const pool = rows.filter((r) => r.verdict === 'same_edition' && r.imprint_check?.place === 'agrees' && r.imprint_check?.printer === 'agrees'
    && Number.isInteger(r.imprint_check?.leaf) && chosenOf(r)?.year === r.year);
  const h = (r) => crypto.createHash('sha256').update(`${SEED}:${r.book_id}`).digest('hex');
  set = pool.sort((a, b) => (h(a) < h(b) ? -1 : 1)).slice(0, +NPOS);
} else throw new Error('set = the70 | pos');

const same = (a, b) => foldLetters(a) === foldLetters(b);
export const kindOf = (c, o) => (o.year === c.year && same(o.place, c.place) && same(o.printer_1, c.printer_1) ? 'lookalike' : 'plain');

const pg = newPgClient(); await pg.connect();
const COLS = 'sn, author_1, title, imprint, place, printer_1, printer_2, year, format, pagination, work_cluster_id';
const key = {}, extras = {};
for (const r of set) {
  const c = chosenOf(r); if (!c) continue;
  const have = new Set((r.candidates ?? []).map((x) => x.sn));
  const ex = [];
  const add = (rs) => { for (const x of rs) if (!have.has(x.sn) && !ex.some((e) => e.sn === x.sn)) ex.push(x); };
  if (c.work_cluster_id) {
    add((await pg.query(`select ${COLS} from ustc_editions where work_cluster_id = $1 and sn <> $2 and (year <> $3 or place is distinct from $4 or printer_1 is distinct from $5) order by abs(year - $3), sn limit 2`, [c.work_cluster_id, c.sn, c.year, c.place, c.printer_1])).rows);
    add((await pg.query(`select ${COLS} from ustc_editions where work_cluster_id = $1 and sn <> $2 and year = $3 and place is not distinct from $4 and printer_1 is not distinct from $5 order by sn limit 1`, [c.work_cluster_id, c.sn, c.year, c.place, c.printer_1])).rows);
  }
  if (c.place && c.year) add((await pg.query(`select ${COLS} from ustc_editions where place = $1 and year = $2 and printer_1 is distinct from $3 and printer_1 is not null order by md5(sn::text || $4) limit 1`, [c.place, c.year, c.printer_1, SEED])).rows);
  extras[r.book_id] = ex.map((x) => ({ ...x, sn: +x.sn, year: +x.year }));
  key[r.book_id] = { sn: c.sn, records: Object.fromEntries([...(r.candidates ?? []), ...extras[r.book_id]].map((o) => [o.sn, o.sn === c.sn ? 'real' : kindOf(c, o)])), from_ustc: extras[r.book_id].map((x) => x.sn) };
}
await pg.end();
fs.writeFileSync(`${WORK}/${SET}-key.json`, JSON.stringify(key));

const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect();
const pagesColl = mc.db('bookstore').collection('pages');
const ask = makeCaller({ work: WORK, cap: +CAP, model: 'sonnet' });
const OUT = `${WORK}/${SET}-out.jsonl`;
const done = new Set(fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).book_id) : []);
const todo = set.filter((r) => !done.has(r.book_id)); let i = 0, stop = null;
console.log(`${SET}: ${todo.length} to run, ${done.size} done; decoys ${Object.values(extras).reduce((a, x) => a + x.length, 0)} from ustc_editions`);
await Promise.all(Array.from({ length: 6 }, async () => {
  while (i < todo.length && !stop) {
    const r = todo[i++];
    try {
      const o = await checkRow(r, { pagesColl, ask, work: WORK, extra: extras[r.book_id] ?? [], knownLeaf: SET === 'pos' ? r.imprint_check.leaf : null });
      fs.appendFileSync(OUT, JSON.stringify(o) + '\n');
      const ic = o.image_check; console.log(r.book_id, ic ? `${ic.place}/${ic.printer}/${ic.year} leaf ${ic.leaf}` : 'none');
    } catch (e) { if (/^(CAP|LIMIT)/.test(e.message)) stop = e.message; else console.log(r.book_id, 'ERR', e.message.slice(0, 160)); }
  }
}));
await mc.close();
console.log(stop ? `STOPPED ${stop}` : 'DONE');
