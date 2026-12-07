#!/usr/bin/env node
/**
 * v3 #1859: what each judge arm would have shown a READER, after the same rule and screens the #1804 pass used.
 *
 *   node --env-file=<checkout>/.env.production.local scope.mjs --gate <gate dir> --arm stored=<jfinal-o2.jsonl> \
 *     --arm haiku=<h452.jsonl> --arm sonnet2=<s100.jsonl> --out <scope.json>
 *
 * Per row and arm: same_edition → candidate present, USTC year within ±1 → twinOf (plus the 5 twins the gate's
 * by-eye read found, jfinal-o2 `twin_by`, applied to whichever arm picks a member of the pair) → expectedScope().
 * Then the screens, in the pass's order, against CURRENT Mongo state:
 *   1. hold screen (full/screen.mjs): a pipeline hold whose reason questions page text;
 *   2. OCR-read holds (full/vis2/dropholds.mjs, reader v6 ask);
 *   3. #1858 show-through (full/vis2/showthrough.mjs broad tell on the cited leaf's <warning>/<meta>, then
 *      showthrough-narrow.py: only a blank leaf, the verso of the title, or text that IS the mirror is dropped).
 * A screened row shows the reader nothing. Reads only.
 *
 * PRIOR ART: h.mjs scope() (#1804 haiku test) — no screens and no eye-twins; the screens are the pass's own
 * scripts (R2 jobs/ustc-edition-pass-1804/haiku-gate/gate-inputs-20261204.tgz), copied here verbatim in logic.
 */
import fs from 'node:fs';
import { MongoClient } from 'mongodb';
import { expectedScope, twinOf } from '../../catalog-coverage/ustc-imprint-check.mjs';

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : null; };
const arms = []; argv.forEach((a, i) => { if (a === '--arm') { const [name, f] = argv[i + 1].split('='); arms.push({ name, f }); } });
const rl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const GATE = arg('gate');

// The gate's by-eye twins: book → set of sns that several-fit the same page.
const eyeTwins = new Map();
for (const r of rl(`${GATE}/jfinal-o2.jsonl`)) if (r.imprint_check?.twin_by) eyeTwins.set(r.book_id, new Set([String(r.sn), String(r.imprint_check.twin_sn)]));

const BAD = /wrong-leaf|shift|invented|contain|recitation|unsettled|broken-text|misaligned|orphan|offset/i;          // screen.mjs
const OCR_HOLD = /ocr-flash-cli-7075|ocr-rashi-type-garble-6056|magic-kb-cli-reads|served-audit-6691/;                  // dropholds.mjs (v6)
const TELL = /mirror|offset|bleed|show[- ]?through|ghost|revers|set-off|transparen/i;                                    // showthrough.mjs
const NARROW = /(page|leaf) is (physically |otherwise )?blank|this page is blank|blank verso|verso (side )?of (a |the )?title|text (on this page|visible[^.]{0,30}) is (a )?mirror|(text|blocks of text)[^.]{0,40}are mirrored|consists (almost )?entirely of mirror|printed in (a )?(reverse|mirror)|mirror-reversed|known bibliographic|compared with known|transcribed (from|based on) (the )?(show|bleed|ghost|mirror)/i; // showthrough-narrow.py

const data = arms.map((a) => ({ ...a, rows: new Map(rl(a.f).map((r) => [r.book_id, r])) }));
const ids = [...new Set(data.flatMap((a) => [...a.rows.keys()]))];
const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect(); const db = mc.db('bookstore');
const hold = new Map();
for await (const x of db.collection('books').find({ id: { $in: ids } }, { projection: { id: 1, 'pipeline_auto.hold.reason': 1 } }).batchSize(1000)) hold.set(x.id, x.pipeline_auto?.hold?.reason ?? null);
const leafCache = new Map();
async function tellOf(book, leaf) {
  const k = `${book}:${leaf}`; if (leafCache.has(k)) return leafCache.get(k);
  const p = await db.collection('pages').findOne({ book_id: book, page_number: leaf }, { projection: { 'ocr.data': 1 } });
  const t = String(p?.ocr?.data ?? ''); const blocks = [...t.matchAll(/<(warning|meta)>([\s\S]*?)<\/\1>/gi)].map((m) => m[2]).join(' | ');
  const m = blocks.match(TELL); const snip = m ? blocks.slice(Math.max(0, m.index - 60), m.index + 60).replace(/\s+/g, ' ') : null;
  const res = { broad: !!m, narrow: !!(snip && NARROW.test('showthrough:' + snip)), snip };
  leafCache.set(k, res); return res;
}

export async function scopeOf(r) {
  if (!r) return { scope: 'absent' };
  const base = { verdict: r.verdict, sn: r.sn ?? null };
  if (r.verdict !== 'same_edition') return { ...base, scope: 'none' };
  const c = (r.candidates ?? []).find((x) => String(x.sn) === String(r.sn));
  if (!c) return { ...base, scope: 'none', why: 'sn not a candidate' };
  if (r.year && Math.abs(c.year - r.year) > 1) return { ...base, scope: 'none', why: 'year gap' };
  let twin = twinOf(c, r.candidates);
  const et = eyeTwins.get(r.book_id); if (twin == null && et?.has(String(r.sn))) twin = [...et].find((s) => s !== String(r.sn));
  const check = r.imprint_check ? { ...r.imprint_check, ...(twin != null ? { twin_sn: twin } : {}) } : null;
  const scope = expectedScope({ bookYear: r.year ?? null, ustcYear: c.year, check });
  // screens
  const hr = hold.get(r.book_id);
  if (hr && BAD.test(hr)) return { ...base, scope, screened: `hold:${hr}` };
  if (hr && OCR_HOLD.test(hr)) return { ...base, scope, screened: `ocr-hold:${hr}` };
  const ic = r.imprint_check;
  if (ic && ic.leaf != null && (ic.place === 'agrees' || ic.printer === 'agrees')) {
    const t = await tellOf(r.book_id, ic.leaf);
    if (t.narrow) return { ...base, scope, screened: `showthrough:${t.snip}` };
    if (t.broad) base.broad_tell = t.snip;
  }
  return { ...base, scope, leaf: ic?.leaf ?? null, twin: twin ?? null };
}

if (arg('out')) {
  const out = [];
  for (const id of ids) {
    const row = { book_id: id, hold: hold.get(id) ?? null };
    for (const a of data) {
      const r = a.rows.get(id); const s = await scopeOf(r);
      // What a reader sees: a number only at edition scope and not screened.
      row[a.name] = { ...s, shown: s.scope === 'edition' && !s.screened ? String(s.sn) : null, ocr_changed: r?.ocr_changed?.length ? r.ocr_changed : undefined };
    }
    out.push(row);
  }
  fs.writeFileSync(arg('out'), JSON.stringify(out, null, 1));
  for (const a of data) {
    const xs = out.filter((x) => x[a.name].scope !== 'absent');
    const c = (f) => xs.filter(f).length;
    console.log(`${a.name}: rows ${xs.length} · same_edition ${c((x) => x[a.name].verdict === 'same_edition')} · edition before screens ${c((x) => x[a.name].scope === 'edition')} · screened ${c((x) => x[a.name].scope === 'edition' && x[a.name].screened)} · shown ${c((x) => x[a.name].shown)}`);
  }
}
await mc.close();
