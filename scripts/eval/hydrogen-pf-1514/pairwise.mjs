#!/usr/bin/env node
// PRIOR ART: judge.mjs in this folder (the first design: an absolute paired-fifths verdict per arm, two Opus calls a
// pair; its verdicts are kept and scored by score.mjs). scripts/eval/seams-6742/judge-repairs.mjs is a blind pairwise
// Opus judge of page JOINS, not of a page's whole text against its scan. scripts/eval/capacity-1380/diff.mjs measures
// how far two arms differ but judges nothing; its score-ocr.mjs cerOf (benchmark-score.mjs's normalisation) is the diff
// used here. The defect classes are the paired-fifths check's (PAGE_QUESTIONS_V3, the #656 severity rubric).
/**
 * pairwise (v3 #1514 Part A, Derek's redesign of 2026-12-01 13:21Z): flash-low's served text against Gemini 4 Hydrogen
 * Low's re-read of the same leaves, one unit = one task (transcription or English) of one facing pair.
 *
 *   plan   node --env-file=… scripts/eval/hydrogen-pf-1514/pairwise.mjs plan --dir=DIR [--tie=0.02] [--replay=0.1] [--controls=12]
 *          For each book both readers have finished: one unit per pair and task, over the pages whose served text for
 *          that task is flash-low's and which Hydrogen read. A unit the first design already judged in both arms is in
 *          the "absolute" stratum (score.mjs scores it); every other unit is "pairwise". The diff: normalised CER of
 *          Hydrogen's text against the served text (cerOf: letters only; Chinese by Han and kana); under --tie the unit
 *          is a tie with no judge call. About --replay of the differing units get a second call with A and B swapped.
 *          --controls wrong-page controls are added once every book is planned (--final).
 *   judge  … pairwise.mjs judge --dir=DIR [--concurrency=2] [--max-calls=N]
 *          One blind Opus call per differing unit: the scan(s), A and B in a seeded order (the arms are never named),
 *          the stored source for an English unit. Cells whose non-inferiority question is settled are skipped; the
 *          rest are judged with Chinese, Greek and manuscript cells first. Behind the lane-judge pace guard.
 *   score  … pairwise.mjs score --dir=DIR [--json=FILE]
 *
 * Non-inferiority, per task and cell: d = P(served better) - P(Hydrogen better) over all units of the cell, ties
 * counted. d = p_differ x d_judged, where p_differ is known for every planned unit (the diff is free) and d_judged is
 * the mean of +1 / -1 / 0 over the judged differing units, with a book-clustered standard error and one +1 and one -1
 * pseudo-unit added so an all-tie run cannot claim a zero error. Settled when the one-sided 95% upper bound is under
 * the 5-point margin (Hydrogen not worse) or the lower bound is over it (worse), with at least 10 judged units from 3
 * books; or when every differing unit is judged.
 *
 * Writes no page text and nothing to Mongo.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { withMongo } from '../../lib/mongo.mjs';
import { mulberry32, seedOf } from '../../lib/paired-fifths.mjs';
import { contentHash } from '../../lib/write-provenance.mjs';
import { PAGE_QUESTIONS_V3 } from '../paired-fifths-check.mjs';
import { imageFor, clean, PAGE_PROJECTION } from '../paired-fifths-8405/run.mjs';
import { imageUrl, paceCheck, sha } from '../confidence-7866/lib.mjs';
import { opusCall } from '../route-judge-6740/judge.mjs';
import { words } from '../route-judge-6740/defect-rate.mjs';
import { cerOf, prep as cerLetters } from '../capacity-1380/score-ocr.mjs';
import { latestVerdicts } from './judge.mjs';
import { wilson } from './score.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const DIR = path.resolve(arg('dir', '.'));
const J = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const jsonl = (f) => (fs.existsSync(path.join(DIR, f)) ? fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const hid = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);
export const MARGIN = 0.05, Z1 = 1.645, MIN_JUDGED = 10, MIN_BOOKS = 3;
const SUB = { ocr: 'ocr', tr: 'tr' }, FLAG = { ocr: 'ocr', tr: 'translation' };
/** Cells judged first (Derek's note: Chinese, Greek, manuscript and Latin manuscript cells). */
export const priority = (cell) => (/^(Chinese|Greek)\b/.test(cell) ? 0 : /\/ms$/.test(cell) ? 1 : 2);

function hydrogenRead(sub, pageId) {
  const f = path.join(DIR, sub, `${pageId}.txt`), m = path.join(DIR, sub, `${pageId}.meta.json`);
  if (!fs.existsSync(f) || !fs.existsSync(m)) return null;
  const meta = JSON.parse(fs.readFileSync(m, 'utf8'));
  if ((meta.exit != null && meta.exit !== 0) || meta.error_class || meta.wrapper) return null;
  const t = fs.readFileSync(f, 'utf8');
  return t.trim() ? t : null;
}
const readDone = (sub, pageId) => fs.existsSync(path.join(DIR, sub, `${pageId}.meta.json`));
const servedText = (p, task) => (task === 'ocr' ? p.ocr?.data : p.translation?.data) ?? '';
/** The diff's script: Chinese and Greek transcriptions by their own letters; every English unit as Latin letters. */
const diffLang = (lang, task) => (task === 'tr' ? 'English' : lang);

/** Normalised CER of Hydrogen's text against the served text, summed over the unit's pages. */
export function unitCer(pages, lang, task) {
  let e = 0, n = 0;
  for (const p of pages) {
    const ref = p.live, len = [...cerLetters(ref, diffLang(lang, task))].length;
    const c = cerOf(p.hydrogen, ref, diffLang(lang, task));
    if (c == null) { e += [...cerLetters(p.hydrogen, diffLang(lang, task))].length ? 1 : 0; n += 1; continue; }
    e += c * len; n += len;
  }
  return n ? e / n : 0;
}
async function plan() {
  const d = J('draw.json');
  const tie = Number(arg('tie', 0.02)), replayShare = Number(arg('replay', 0.1));
  const prior = jsonl('units.jsonl');
  const have = new Set(prior.filter((u) => u.kind === 'unit').map((u) => u.book_id));
  const items = jsonl('items.jsonl'), V = latestVerdicts(jsonl('verdicts.jsonl'));
  // The first design's judged pairs: a pair and task with a verdict on both the live item and the task's arm item.
  const judged = new Set();
  for (const it of items) if ((it.arm === 'ocr' || it.arm === 'tr') && V.get(it.id)) {
    const live = items.find((x) => x.arm === 'live' && x.book_id === it.book_id && x.first === it.first);
    if (live && V.get(live.id)) judged.add(`${it.book_id}:${it.first}:${it.arm}`);
  }
  const out = [];
  await withMongo(async (db) => {
    for (const b of d.books) {
      if (have.has(b.book_id)) continue;
      const ready = b.page_ids.every((pid) => (!b.flash[pid].ocr || readDone('ocr', pid)) && (!b.flash[pid].translation || readDone('tr', pid)));
      if (!ready) continue;
      const docs = await db.collection('pages').find({ id: { $in: b.page_ids } }, { projection: PAGE_PROJECTION }).toArray();
      const byId = new Map(docs.map((p) => [p.id, p]));
      b.pairs.forEach((pr, k) => {
        const ids = [b.page_ids[2 * k], b.page_ids[2 * k + 1]];
        for (const task of ['ocr', 'tr']) {
          const pages = [];
          [pr.first, pr.second].forEach((n, j) => {
            const pid = ids[j], doc = byId.get(pid);
            if (!doc || !b.flash[pid]?.[FLAG[task]]) return;
            const h = hydrogenRead(SUB[task], pid);
            if (!h) return;
            pages.push({ n, page_id: pid, live: servedText(doc, task), hydrogen: h, live_hash: contentHash(servedText(doc, task)), source_hash: task === 'tr' ? contentHash(doc.ocr?.data ?? '') : null });
          });
          if (!pages.length) continue;
          const uid = hid(`unit:${b.book_id}:${pr.first}:${task}`);
          const cer = unitCer(pages, b.language, task);
          const stratum = judged.has(`${b.book_id}:${pr.first}:${task}`) ? 'absolute' : 'pairwise';
          const r = mulberry32(seedOf(`ab:${uid}`));
          out.push({ kind: 'unit', uid, id: hid(`call:${uid}`), book_id: b.book_id, cell: b.cell, lang: b.language ?? 'unknown', task, first: pr.first, second: pr.second,
            pages: pages.map(({ live, hydrogen, ...p }) => ({ ...p, words_live: words(live), words_hydrogen: words(hydrogen) })),
            cer: Math.round(cer * 10000) / 10000, tie_by_diff: cer < tie, stratum, a_is: r() < 0.5 ? 'hydrogen' : 'live', replay: cer >= tie && stratum === 'pairwise' && r() < replayShare });
        }
      });
    }
    if (process.argv.includes('--final') && !prior.some((u) => u.kind === 'control')) {
      // Wrong-page controls: a unit's first page, with one side the served text of a leaf at least 3 pages away in the
      // same book (the other side the served text itself). Caught: the real side wins, or the planted side is said
      // not to be this leaf's text, or it is given an I1 / O1 / O3 defect.
      const units = [...prior, ...out].filter((u) => u.kind === 'unit');
      const r = mulberry32(seedOf('controls:hydrogen-1514'));
      const pool = units.slice().sort((a, b) => (a.uid < b.uid ? -1 : 1));
      for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
      const want = Number(arg('controls', 12));
      const per = { ocr: 0, tr: 0 };
      for (const u of pool) {
        if (per[u.task] >= want / 2) continue;
        const p = u.pages[0];
        const donor = await db.collection('pages').findOne({ book_id: u.book_id, page_number: { $gte: p.n + 3, $lte: p.n + 12 }, [u.task === 'ocr' ? 'ocr.data' : 'translation.data']: { $type: 'string', $ne: '' } }, { projection: { id: 1, page_number: 1 } });
        if (!donor) continue;
        per[u.task]++;
        const cid = hid(`control:${u.uid}`);
        out.push({ kind: 'control', uid: cid, id: hid(`call:${cid}`), of: u.uid, book_id: u.book_id, cell: u.cell, lang: u.lang, task: u.task, first: u.first, pages: [{ n: p.n, page_id: p.page_id }], donor_page: donor.page_number, donor_id: donor.id, a_is: r() < 0.5 ? 'real' : 'planted' });
      }
    }
  }, { noTimeout: true });
  if (out.length) fs.appendFileSync(path.join(DIR, 'units.jsonl'), out.map((u) => JSON.stringify(u)).join('\n') + '\n');
  const all = [...prior, ...out].filter((u) => u.kind === 'unit');
  const n = (f) => all.filter(f).length;
  console.log(`books planned ${new Set(all.map((u) => u.book_id)).size} of ${d.books.length}; units ${all.length} (absolute ${n((u) => u.stratum === 'absolute')}, pairwise ${n((u) => u.stratum === 'pairwise')}: tie by diff ${n((u) => u.stratum === 'pairwise' && u.tie_by_diff)}); this batch ${out.length}`);
}

/** The judge's prompt for one unit; sides: { A, B } each an array of the unit's pages' texts; source: served transcription per page. */
export function pairPrompt(lang, task, pages, sides, sources) {
  const ts = pages.map((_, i) => `p${String(i + 1).padStart(2, '0')}`);
  const what = task === 'ocr' ? 'TRANSCRIPTION' : 'ENGLISH TRANSLATION';
  const blocks = pages.map((p, i) => `=== ${ts[i]} (stored page ${p.n}) ===
${task === 'tr' ? `SOURCE TRANSCRIPTION (the text both translations were made from):\n<<<\n${sources[i]}\n>>>\n` : ''}VERSION A, ${what}:
<<<
${sides.A[i]}
>>>
VERSION B, ${what}:
<<<
${sides.B[i]}
>>>`).join('\n\n');
  return `You are comparing two versions of the ${task === 'ocr' ? 'transcription' : 'English translation'} of ${pages.length > 1 ? `${pages.length} consecutive pages` : 'one page'} of a historical ${lang} book, for a library that publishes each page's transcription and English translation beside its scan. The scans are the only authority: read each leaf yourself, closely, line by line, and compare.

Open ${pages.length > 1 ? 'every image' : 'the image'} with Read before you answer: ${ts.map((t) => `./${t}.jpg`).join(', ')}, in reading order.

${task === 'ocr' ? 'Judge each version as the page\'s transcription against its scan.' : 'Judge each version as the page\'s English against the scan and the source transcription (the source is the same for both; do not judge it).'} The two versions are in no particular order and neither is a reference.

- better: which version would serve a reader of this library better ${pages.length > 1 ? 'over these pages' : 'on this page'} ("A" or "B"), or "tie" when neither is better in anything a reader who quotes the page would notice (spelling conventions, markup and style aside).
- margin: "clear" or "slight" (for a tie, "none").
- this_leaf: for each version, is it this leaf's text at all (true), or the text of some other page or invented (false)?
- a_only and b_only: the defects found in that version and NOT in the other one, each tagged with ONE class code from this list and graded as follows (defects both versions share are left out):
${PAGE_QUESTIONS_V3.split('\n').filter((l) => !/^- (accept|fidelity):/.test(l) && !/^- reader_note/.test(l)).join('\n').replace(/^- defects: every defect in the CANDIDATE, each tagged with ONE class code from this list \(E2 only if nothing fits\):\n?/m, '')}

${blocks}

Answer with one JSON object only:
{"opened": [${ts.map((t) => `"${t}.jpg"`).join(', ')}], "better": "A|B|tie", "margin": "clear|slight|none", "this_leaf": {"A": true, "B": true}, "a_only": [{"page": "${ts[0]}", "class": "O6", "quote": "...", "severity": "major", "sure": true, "what": "a few words"}], "b_only": [], "note": "<one line: what decided it>"}`;
}

/** The judge's JSON, or null when it is not a valid answer. */
export function parsePair(t) {
  const m = String(t || '').match(/\{[\s\S]*\}/);
  try {
    const v = JSON.parse(m[0]);
    if (!['A', 'B', 'tie'].includes(v.better) || !Array.isArray(v.a_only ?? []) || !Array.isArray(v.b_only ?? [])) return null;
    for (const dd of [...(v.a_only ?? []), ...(v.b_only ?? [])]) if (typeof dd.sure !== 'boolean') dd.sure = false;
    return v;
  } catch { return null; }
}

/** A verdict on a unit, in the arms' names: { winner: 'hydrogen'|'live'|'tie', defects: { hydrogen: [...], live: [...] } }. */
export function unmask(v, aIs) {
  const other = aIs === 'hydrogen' ? 'live' : 'hydrogen';
  const winner = v.better === 'tie' ? 'tie' : v.better === 'A' ? aIs : other;
  return { winner, margin: v.margin ?? null, this_leaf: { [aIs]: v.this_leaf?.A ?? null, [other]: v.this_leaf?.B ?? null }, defects: { [aIs]: v.a_only ?? [], [other]: v.b_only ?? [] } };
}

/** Per task and cell: the non-inferiority estimate from the units and their verdicts. */
export function settle(units, verdicts) {
  const out = {};
  for (const u of units) {
    if (u.kind !== 'unit' || u.stratum !== 'pairwise') continue;
    const k = `${u.task}|${u.cell}`;
    const c = (out[k] ??= { task: u.task, cell: u.cell, units: 0, ties_by_diff: 0, differ: 0, judged: 0, hydrogen: 0, live: 0, tie: 0, books: new Set(), xs: new Map() });
    c.units++;
    if (u.tie_by_diff) { c.ties_by_diff++; continue; }
    c.differ++;
    const v = verdicts.get(u.id);
    if (!v) continue;
    const w = unmask(v.verdict, u.a_is).winner;
    c.judged++; c[w]++; c.books.add(u.book_id);
    const x = w === 'live' ? 1 : w === 'hydrogen' ? -1 : 0;
    if (!c.xs.has(u.book_id)) c.xs.set(u.book_id, []);
    c.xs.get(u.book_id).push(x);
  }
  for (const c of Object.values(out)) {
    // book-clustered SE of the mean over judged differing units, with a +1 and a -1 pseudo-unit (each its own cluster)
    const clusters = [...c.xs.values(), [1], [-1]];
    const n = clusters.reduce((a, xs) => a + xs.length, 0), mean = clusters.flat().reduce((a, x) => a + x, 0) / n;
    const G = clusters.length;
    const v = (G / (G - 1)) * clusters.reduce((a, xs) => a + xs.reduce((s, x) => s + (x - mean), 0) ** 2, 0) / n ** 2;
    const pd = c.units ? c.differ / c.units : 0;
    const dj = c.judged ? (c.live - c.hydrogen) / c.judged : 0;
    c.d = pd * dj; c.upper = pd * (mean + Z1 * Math.sqrt(v)); c.lower = pd * (mean - Z1 * Math.sqrt(v));
    c.p_differ = pd;
    const enough = c.judged >= MIN_JUDGED && c.books.size >= MIN_BOOKS;
    c.settled = c.judged === c.differ ? (c.upper < MARGIN ? 'not worse (all judged)' : c.lower > MARGIN ? 'worse (all judged)' : 'all judged, not settled')
      : enough && c.upper < MARGIN ? 'not worse' : enough && c.lower > MARGIN ? 'worse' : null;
    c.books = c.books.size; delete c.xs;
  }
  return out;
}

/** A verdict row's thinking tokens (null when the CLI did not report them). */
export const thinkingOf = (row) => row?.usage?.output_tokens_details?.thinking_tokens ?? null;

async function judge() {
  // Thinking as low as it goes from 2026-12-01T13:37Z (Derek, inbox: "thinking off"). Opus 5.5 cannot run without thinking:
  // the API rejects thinking:disabled, and the CLI ignores MAX_THINKING_TOKENS=0 / CLAUDE_CODE_DISABLE_THINKING (measured:
  // ~60 thinking tokens either way). Effort is the only control, so every call runs at effort low (env, through opusCall's
  // env copy) and each row records the thinking tokens the call reported.
  process.env.MAX_THINKING_TOKENS = '0';
  process.env.CLAUDE_CODE_EFFORT_LEVEL = arg('effort', 'low');
  const units = jsonl('units.jsonl');
  // --rejudge-low: the positive control. Every first call made at the default effort (medium) is judged again, same A/B
  // order, at effort low, into pair-verdicts-low.jsonl; score reports agreement beside the swapped-replay agreement.
  const rejudge = process.argv.includes('--rejudge-low');
  const vf = path.join(DIR, rejudge ? 'pair-verdicts-low.jsonl' : 'pair-verdicts.jsonl');
  const V = latestVerdicts(jsonl('pair-verdicts.jsonl'));
  const OFF = rejudge ? latestVerdicts(jsonl('pair-verdicts-low.jsonl')) : null;
  // --cells=REGEX: only units of matching cells (the risk cells: Chinese, Greek, manuscript, Latin; Derek 13:42Z).
  const cellRe = arg('cells') ? new RegExp(arg('cells')) : null;
  const st = settle(units, V);
  const open = (u) => !st[`${u.task}|${u.cell}`]?.settled || st[`${u.task}|${u.cell}`].settled.startsWith('all judged');
  // The queue: differing pairwise units of unsettled cells, their swapped replays once the first call is in, controls.
  const r = mulberry32(seedOf(`queue:hydrogen-1514:${V.size}`));
  const todo = [];
  for (const u of units) {
    if (rejudge) {
      const on = V.get(u.id);
      if (u.kind === 'unit' && on && !on.effort && !OFF.get(u.id)) todo.push({ u, swapped: false, aIs: on.a_is });
      continue;
    }
    if (cellRe && u.kind === 'unit' && !cellRe.test(u.cell)) continue;
    if (u.kind === 'control' && !V.get(u.id)) todo.push({ u, swapped: false });
    if (u.kind !== 'unit' || u.stratum !== 'pairwise' || u.tie_by_diff) continue;
    if (!V.get(u.id) && open(u)) todo.push({ u, swapped: false });
    if (u.replay && V.get(u.id) && !V.get(`${u.id}-swap`)) todo.push({ u, swapped: true });
  }
  const key = todo.map((t) => [priority(t.u.cell), t.u.kind === 'control' ? 0 : 1, r(), t]);
  key.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const queue = key.map((k) => k[3]);
  const limits = await import('../../lib/model-limits.mjs');
  const state = {}, conc = Number(arg('concurrency', 2)), max = Number(arg('max-calls', Infinity));
  let calls = 0, stop = null;
  console.log(`${queue.length} calls queued (${queue.filter((q) => q.u.kind === 'control').length} controls, ${queue.filter((q) => q.swapped).length} swapped replays)`);
  await withMongo(async (db) => {
    await Promise.all(Array.from({ length: conc }, async () => {
      while (!stop && queue.length) {
        if (calls >= max) { stop = `call cap ${max}`; break; }
        const why = await paceCheck(limits, state);
        if (why) { stop = `pace: ${why}`; break; }
        const q = queue.shift(); if (!q) break;
        calls++;
        const { u } = q, id = q.swapped ? `${u.id}-swap` : u.id;
        const ws = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'h1514p-'));
        try {
          const docs = await db.collection('pages').find({ id: { $in: u.pages.map((p) => p.page_id) } }, { projection: PAGE_PROJECTION }).toArray();
          const byId = new Map(docs.map((p) => [p.id, p]));
          const pages = u.pages.map((p) => ({ ...p, doc: byId.get(p.page_id) }));
          if (pages.some((p) => !p.doc)) { fs.appendFileSync(vf, JSON.stringify({ id, verdict: null, error: 'page gone' }) + '\n'); continue; }
          for (const [i, p] of pages.entries()) fs.writeFileSync(path.join(ws, `p${String(i + 1).padStart(2, '0')}.jpg`), await imageFor(p.doc.id, imageUrl(p.doc)));
          let sides, aIs = q.aIs ?? u.a_is, drift = false;
          if (u.kind === 'control') {
            const donor = await db.collection('pages').findOne({ id: u.donor_id }, { projection: PAGE_PROJECTION });
            const real = [clean(servedText(pages[0].doc, u.task))], planted = [clean(servedText(donor, u.task))];
            sides = aIs === 'real' ? { A: real, B: planted } : { A: planted, B: real };
          } else {
            const live = pages.map((p) => clean(servedText(p.doc, u.task)));
            drift = pages.some((p) => contentHash(servedText(p.doc, u.task)) !== p.live_hash);
            const hyd = pages.map((p) => clean(hydrogenRead(SUB[u.task], p.page_id)));
            if (q.swapped) aIs = aIs === 'hydrogen' ? 'live' : 'hydrogen';
            sides = aIs === 'hydrogen' ? { A: hyd, B: live } : { A: live, B: hyd };
          }
          const sources = pages.map((p) => clean(p.doc.ocr?.data));
          const prompt = pairPrompt(u.lang, u.task, pages, sides, sources);
          const t0 = Date.now(), res = await opusCall(prompt, ws, 'opus');
          if (res.cls === 'quota') { stop = 'quota'; calls--; break; }
          const v = parsePair(res.text);
          fs.appendFileSync(vf, JSON.stringify({ id, uid: u.uid, kind: u.kind, swapped: q.swapped, a_is: aIs, verdict: v, cls: res.cls, model: res.model, usage: res.usage, prompt_sha: sha(prompt).slice(0, 16),
            effort: process.env.CLAUDE_CODE_EFFORT_LEVEL, thinking_tokens: thinkingOf(res), live_drift: drift, secs: Math.round((Date.now() - t0) / 1000), at: new Date().toISOString(), ...(v ? {} : { raw: String(res.text).slice(0, 300) }) }) + '\n');
          process.stdout.write(v ? '.' : 'x');
        } catch (e) { fs.appendFileSync(vf, JSON.stringify({ id, verdict: null, error: e.message }) + '\n'); }
        finally { fs.rmSync(ws, { recursive: true, force: true }); }
      }
    }));
  }, { noTimeout: true });
  console.log(`\n${calls} calls${stop ? `; stopped: ${stop}` : ''}`);
  if (stop && stop !== `call cap ${max}`) process.exitCode = 3;
}

const pct = (x) => `${Math.round(x * 1000) / 10}%`;
const sevKey = (dd) => (dd.severity === 'critical' && dd.sure ? 'sure critical' : dd.severity ?? 'unknown');

function score() {
  const units = jsonl('units.jsonl'), V = latestVerdicts(jsonl('pair-verdicts.jsonl'));
  const st = settle(units, V);
  const res = { cells: Object.values(st), tasks: {}, defects: {}, replay: null, position: null, controls: null };
  const lines = [];
  for (const task of ['ocr', 'tr']) {
    const cs = res.cells.filter((c) => c.task === task).sort((a, b) => priority(a.cell) - priority(b.cell) || a.cell.localeCompare(b.cell));
    const tot = cs.reduce((a, c) => { for (const k of ['units', 'ties_by_diff', 'differ', 'judged', 'hydrogen', 'live', 'tie']) a[k] = (a[k] ?? 0) + c[k]; return a; }, {});
    // all cells together: the same estimator over the task's units
    const all = settle(units.map((u) => ({ ...u, cell: 'all' })).filter((u) => u.task === task), V)[`${task}|all`];
    res.tasks[task] = all;
    lines.push(`\n**${task === 'ocr' ? 'Transcription' : 'English'}**\n`);
    lines.push('| cell | units (books) | tied by diff | judged / differing | Hydrogen better / served better / tie | d = P(served better) - P(Hydrogen better), one-sided 95% bounds | settled |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const c of [...cs, ...(all ? [{ ...all, cell: '**all**' }] : [])]) {
      lines.push(`| ${c.cell} | ${c.units} | ${c.ties_by_diff} (${pct(c.units ? c.ties_by_diff / c.units : 0)}) | ${c.judged} / ${c.differ} | ${c.hydrogen} / ${c.live} / ${c.tie} | ${(c.d * 100).toFixed(1)} pts [${(c.lower * 100).toFixed(1)}, ${(c.upper * 100).toFixed(1)}] | ${c.settled ?? 'open'} |`);
    }
    void tot;
    // defects: the classes found in one arm and not the other, per 1,000 words of that arm's judged units
    const dz = { hydrogen: {}, live: {}, words: { hydrogen: 0, live: 0 } };
    for (const u of units) {
      if (u.kind !== 'unit' || u.task !== task || u.stratum !== 'pairwise' || u.tie_by_diff) continue;
      const v = V.get(u.id); if (!v) continue;
      const m = unmask(v.verdict, u.a_is);
      for (const p of u.pages) { dz.words.hydrogen += p.words_hydrogen; dz.words.live += p.words_live; }
      for (const arm of ['hydrogen', 'live']) for (const dd of m.defects[arm]) {
        const k = `${dd.class ?? '?'}|${sevKey(dd)}`; dz[arm][k] = (dz[arm][k] ?? 0) + 1;
      }
    }
    res.defects[task] = dz;
    const keys = [...new Set([...Object.keys(dz.hydrogen), ...Object.keys(dz.live)])].sort();
    if (keys.length) {
      lines.push(`\nDefects in one version and not the other (judged differing units; ${dz.words.live} served words, ${dz.words.hydrogen} Hydrogen words):\n`);
      lines.push('| class | severity | served: n (per 1,000 words) | Hydrogen: n (per 1,000 words) |');
      lines.push('|---|---|---|---|');
      for (const k of keys) {
        const [cl, sv] = k.split('|'), a = dz.live[k] ?? 0, b = dz.hydrogen[k] ?? 0;
        lines.push(`| ${cl} | ${sv} | ${a} (${(a / Math.max(1, dz.words.live) * 1000).toFixed(2)}) | ${b} (${(b / Math.max(1, dz.words.hydrogen) * 1000).toFixed(2)}) |`);
      }
    }
  }
  // position bias: the swapped replays, and how often A wins
  const rep = []; let aw = 0, bw = 0;
  for (const u of units) {
    if (u.kind !== 'unit') continue;
    const v1 = V.get(u.id), v2 = V.get(`${u.id}-swap`);
    if (v1) { if (v1.verdict.better === 'A') aw++; if (v1.verdict.better === 'B') bw++; }
    if (v1 && v2) rep.push(unmask(v1.verdict, v1.a_is).winner === unmask(v2.verdict, v2.a_is).winner);
  }
  res.replay = { n: rep.length, same: rep.filter(Boolean).length };
  res.position = { A: aw, B: bw };
  const ctl = units.filter((u) => u.kind === 'control').map((u) => {
    const v = V.get(u.id); if (!v) return null;
    const planted = u.a_is === 'real' ? 'B' : 'A', real = planted === 'A' ? 'B' : 'A';
    const pd = v.verdict[planted === 'A' ? 'a_only' : 'b_only'] ?? [];
    return v.verdict.better === real || v.verdict.this_leaf?.[planted] === false || pd.some((dd) => /^(I1|O1|O3)$/.test(dd.class));
  }).filter((x) => x != null);
  res.controls = { n: ctl.length, caught: ctl.filter(Boolean).length };
  lines.push(`\nSwapped replays: ${res.replay.same}/${res.replay.n} gave the same winner. Position: A won ${aw}, B won ${bw} of the first calls (${aw + bw ? pct(aw / (aw + bw)) : '-'} A; Wilson 95% ${aw + bw ? wilson(aw, aw + bw).map(pct).join('–') : '-'}). Wrong-page controls caught ${res.controls.caught}/${res.controls.n}.`);
  // Effort control (inbox 13:37Z): the same unit and A/B order judged at effort medium (default) and low.
  const LOW = latestVerdicts(jsonl('pair-verdicts-low.jsonl'));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const ectl = { n: 0, same: 0, flip: 0, med: { tok: [], th: [], s: [] }, low: { tok: [], th: [], s: [] } };
  const push = (b, r) => { b.tok.push(r.usage?.output_tokens ?? 0); b.th.push(thinkingOf(r) ?? 0); b.s.push(r.secs ?? 0); };
  for (const [id, lo] of LOW) {
    const md = V.get(id), u = unitById.get(id);
    if (!md || !u || !lo.verdict || !md.verdict) continue;
    const a = unmask(md.verdict, md.a_is).winner, b = unmask(lo.verdict, lo.a_is).winner;
    ectl.n++; if (a === b) ectl.same++; else if (a !== 'tie' && b !== 'tie') ectl.flip++;
    push(ectl.med, md); push(ectl.low, lo);
  }
  const emean = (xs) => (xs.length ? Math.round(xs.reduce((x, y) => x + y, 0) / xs.length) : '-');
  if (ectl.n) lines.push(`\nEffort control: ${ectl.same}/${ectl.n} units got the same winner at effort low as at medium (${pct(ectl.same / ectl.n)}; Wilson 95% ${wilson(ectl.same, ectl.n).map(pct).join('–')}); ${ectl.flip} flipped winner outright. Per call, medium vs low: output tokens ${emean(ectl.med.tok)} vs ${emean(ectl.low.tok)}, thinking tokens ${emean(ectl.med.th)} vs ${emean(ectl.low.th)}, seconds ${emean(ectl.med.s)} vs ${emean(ectl.low.s)}.`);
  res.effort_control = { n: ectl.n, same: ectl.same, flip: ectl.flip, medium: { output_tokens: emean(ectl.med.tok), thinking_tokens: emean(ectl.med.th), secs: emean(ectl.med.s) }, low: { output_tokens: emean(ectl.low.tok), thinking_tokens: emean(ectl.low.th), secs: emean(ectl.low.s) } };
  console.log(lines.join('\n'));
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(res, null, 1) + '\n');
}

const cmd = process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname ? process.argv[2] : null;
if (cmd === 'plan') await plan();
else if (cmd === 'judge') await judge();
else if (cmd === 'score') score();
else if (cmd) { console.error('usage: pairwise.mjs plan|judge|score --dir=DIR'); process.exit(2); }
