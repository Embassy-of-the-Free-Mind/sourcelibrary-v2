#!/usr/bin/env node
/**
 * Phase 12 — the Latin priority list (#1659): every Latin WORK we hold a scan of
 * and cannot yet read in English, one row per work, from the phase-11 graph.
 *
 * PRIOR ART: scripts/lib/priority-queue.mjs — ranks BOOKS for the lanes (Derek's
 *   tiers, visible only); it has no work unit and no catalogue, and this list is an
 *   input it may read later, not a change to its order (#1600 owns it).
 *   09-scan-coverage.mjs --lang writes scan-queue-<lang>.jsonl — works we do NOT hold
 *   (scanned elsewhere, no SL book); this is the other side, works we DO hold.
 *   10-sl-coverage.mjs — cluster unit, report only, no per-work list.
 *
 * A work is READABLE if any of its books is (translation_state rung readable or
 * complete; translation-state.md `readable_in_english`). Books without a stamped
 * translation_state fall back to phase 11's rule (pages_translated ≥ 0.9 ·
 * (pages_count − pages_blank)). Every other work with ≥1 SL book is a row.
 *
 * Best scan, in order: visible; servable (no hold, or a hold the first-read lanes
 * serve: hold-reasons.mjs FIRST_READ_HOLDS); most pages already in English; most
 * translatable pages. pages_owed = translatable − translated of that book.
 *
 * Read-only. Reads scripts/output/work-graph.jsonl + work-graph-sl-links.jsonl
 * (phase 11, Latin) and Mongo books. Writes scripts/output/latin-priority-list.jsonl
 * and latin-priority-summary.json.
 *
 * Usage: node --env-file=.env.production.local scripts/translation-layer/12-latin-priority.mjs
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { MongoClient } from 'mongodb';
import { FIRST_READ_HOLDS } from '../lib/hold-reasons.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dir, '../../scripts/output');
const readJsonl = (p) => fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
const SERVED_HOLDS = new Set(FIRST_READ_HOLDS);

function bookState(b) {
  const ts = b.translation_state;
  const translatable = ts?.translatable ?? Math.max(0, (b.pages_count || 0) - (b.pages_blank || 0));
  const translated = ts?.translated ?? (b.pages_translated || 0);
  const readable = ts?.rung ? ['readable', 'complete'].includes(ts.rung) : translated >= 0.9 * Math.max(1, translatable);
  return { translatable, translated, owed: Math.max(0, translatable - translated), readable, rung: ts?.rung || null };
}

async function main() {
  const works = readJsonl(path.join(OUT, 'work-graph.jsonl')).filter((w) => w.sl_books?.length);
  const links = new Map(readJsonl(path.join(OUT, 'work-graph-sl-links.jsonl')).map((r) => [String(r.book_id), r]));
  const ids = [...new Set(works.flatMap((w) => w.sl_books.map(String)))];
  console.log(`${works.length} works hold ${ids.length} SL books`);

  const c = new MongoClient(process.env.MONGODB_URI);
  await c.connect();
  const books = new Map();
  for (let i = 0; i < ids.length; i += 5000) {
    const rows = await c.db('bookstore').collection('books').find({ id: { $in: ids.slice(i, i + 5000) } }, {
      projection: { id: 1, title: 1, author: 1, year: 1, visible: 1, hidden_reason: 1, 'pipeline_auto.hold.reason': 1,
        translation_state: 1, pages_count: 1, pages_blank: 1, pages_translated: 1 },
    }).toArray();
    for (const b of rows) books.set(String(b.id), b);
  }
  await c.close();
  console.log(`  ${books.size} books read`);

  const rows = [];
  let readableWorks = 0, missing = 0;
  const flip = { readable_by_rung_not_phase11: 0, readable_by_phase11_not_rung: 0 };
  for (const w of works) {
    const bs = w.sl_books.map((id) => books.get(String(id))).filter(Boolean);
    missing += w.sl_books.length - bs.length;
    if (!bs.length) continue;
    const st = bs.map((b) => ({ b, s: bookState(b), hold: b.pipeline_auto?.hold?.reason || null }));
    const isReadable = st.some((x) => x.s.readable);
    if (isReadable && w.sl !== 'readable') flip.readable_by_rung_not_phase11++;
    if (!isReadable && w.sl === 'readable') flip.readable_by_phase11_not_rung++;
    if (isReadable) { readableWorks++; continue; }
    const servable = (x) => !x.hold || SERVED_HOLDS.has(x.hold);
    st.sort((a, z) => (z.b.visible === true) - (a.b.visible === true) || servable(z) - servable(a)
      || z.s.translated - a.s.translated || z.s.translatable - a.s.translatable || String(a.b.id).localeCompare(String(z.b.id)));
    const best = st[0];
    const link = links.get(String(best.b.id)) || {};
    const bookYears = bs.map((b) => Number(b.year)).filter((y) => y > 0 && y < 2100);
    const first = w.year_min ?? (bookYears.length ? Math.min(...bookYears) : null);
    rows.push({
      work: w.work,
      title: (w.title || best.b.title || '').slice(0, 160),
      author: w.author || best.b.author || null,
      book_id: best.b.id,
      books_held: bs.length,
      pages_owed: best.s.owed,
      pages_translated: best.s.translated,
      translatable: best.s.translatable,
      rung: best.s.rung,
      visibility: best.b.visible === true ? 'visible' : 'hidden',
      hold_reason: best.hold,
      hold_served_by_first_read: best.hold ? SERVED_HOLDS.has(best.hold) : null,
      hidden_reason: best.b.visible === true ? null : (best.b.hidden_reason || null),
      first_printed: first,
      first_printed_source: w.year_min != null ? 'ustc' : first != null ? 'our_scan' : null,
      century: first ? `${Math.floor(first / 100) * 100}s` : null, // 1500s = 1500-1599, as in phase 11's report
      english_catalogued: !!w.ext,
      ustc_editions: w.ustc_sns?.length || 0,
      ustc_sn: link.sn ?? null,
      match: link.method || null,
      match_score: link.score ?? null,
    });
  }
  rows.sort((a, z) => (a.first_printed ?? 9999) - (z.first_printed ?? 9999) || String(a.work).localeCompare(String(z.work)));

  const tally = (f) => rows.reduce((m, r) => { const k = f(r); m[k] = (m[k] || 0) + 1; return m; }, {});
  const state = (r) => r.visibility === 'hidden' ? 'hidden' : r.hold_reason && !r.hold_served_by_first_read ? 'visible, held' : 'visible, servable';
  const summary = {
    generated: new Date().toISOString().slice(0, 10), issue: '#1659',
    works_held: works.length, works_readable: readableWorks, works_not_readable: rows.length, books_missing_from_mongo: missing,
    readable_rule_differences_vs_phase11: flip,
    by_century: tally((r) => r.century || 'unknown'),
    by_state: tally(state),
    by_century_and_state: tally((r) => `${r.century || 'unknown'} | ${state(r)}`),
    by_hold: tally((r) => r.hold_reason || '(none)'),
    by_catalogue: { ustc_matched: rows.filter((r) => r.ustc_editions > 0).length, sl_only: rows.filter((r) => !r.ustc_editions).length },
    english_catalogued_elsewhere: rows.filter((r) => r.english_catalogued).length,
    by_match: tally((r) => r.match || 'none'),
    pages_owed: { total: rows.reduce((s, r) => s + r.pages_owed, 0), visible_servable: rows.filter((r) => state(r) === 'visible, servable').reduce((s, r) => s + r.pages_owed, 0) },
    partially_translated: rows.filter((r) => r.pages_translated > 0).length,
  };
  fs.writeFileSync(path.join(OUT, 'latin-priority-list.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  fs.writeFileSync(path.join(OUT, 'latin-priority-summary.json'), JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
