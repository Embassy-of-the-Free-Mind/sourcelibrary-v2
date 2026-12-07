// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs packet() — same files (packet.json, key.json) and item shape, so its
// `judge` and paired-arm.mjs `check`/`score` run unchanged; its packet() builds only its named cells from stored text,
// and this run's one arm is a fresh claude-ocr.mjs read dir.
// Blind packet for the 30-page Opus read of held Greek manuscripts (#1026).
//   node scripts/eval/greek-ms-opus-1026/packet.mjs --reads=DIR --out=DIR
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const READS = arg('reads'), OUT = arg('out');
const SEED = 'greek-ms-opus-test-1026';
const ROUTE = 'opus-img@1';
const h = (s) => crypto.createHash('sha256').update(SEED + s).digest('hex');
const strata = JSON.parse(fs.readFileSync(path.join(OUT, 'strata.json'), 'utf8'));   // {page_id: stratum}
const reads = fs.readdirSync(READS).filter((f) => f.endsWith('.meta.json')).map((f) => JSON.parse(fs.readFileSync(path.join(READS, f), 'utf8')))
  .filter((m) => m.exit === 0).map((m) => ({ ...m, text: fs.readFileSync(path.join(READS, `${m.page_id}.txt`), 'utf8') }))
  .sort((a, b) => h(a.page_id).localeCompare(h(b.page_id)));
const items = [], key = [];
const add = (kind, img, txt, extra = {}) => {
  const id = `g${h(`${kind}:${img.page_id}:${txt.page_id}`).slice(0, 12)}`;
  items.push({ id, task: 'ocr', lang: 'Greek', image_url: img.image_url, text: txt.text });
  key.push({ id: `k${h(`key:${id}`).slice(0, 10)}`, judged_as: id, cell: 'greek-ms-held', route: ROUTE, kind, page_id: img.page_id, book_id: img.book_id, page_number: img.page_number, stratum: strata[img.page_id], ...extra });
};
for (const r of reads) add('item', r, r);
// 5 wrong-page controls: page i's image with the read of page i+15 (another book, hash order).
for (let i = 0; i < 5; i++) { const a = reads[i], b = reads[(i + 15) % reads.length]; add('wrong_page', a, b, { other: b.page_id }); }
// 5 repeats: the same image and read judged again under a new id.
for (let i = 5; i < 10; i++) { const r = reads[i];
  const id = `g${h(`repeat:${r.page_id}`).slice(0, 12)}`;
  items.push({ id, task: 'ocr', lang: 'Greek', image_url: r.image_url, text: r.text });
  key.push({ id: `k${h(`key:${id}`).slice(0, 10)}`, judged_as: id, cell: 'greek-ms-held', route: ROUTE, kind: 'repeat', page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, stratum: strata[r.page_id], repeat_of: items.find((x) => x.text === r.text && x.id !== id).id });
}
const order = items.map((it) => [h(`order:${it.id}`), it]).sort((a, b) => a[0].localeCompare(b[0])).map(([, it]) => it);
fs.writeFileSync(path.join(OUT, 'packet.json'), JSON.stringify({ items: order }, null, 1));
fs.writeFileSync(path.join(OUT, 'key.json'), JSON.stringify(key, null, 1));
console.log(`packet ${items.length} items: ${reads.length} reads, 5 wrong_page, 5 repeat`);
