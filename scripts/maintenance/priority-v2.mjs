#!/usr/bin/env node
// PRIOR ART: src/lib/processing-priority.ts (scoreBookPriority) — the v1 scorer, import time only, on the bot-inflated
// `read_count` (#5048). scripts/maintenance/set-pipeline-priority.mjs — a manual boost for named books, not a ranking.
// scripts/lib/priority-score.mjs — the v2 score itself, which this script computed inline until #1600 moved it there
// so the priority queue's tier 2 reads the same weights.
/**
 * Queue priority v2 (#7502): one value-per-cost score for every book with work left — the REPORT.
 *
 * WHO RUNS IT: a session or a box, read-only. It walks `books` once (projection only) and writes a report:
 *   node --env-file=.env.production.local scripts/maintenance/priority-v2.mjs --out=DIR
 * DIR/priority-v2.json (every scored book, ranked) and DIR/priority-v2.md (top 200 visible, top 50 hidden, the
 * distribution). Nothing is written to Mongo.
 *
 * THE SCORE: scripts/lib/priority-score.mjs (weights, work left, the cross-book context). Here it runs over every book
 * with pages (hidden too), counts work from the stored page counters (workLeft), and is shown on a 0-89 scale (90 and
 * above stays reserved for reader requests and sponsors — translate-batch-chained.mjs REALTIME_PRIORITY_FLOOR). The
 * priority queue (scripts/lib/priority-queue.mjs) orders tier 2 by the same score on translation_state's counters.
 */
import fs from 'node:fs';
import path from 'node:path';
import { MongoClient } from 'mongodb';
import { workLeft, scoreBook, emptyContext, addToContext, SCORE_PROJECTION } from '../lib/priority-score.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const OUT = arg('out');
if (!OUT) { console.error('usage: priority-v2.mjs --out=DIR'); process.exit(2); }
fs.mkdirSync(OUT, { recursive: true });

if (import.meta.url === `file://${process.argv[1]}`) {
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const db = client.db('bookstore');
  const proj = { ...SCORE_PROJECTION, id: 1, title: 1, display_title: 1, language: 1, published: 1, visible: 1, pages_count: 1, pages_blank: 1, pages_ocr: 1, pages_translated: 1, pages_translatable: 1, processing_priority: 1, content_type: 1 };
  const books = [];
  const ctx = emptyContext();
  const cur = db.collection('books').find({ pages_count: { $gt: 0 }, content_type: { $ne: 'artwork' } }, { projection: proj, batchSize: 5000 });
  for await (const b of cur) {
    const w = workLeft(b);
    addToContext(ctx, b, w);
    if (w.left > 0) books.push({ b, w });
  }
  let scored = books.map(({ b, w }) => ({ b, w, ...scoreBook(b, w, ctx) }));

  // THE HEAD, TRIED VS NEVER TRIED. A page with an `ocr` object but no text was read and failed (refused, cut,
  // looped): it is the refused-pages fallback lane's work (ocr-routing-table.json `refused-pages`), not the bulk
  // lanes'. The flags (ocr.fail_blocked, ocr.recitation_blocked) miss most of them (`ocr: {}` carries none), and a
  // corpus-wide scan of `pages` exceeds 5 minutes, so only the head is checked, book by book on the book_id index.
  scored.sort((a, b) => b.raw - a.raw);
  const HEAD = Number(arg('head') || 5000);
  for (const s of scored.slice(0, HEAD)) {
    const unread = await db.collection('pages').find(
      { book_id: String(s.b.id || s.b._id), page_number: { $gt: 0 }, 'ocr.data': { $in: [null, ''] } },
      { projection: { _id: 0, ocr: 1 } },
    ).toArray();
    const failed = unread.filter((p) => p.ocr && typeof p.ocr === 'object').length;
    if (!failed) continue;
    const w = { ...s.w, ocrLeft: Math.max(0, s.w.ocrLeft - failed) };
    w.left = w.ocrLeft + w.trLeft;
    Object.assign(s, scoreBook(s.b, w, ctx));
    s.parts.failed = failed;
    s.fallbackOnly = w.left === 0;
  }
  await client.close();
  scored = scored.filter((s) => !s.fallbackOnly);
  const fallback = books.length - scored.length;
  const max = scored.reduce((m, s) => Math.max(m, s.raw), 0);
  for (const s of scored) s.score = Math.round(Math.min(89, (s.raw / max) * 89) * 10) / 10;
  scored.sort((a, b) => b.score - a.score);

  const row = (s, i) => `| ${i + 1} | ${s.score} | ${s.b.processing_priority ?? '—'} | [${(s.b.display_title || s.b.title || '').slice(0, 60).replace(/\|/g, '/')}](https://sourcelibrary.org/book/${s.b.id || s.b._id}) | ${(s.b.author || '').slice(0, 25).replace(/\|/g, '/')} | ${s.b.language || ''} | ${s.parts.left} | ${s.b.human_read_count || 0} | ${s.parts.inCollection ? 'yes' : ''} | ${s.parts.ft ? 'yes' : ''} | ${s.parts.dup < 1 ? 'dup' : ''} | ${(s.parts.shelves || []).join(', ')} |`;
  const head = '| # | v2 | today | book | author | language | pages left | visits | collection | first tr. | edition | shelf |\n|---|---|---|---|---|---|---|---|---|---|---|---|';
  const vis = scored.filter((s) => s.b.visible === true);
  const hid = scored.filter((s) => s.b.visible !== true);
  const band = (arr) => { const c = {}; for (const s of arr) { const k = s.score >= 60 ? '60-89' : s.score >= 40 ? '40-59' : s.score >= 20 ? '20-39' : s.score >= 10 ? '10-19' : '<10'; c[k] = c[k] || { books: 0, left: 0 }; c[k].books++; c[k].left += s.parts.left; } return c; };
  const top1k = vis.slice(0, 1000);
  const sum = (arr, f) => arr.reduce((a, s) => a + f(s), 0);
  const md = [
    `# Queue priority v2, dry run (#7502), ${new Date().toISOString().slice(0, 10)}`,
    '',
    `Books with work left: ${scored.length.toLocaleString()} (visible ${vis.length.toLocaleString()}, hidden ${hid.length.toLocaleString()}). Pages of work left: visible ${sum(vis, (s) => s.parts.left).toLocaleString()}, hidden ${sum(hid, (s) => s.parts.left).toLocaleString()}. Nothing written.`,
    '',
    `Head check (top ${HEAD.toLocaleString()} by score): ${fallback.toLocaleString()} books have only tried-and-failed pages left and leave this list for the refused-pages fallback lane; ${scored.filter((s) => s.parts.failed).length.toLocaleString()} more had failed pages taken out of their work left. Below the head, failed pages are still counted as work.`,
    '',
    `Visible top 1,000: ${sum(top1k, (s) => s.parts.left).toLocaleString()} pages of work; ${top1k.filter((s) => s.b.human_read_count).length} have reader visits, ${top1k.filter((s) => s.parts.inCollection).length} are in a collection, ${top1k.filter((s) => s.parts.ft).length} have no English translation anywhere, ${top1k.filter((s) => s.b.processing_priority == null).length} have no priority today.`,
    '',
    '## Distribution (visible)', '', '| band | books | pages left |', '|---|---|---|',
    ...Object.entries(band(vis)).sort().reverse().map(([k, v]) => `| ${k} | ${v.books.toLocaleString()} | ${v.left.toLocaleString()} |`),
    '', '## Top 200 visible', '', head, ...vis.slice(0, 200).map(row),
    '', '## Top 50 hidden', '', head, ...hid.slice(0, 50).map(row), '',
  ].join('\n');
  fs.writeFileSync(path.join(OUT, 'priority-v2.md'), md);
  fs.writeFileSync(path.join(OUT, 'priority-v2.json'), JSON.stringify(scored.map((s) => ({ id: String(s.b.id || s.b._id), visible: s.b.visible === true, score: s.score, today: s.b.processing_priority ?? null, ...s.parts })), null, 0));
  console.log(`scored ${scored.length} books (visible ${vis.length}); report ${path.join(OUT, 'priority-v2.md')}`);
}
