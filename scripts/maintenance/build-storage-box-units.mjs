#!/usr/bin/env node
/**
 * Build the folder list (--units-file) for Storage Box `sl-masters-2` (v3 #1818): the hidden books'
 * images the first box `sl-masters-1` (#1614) does not take. Read-only: Mongo `books`, the e2 ledger,
 * box 1's ledger, and an R2 folder inventory written by
 * `npx tsx scripts/audit/r2-masters-inventory.ts list --tops archived/,pages/,books/ --out <dir>`.
 *
 * PRIOR ART: scripts/audit/r2-masters-inventory.ts `report` classifies the same folders by book state
 *   and e2 coverage but writes totals, not a unit list; the 12-03 measurement's join (job
 *   r2-masters-measure-1613, q6.mts, job scratch) is the rule this file repeats, so its totals
 *   reproduce (11.304 TB on the 12-03 inventory). scripts/lib/e2-copy-plan.mjs decides e2's own
 *   groups against Mongo and is not used: box 2's set is defined by what e2 and box 1 do NOT hold.
 *
 * USAGE (on main)
 *   node scripts/maintenance/build-storage-box-units.mjs <folders.jsonl.gz> <units.jsonl> [<summary.json>]
 *
 * THE SET
 *   hidden-r2only  folders of hidden (not visible:true), non-BPH books with no e2 copy of today's bytes:
 *                  archived/<id>/ not in e2 or changed since, books/<id>/, and pages/<id>/ unless the
 *                  same book has an archived/ master for at least 90% of its display keys (those pages/
 *                  are derived and are left out).
 *   hidden-e2      hidden non-BPH folders e2 holds with today's bytes, with e2's fingerprint, in REVERSE
 *                  e2-ledger order. Box 1 walks them forward to its 20.0 TB stop; the copier's
 *                  --skip-done-in <box 1 ledger> skips what box 1 has done.
 *   File order: hidden-r2only archived/, books/, pages/, then hidden-e2.
 */
import { createReadStream, readFileSync, writeFileSync } from 'fs';
import { createGunzip } from 'zlib';
import { createInterface } from 'readline';
import { MongoClient } from 'mongodb';
import { readEnvFile } from '../lib/object-copy-helpers.mjs';

const [INV, OUT, SUMMARY] = process.argv.slice(2);
if (!INV || !OUT) { console.error('usage: build-storage-box-units.mjs <folders.jsonl.gz> <units.jsonl> [summary.json]'); process.exit(2); }
const E2 = process.env.E2_LEDGER || '/mnt/HC_Volume_105839809/jobs/e2-copy-163/ledger.jsonl';
const BOX1 = process.env.BOX1_LEDGER || '/mnt/HC_Volume_105839809/jobs/masters-box-1614/ledger.jsonl';
const env = readEnvFile(process.env.SL_ENV_FILE || '/root/sourcelibrary/.env.production.local');

// book state, by id OR _id (16K books have a re-minted _id); live wins over anything
const st = new Map();
const mc = new MongoClient(env.MONGODB_URI); await mc.connect();
for await (const b of mc.db('bookstore').collection('books').find({}, { projection: { id: 1, visible: 1, pages_count: 1, 'image_source.provider': 1 } }).batchSize(1000)) {
  const s = b.visible === true ? ((b.pages_count || 0) > 0 ? 'live' : 'visible-no-pages') : 'hidden';
  const v = s + (b.image_source?.provider === 'bph' ? '+bph' : '');
  for (const k of [b.id, b._id]) if (k) { const key = String(k); const prev = st.get(key); if (!prev || (!prev.startsWith('live') && s === 'live')) st.set(key, v); }
}
await mc.close();

// e2 ledger: last line per unit; ledger order of each unit's last line
const e2 = new Map();
for (const l of readFileSync(E2, 'utf8').split('\n')) { if (!l.trim()) continue; let e; try { e = JSON.parse(l); } catch { continue; } if (e.unit) { e2.delete(e.unit); e2.set(e.unit, e); } }

const F = new Map();
const rl = createInterface({ input: createReadStream(INV).pipe(createGunzip()) });
for await (const l of rl) { if (!l.trim()) continue; const r = JSON.parse(l); if (r.f) F.set(r.p + r.f + '/', r); }

const T = {}; const bump = (k, n, b) => { const x = (T[k] ||= [0, 0, 0]); x[0]++; x[1] += n; x[2] += b; };
const r2only = { 'archived/': [], 'books/': [], 'pages/': [] };
const e2set = new Set();
for (const [unit, r] of F) {
  if (!['archived/', 'pages/', 'books/'].includes(r.p)) continue;
  const s = st.get(r.f) || 'no-record';
  if (s !== 'hidden') { bump(`skip ${r.p} ${s}`, r.n, r.b); continue; }
  const e = e2.get(unit);
  const e2same = e?.status === 'done' && e.objects === r.n && e.bytes === r.b;
  if (e2same) { e2set.add(unit); bump(`hidden-e2 ${r.p}`, r.n, r.b); continue; }
  if (r.p === 'pages/') {
    const a = F.get('archived/' + r.f + '/'); const dk = r.r['display-key']?.[0] || 0; const am = a?.r?.master?.[0] || 0;
    if (dk && am >= dk * 0.9) { bump('skip pages/ hidden display-with-archived-master (derived)', r.n, r.b); continue; }
    bump(`hidden-r2only pages/ ${!dk ? 'no-display' : am ? 'partial-master' : 'no-master'}`, r.n, r.b);
  } else bump(`hidden-r2only ${r.p}${e ? ` e2-${e.status === 'done' ? 'changed' : e.status}` : ' not-in-e2'}`, r.n, r.b);
  r2only[r.p].push({ group: 'hidden-r2only', unit, objects: r.n, bytes: r.b });
}
// hidden-e2 in REVERSE e2-ledger order, with e2's fingerprint
const e2units = [...e2.keys()].filter((u) => e2set.has(u)).reverse()
  .map((u) => { const e = e2.get(u); return { group: 'hidden-e2', unit: u, fingerprint: e.fingerprint, objects: e.objects, bytes: e.bytes }; });

// box 1: what it holds now, and a replay of its order to its 20.0 TB stop
const b1 = new Map();
for (const l of readFileSync(BOX1, 'utf8').split('\n')) { if (!l.trim()) continue; let e; try { e = JSON.parse(l); } catch { continue; } if (e.status === 'done') b1.set(e.unit, e); }
let held = 0; for (const e of b1.values()) held += e.bytes || 0;
let sim = held; let simHidden = 0, simHiddenN = 0;
for (const g of ['bph', 'visible-masters', 'hidden']) for (const [u, e] of e2) {
  if (e.group !== g || e.status !== 'done' || b1.has(u)) continue;
  if (sim >= 20e12) break; sim += e.bytes; if (e2set.has(u)) { simHidden += e.bytes; simHiddenN++; }
}
let b1HiddenNow = 0; for (const u of e2set) if (b1.has(u)) b1HiddenNow += b1.get(u).bytes;

const units = [...r2only['archived/'], ...r2only['books/'], ...r2only['pages/'], ...e2units];
writeFileSync(OUT, units.map((u) => JSON.stringify(u)).join('\n') + '\n');
const sum = (xs) => xs.reduce((a, u) => a + u.bytes, 0);
const tb = (b) => +(b / 1e12).toFixed(3);
const out = {
  at: new Date().toISOString(), inventory: INV, units: units.length,
  r2only: { folders: units.length - e2units.length, tb: tb(sum(units) - sum(e2units)) },
  hidden_e2: { folders: e2units.length, tb: tb(sum(e2units)), box1_done_now_tb: tb(b1HiddenNow), box1_will_take_more_tb_replay: tb(simHidden), box1_will_take_more_folders: simHiddenN },
  box2_expected_tb: tb(sum(units) - sum(e2units) + sum(e2units) - b1HiddenNow - simHidden),
  classes: Object.fromEntries(Object.entries(T).sort().map(([k, [f, n, b]]) => [k, { folders: f, objects: n, tb: tb(b) }])),
};
if (SUMMARY) writeFileSync(SUMMARY, JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
