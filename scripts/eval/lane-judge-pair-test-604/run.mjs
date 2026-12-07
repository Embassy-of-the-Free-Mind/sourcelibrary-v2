#!/usr/bin/env node
// PRIOR ART: scripts/eval/lane-judge-pair-probe-604/run.mjs — the 15-call probe this replaces as evidence: it had no
// fresh single call, no noise floor, one pair order and no controls; its page selection and pairSide are reused here.
// scripts/eval/route-judge-6740/paired-arm.mjs — the recipe: this writes its files (key.json, verdicts-opus.jsonl,
// recipe.json) and is scored by it. scripts/eval/lane-judge-sampler.mjs — the nightly single-page call, repeated here
// call for call (judgePrompt, opusCall, parseVerdict, the same image reference), read and not run.
// scripts/eval/paired-fifths-check.mjs — the pair call (batchPrompt, parseBatch), imported unchanged.
/**
 * Lane-judge pair test (v3#604, Derek's "defaults" of 2026-11-20): is the paired-fifths pair call the same page judge
 * as the nightly single-page lane judge? Three arms judge the SAME stored transcription of the same page:
 *   single       the nightly call, made again today (judgePrompt, one page, one image)            — the baseline
 *   pair-first   the pair call on [page, next page]: the page is the first of the pair
 *   pair-second  the pair call on [previous page, page]: the page is the second of the pair
 * The stored nightly verdict of the page (same prompt, same text, an earlier night) is the single arm's `repeat` row:
 * the noise floor costs no call. Wrong-page controls: another book's transcription shown with this page's scan.
 * Design, pages and the decision rule are in results/lane-judge-pair-604/recipe.json, committed before the first call.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/lane-judge-pair-test-604/run.mjs select
 *   node scripts/eval/route-judge-6740/paired-arm.mjs check --out=scripts/eval/route-judge-6740/results/lane-judge-pair-604
 *   node --env-file=… scripts/eval/lane-judge-pair-test-604/run.mjs judge      (resumable; MAX_CALLS in all)
 *   node scripts/eval/route-judge-6740/paired-arm.mjs score --out=…            then: run.mjs report
 * Reads Mongo; writes nothing there.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../../lib/mongo.mjs';
import { batchPrompt, parseBatch } from '../paired-fifths-check.mjs';
import { judgePrompt, opusCall, parseVerdict } from '../route-judge-6740/judge.mjs';
import { clean, PAGE_PROJECTION } from '../paired-fifths-8405/run.mjs';
import { imageUrl, paceCheck } from '../confidence-7866/lib.mjs';
import { verdictQuery } from '../lib/judge-rows.mjs';
import { binomTwoSided } from '../lib/paired-stats.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DIR = path.resolve(HERE, '../route-judge-6740/results/lane-judge-pair-604');
const F = (n) => path.join(DIR, n);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
export const N_REJECT = 27, N_ACCEPT = 27, N_CONTROL = 6, MAX_CALLS = 180;
export const ARMS = ['single', 'pair-first', 'pair-second'];
/** The decision rule's margin: a pair arm may disagree with today's single call this much more than the single call disagrees with itself. */
export const MARGIN = 0.10;
const jid = (kind, arm, pageId) => `j${sha(`604pair|${kind}|${arm}|${pageId}`).slice(0, 12)}`;

/** The pair call's verdict on ONE of its two pages, in the single judge's shape (transcription layer only). */
export function pairSide(v, pos) {
  const byTag = Object.fromEntries((v.pages ?? []).map((p) => [p.page, p]));
  const page = (byTag.p01 && byTag.p02 ? [byTag.p01, byTag.p02] : v.pages)[pos];
  const breaks = (v.breaks?.[0]?.defects ?? []).filter((d) => d.material === true && d.page === (pos === 0 ? 'A' : 'B'));
  return { accept: page.accept, fidelity: Number(page.fidelity), defects: (page.defects ?? []).filter((d) => d.layer !== 'english'), en_accept: page.en_accept ?? null, break_defects: breaks.map((d) => d.kind) };
}

/**
 * The decision, from paired-arm.mjs's score for the one cell. Stated before the first call:
 *   an arm whose wrong-page control failed does not count (no decision);
 *   SHIFTED  one pair arm's accepts gained/lost against today's single call give a sign test p < 0.05, and the other
 *            pair arm's net direction is the same: a different instrument, its accepts do not pool;
 *   SAME     not shifted, and each pair arm's discordance with today's single call is at most the single call's own
 *            repeat flip rate + MARGIN;
 *   NOISIER  anything else.
 */
export function decide(cell) {
  const ctl = ARMS.filter((a) => !cell.controls?.[a]?.passed);
  if (ctl.length) return { outcome: 'NO DECISION', why: `wrong-page control failed or missing: ${ctl.join(', ')}` };
  const floor = cell.noise_floor?.flip_rate;
  if (floor == null) return { outcome: 'NO DECISION', why: 'no noise floor measured' };
  const arms = ['pair-first', 'pair-second'].map((a) => {
    const m = cell.against_baseline[`single -> ${a}`];
    return { arm: a, n: m.shared_pages, gained: m.accept_gained, lost: m.accept_lost, discordance: +((m.accept_gained + m.accept_lost) / m.shared_pages).toFixed(3), p: m.accept_gained + m.accept_lost ? binomTwoSided(m.accept_gained, m.accept_gained + m.accept_lost) : 1 };
  });
  const dir = (a) => Math.sign(a.gained - a.lost);
  const shifted = arms.some((a, i) => a.p < 0.05 && dir(arms[1 - i]) === dir(a));
  const outcome = shifted ? (dir(arms.find((a) => a.p < 0.05)) > 0 ? 'SHIFTED: the pair call is more lenient' : 'SHIFTED: the pair call is stricter')
    : arms.every((a) => a.discordance <= floor + MARGIN) ? 'SAME' : 'NOISIER';
  return { outcome, noise_floor: floor, margin: MARGIN, arms };
}

async function select() {
  fs.mkdirSync(DIR, { recursive: true });
  // The sealed panels (scripts/eval/benchmark/*.json): preferred where a sealed page is in the frame.
  const sealed = new Set();
  const bdir = path.resolve(HERE, '../benchmark');
  for (const f of fs.readdirSync(bdir).filter((n) => n.endsWith('.json'))) {
    try { for (const p of JSON.parse(fs.readFileSync(path.join(bdir, f), 'utf8')).pages ?? []) if (p.book_id && p.page_number != null) sealed.add(`${p.book_id}:${p.page_number}`); } catch { /* not a stratum file */ }
  }
  await withMongo(async (db) => {
    const rows = await db.collection('lane_judge_verdicts').find(verdictQuery({ kind: 'item', 'draw.stratum': { $in: ['random', 'flagged'] }, task: { $ne: 'translation' }, 'verdict.accept': { $in: [true, false] } }),
      { projection: { page_id: 1, book_id: 1, page_number: 1, cell: 1, route: 1, lang: 1, text_hash: 1, judged_at: 1, verdict: 1, 'draw.stratum': 1, 'judge.prompt_template_sha': 1 } }).toArray();
    const random = rows.filter((r) => r.draw.stratum === 'random');
    const frameShare = { accept: random.filter((r) => r.verdict.accept).length, reject: random.filter((r) => !r.verdict.accept).length };
    // Sealed pages first, then the random stratum (the router's evidence) before the check-flagged one, then the order
    // of sha256('604pair|' + page_id). The random stratum holds too few rejected pages with both neighbours, so the
    // rejected half is filled from the check-flagged stratum; every row carries its stratum.
    const rank = (r) => `${sealed.has(`${r.book_id}:${r.page_number}`) ? 0 : 1}${r.draw.stratum === 'random' ? 0 : 1}${sha(`604pair|${r.page_id}`)}`;
    rows.sort((a, b) => rank(a).localeCompare(rank(b)));
    const picked = [], books = new Set(), want = { true: N_ACCEPT, false: N_REJECT };
    let eligible = 0;
    for (const r of rows) {
      if (books.has(r.book_id)) continue;
      const pages = await db.collection('pages').find({ book_id: r.book_id, page_number: { $in: [r.page_number - 1, r.page_number, r.page_number + 1] } }, { projection: PAGE_PROJECTION }).toArray();
      const by = new Map(pages.map((p) => [p.page_number, p]));
      const me = by.get(r.page_number), prev = by.get(r.page_number - 1), next = by.get(r.page_number + 1);
      // Only a page that still holds the text the nightly judge read, with a usable neighbour on BOTH sides.
      if (!me?.ocr?.data || sha(me.ocr.data.trim()).slice(0, 16) !== r.text_hash || !imageUrl(me)) continue;
      const ok = (p) => p && typeof p.ocr?.data === 'string' && clean(p.ocr.data).length >= 200 && imageUrl(p);
      if (!ok(prev) || !ok(next)) continue;
      eligible++;
      if (!want[r.verdict.accept]) continue;
      picked.push({ page_id: r.page_id, book_id: r.book_id, page_number: r.page_number, cell: r.cell, route: r.route, lang: r.lang, stratum: r.draw.stratum, text_hash: r.text_hash, sealed: sealed.has(`${r.book_id}:${r.page_number}`),
        prev_id: prev.id, next_id: next.id, stored: { accept: r.verdict.accept, fidelity: Number(r.verdict.fidelity), defects: r.verdict.defects ?? [], judged_at: r.judged_at, prompt_template_sha: r.judge?.prompt_template_sha ?? null } });
      books.add(r.book_id); want[r.verdict.accept]--;
    }
    // Controls: the first N_CONTROL picked pages (single), the next N_CONTROL (pair, alternating position). The wrong
    // text is the transcription of the next picked page of the same language from another book.
    const order = [...picked].sort((a, b) => sha(`ctl|${a.page_id}`).localeCompare(sha(`ctl|${b.page_id}`)));
    const donor = (p) => order.find((o) => o.book_id !== p.book_id && o.lang === p.lang && o !== p) ?? order.find((o) => o.book_id !== p.book_id);
    const controls = order.slice(0, 2 * N_CONTROL).map((p, i) => ({ arm: i < N_CONTROL ? 'single' : i % 2 ? 'pair-second' : 'pair-first', page_id: p.page_id, donor_id: donor(p).page_id }));

    const key = [];
    for (const p of picked) {
      for (const arm of ARMS) key.push({ id: jid('item', arm, p.page_id), judged_as: jid('item', arm, p.page_id), cell: 'lane-judge', route: arm, kind: 'item', page_id: p.page_id, book_id: p.book_id });
      key.push({ id: jid('repeat', 'single', p.page_id), judged_as: jid('repeat', 'single', p.page_id), cell: 'lane-judge', route: 'single', kind: 'repeat', page_id: p.page_id, book_id: p.book_id });
    }
    for (const c of controls) { const p = picked.find((x) => x.page_id === c.page_id); key.push({ id: jid('wrong_page', c.arm, c.page_id), judged_as: jid('wrong_page', c.arm, c.page_id), cell: 'lane-judge', route: c.arm, kind: 'wrong_page', page_id: c.page_id, book_id: p.book_id, donor_id: c.donor_id }); }
    fs.writeFileSync(F('key.json'), JSON.stringify(key, null, 1) + '\n');
    fs.writeFileSync(F('selection.json'), JSON.stringify({ selected_at: new Date().toISOString(), frame: rows.length, frame_random: random.length, frame_share: frameShare, eligible_one_a_book_seen: eligible, sealed_in_frame: rows.filter((r) => sealed.has(`${r.book_id}:${r.page_number}`)).length, picked, controls }, null, 1) + '\n');
    // The repeat rows are the STORED nightly verdicts: written now, before any call.
    fs.writeFileSync(F('verdicts-opus.jsonl'), picked.map((p) => JSON.stringify({ id: jid('repeat', 'single', p.page_id), stored: true, verdict: { accept: p.stored.accept, fidelity: p.stored.fidelity, defects: p.stored.defects } })).join('\n') + '\n');
    console.log(`frame ${rows.length}, random ${random.length} (accept ${frameShare.accept}, reject ${frameShare.reject}); sealed pages in frame ${rows.filter((r) => sealed.has(`${r.book_id}:${r.page_number}`)).length}; picked ${picked.length}: ${picked.filter((p) => p.stored.accept).length} accepted, ${picked.filter((p) => !p.stored.accept).length} rejected; controls ${controls.length}; calls planned ${picked.length * 3 + controls.length}`);
    const langs = {}; for (const p of picked) { const k = `${p.lang} ${p.cell} ${p.stratum} ${p.stored.accept ? 'accept' : 'reject'}`; langs[k] = (langs[k] ?? 0) + 1; } console.log(langs);
  });
}

async function judge() {
  const sel = JSON.parse(fs.readFileSync(F('selection.json'), 'utf8'));
  const key = JSON.parse(fs.readFileSync(F('key.json'), 'utf8'));
  const done = new Set(fs.readFileSync(F('verdicts-opus.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).id));
  const state = fs.existsSync(F('calls.json')) ? JSON.parse(fs.readFileSync(F('calls.json'), 'utf8')) : { calls: 0, failed: {} };
  const save = () => fs.writeFileSync(F('calls.json'), JSON.stringify(state, null, 1) + '\n');
  const limits = await import('../../lib/model-limits.mjs');
  const pace = {};
  // Arms interleaved in the order of sha256('order|' + id): a stop part-way leaves every arm about equally judged.
  const queue = key.filter((k) => k.kind !== 'repeat' && !done.has(k.id) && (state.failed[k.id] ?? 0) < 2).sort((a, b) => sha(`order|${a.id}`).localeCompare(sha(`order|${b.id}`)));
  const limit = Number(process.argv.find((a) => a.startsWith('--limit='))?.split('=')[1] ?? Infinity);
  let n = 0;
  await withMongo(async (db) => {
    for (const k of queue) {
      if (n >= limit) break;
      if (state.calls >= MAX_CALLS) { console.log(`call cap ${MAX_CALLS} reached`); break; }
      const why = await paceCheck(limits, pace);
      if (why) { console.log(`stopped: pace: ${why}`); break; }
      const s = sel.picked.find((p) => p.page_id === k.page_id);
      const ids = [s.page_id, s.prev_id, s.next_id, ...(k.donor_id ? [k.donor_id] : [])];
      const pages = await db.collection('pages').find({ id: { $in: ids } }, { projection: PAGE_PROJECTION }).toArray();
      const P = (id) => pages.find((p) => p.id === id);
      const me = P(s.page_id), donor = k.donor_id ? P(k.donor_id) : null;
      if (!me?.ocr?.data || sha(me.ocr.data.trim()).slice(0, 16) !== s.text_hash) { console.log(`skip ${k.id}: page rewritten since selection`); state.failed[k.id] = 9; save(); continue; }
      // What the judge is shown as this page's transcription: its own, or (control) another book's.
      const shown = donor ? donor.ocr.data : me.ocr.data;
      const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ljpair-'));
      try {
        const put = async (f, p) => { const r = await fetch(imageUrl(p), { signal: AbortSignal.timeout(60e3) }); if (!r.ok) throw new Error(`image HTTP ${r.status}`); fs.writeFileSync(path.join(ws, f), Buffer.from(await r.arrayBuffer())); };
        let prompt, pos = null;
        if (k.route === 'single') {
          await put('page.jpg', me);
          prompt = judgePrompt({ id: k.id, task: 'ocr', lang: s.lang, image_url: imageUrl(me), text: shown }, 'the file ./page.jpg in your working directory (open it with Read before you answer)');
        } else {
          pos = k.route === 'pair-first' ? 0 : 1;
          const [a, b] = pos === 0 ? [me, P(s.next_id)] : [P(s.prev_id), me];
          await put('p01.jpg', a); await put('p02.jpg', b);
          prompt = batchPrompt(s.lang, [a, b].map((p) => ({ page_number: p.page_number, ocr: clean(p === me ? shown : p.ocr?.data), tr: clean(p === me && donor ? donor.translation?.data : p.translation?.data) })));
        }
        state.calls++; n++; save();
        const t0 = Date.now(), r = await opusCall(prompt, ws, 'opus');
        if (r.cls === 'quota') { limits.noteLimitHit?.('claude', { reason: r.text.slice(0, 200) }); console.log('stopped: quota reply'); break; }
        const raw = k.route === 'single' ? parseVerdict(r.text) : parseBatch(r.text, 2);
        const meta = { id: k.id, secs: Math.round((Date.now() - t0) / 1000), model: r.model, cost: r.cost, usage: r.usage && { input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens, cache_read_input_tokens: r.usage.cache_read_input_tokens, cache_creation_input_tokens: r.usage.cache_creation_input_tokens } };
        if (!raw) { state.failed[k.id] = (state.failed[k.id] ?? 0) + 1; save(); fs.appendFileSync(F('raw.jsonl'), JSON.stringify({ ...meta, error: r.cls ?? 'unparseable', text: r.text.slice(0, 2000) }) + '\n'); console.log(`${k.id} ${k.route} ${k.kind}: no verdict (${r.cls ?? 'unparseable'})`); continue; }
        const v = k.route === 'single' ? { accept: raw.accept, fidelity: Number(raw.fidelity), defects: raw.defects ?? [] } : pairSide(raw, pos);
        fs.appendFileSync(F('raw.jsonl'), JSON.stringify({ ...meta, raw }) + '\n');
        fs.appendFileSync(F('verdicts-opus.jsonl'), JSON.stringify({ id: k.id, verdict: v }) + '\n');
        console.log(`[${state.calls}] ${k.route} ${k.kind} ${s.book_id}:${s.page_number} accept=${v.accept} f${v.fidelity}${k.kind === 'item' ? ` (stored ${s.stored.accept})` : ''} ${meta.secs}s`);
      } catch (e) { state.failed[k.id] = (state.failed[k.id] ?? 0) + 1; save(); console.log(`${k.id}: ${e.message}`); } finally { fs.rmSync(ws, { recursive: true, force: true }); }
    }
  }, { noTimeout: true });
  console.log(`calls made in all: ${state.calls}`);
}

function report() {
  const score = JSON.parse(fs.readFileSync(F('paired-score.json'), 'utf8'));
  const cell = score.judges.opus.cells['lane-judge'];
  const sel = JSON.parse(fs.readFileSync(F('selection.json'), 'utf8'));
  const key = JSON.parse(fs.readFileSync(F('key.json'), 'utf8'));
  const V = new Map(fs.readFileSync(F('verdicts-opus.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((r) => [r.id, r.verdict]));
  const raw = fs.existsSync(F('raw.jsonl')) ? fs.readFileSync(F('raw.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const armOf = new Map(key.map((k) => [k.id, k.route]));
  const v = (kind, arm, p) => V.get(jid(kind, arm, p.page_id));
  // By the stored verdict's stratum, and reweighted to the frame's mix of accepted and rejected pages.
  const strata = {};
  for (const st of [true, false]) {
    const ps = sel.picked.filter((p) => p.stored.accept === st && ARMS.every((a) => v('item', a, p)));
    strata[st ? 'stored_accept' : 'stored_reject'] = { n: ps.length, ...Object.fromEntries(ARMS.map((a) => [a, ps.filter((p) => v('item', a, p).accept).length])) };
  }
  const w = sel.frame_share.accept / (sel.frame_share.accept + sel.frame_share.reject);
  const reweighted = Object.fromEntries(ARMS.map((a) => [a, +(w * (strata.stored_accept[a] / (strata.stored_accept.n || 1)) + (1 - w) * (strata.stored_reject[a] / (strata.stored_reject.n || 1))).toFixed(3)]));
  // The random stratum alone (the router's evidence): gained / lost against today's single call, and the repeat flips.
  const rnd = sel.picked.filter((p) => p.stratum === 'random');
  const randomOnly = { n: rnd.length, stored_vs_today_flips: rnd.filter((p) => v('repeat', 'single', p).accept !== v('item', 'single', p).accept).length,
    ...Object.fromEntries(['pair-first', 'pair-second'].map((a) => [a, { gained: rnd.filter((p) => !v('item', 'single', p).accept && v('item', a, p).accept).length, lost: rnd.filter((p) => v('item', 'single', p).accept && !v('item', a, p).accept).length }])) };
  const both = sel.picked.filter((p) => v('item', 'pair-first', p) && v('item', 'pair-second', p));
  const cost = Object.fromEntries(ARMS.map((a) => { const rs = raw.filter((r) => armOf.get(r.id) === a && r.raw); return [a, { calls: rs.length, mean_secs: rs.length ? Math.round(rs.reduce((x, r) => x + r.secs, 0) / rs.length) : null, mean_cost_usd_listed: rs.length ? +(rs.reduce((x, r) => x + (r.cost ?? 0), 0) / rs.length).toFixed(3) : null }]; }));
  const out = { decision: decide(cell), accept: Object.fromEntries(ARMS.map((a) => [a, cell.routes[a]?.accept])), noise_floor: cell.noise_floor, controls: cell.controls, by_stored_verdict: strata, frame_accept_share: +w.toFixed(3), accept_rate_reweighted_to_frame: reweighted,
    random_stratum_only: randomOnly,
    pair_positions_disagree: `${both.filter((p) => v('item', 'pair-first', p).accept !== v('item', 'pair-second', p).accept).length}/${both.length}`,
    pages_with_break_defect: { 'pair-first': sel.picked.filter((p) => v('item', 'pair-first', p)?.break_defects?.length).length, 'pair-second': sel.picked.filter((p) => v('item', 'pair-second', p)?.break_defects?.length).length }, cost };
  fs.writeFileSync(F('decision.json'), JSON.stringify(out, null, 1) + '\n');
  console.log(JSON.stringify(out, null, 1));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cmd = process.argv[2];
  if (cmd === 'select') await select(); else if (cmd === 'judge') await judge(); else if (cmd === 'report') report();
  else { console.error('usage: run.mjs select | judge [--limit=N] | report'); process.exit(2); }
}
