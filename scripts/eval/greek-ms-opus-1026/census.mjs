// PRIOR ART: scripts/eval/route-judge-6740/judge.mjs (draw/judge) — census only, its draws are visible print frames
import { MongoClient } from 'mongodb';
import { manuscriptReason } from '../../batch/cli-ocr-lane.mjs';
const c = await MongoClient.connect(process.env.MONGODB_URI); const db = c.db('bookstore');
const q = { $or: [{ language: { $in: ['Greek', 'grc', 'el', 'greek', 'Ancient Greek'] } }, { original_language: { $in: ['Greek', 'grc'] } }], pages_count: { $gt: 0 } };
const books = await db.collection('books').find(q, { projection: { id: 1, title: 1, published: 1, image_source: 1, language: 1, visible: 1, pages_count: 1, pipeline_auto: 1 } }).toArray();
const ms = books.filter(b => manuscriptReason(b) && !/\bC[lg]m\s?\d/.test(b.title || ''));
console.log('greek books', books.length, 'ms', ms.length, 'pages', ms.reduce((a, b) => a + b.pages_count, 0));
const tally = {};
for (const b of ms) { const k = `${b.visible ? 'vis' : 'hid'}|${b.pipeline_auto?.status}|${b.pipeline_auto?.hold?.reason || ''}`; tally[k] = (tally[k] || [0, 0]); tally[k][0]++; tally[k][1] += b.pages_count; }
console.log(Object.entries(tally).sort((a, b) => b[1][1] - a[1][1]).slice(0, 25));
const p = await db.collection('pages').findOne({ book_id: ms.find(b => b.pipeline_auto?.hold?.reason !== 'manifest-only-lazy-pages')?.id });
console.log(JSON.stringify(p, (k, v) => typeof v === 'string' && v.length > 200 ? v.slice(0, 200) : v, 1).slice(0, 2500));
await c.close();
