#!/usr/bin/env node
// v3#1380 inbox note 2026-11-29 23:38Z: how often and how much two arms' outputs differ, per task and engine pair, on
// the same item ids. No model call. It sets up a later check (judge only the differing spans) that is NOT run here.
//   differ   share of shared items whose normalised outputs are not identical
//   words    share of words that differ: word-level edit distance / the longer output's words, summed over items
//            (CJK pages are compared character by character)
//
// PRIOR ART: score-ocr.mjs in this folder (its normalisation, prep(), is what the OCR comparison uses);
//   scripts/eval/lib/metrics.mjs levenshtein (on token arrays). No earlier script compares arms pairwise for
//   disagreement without a reference.
//
//   node scripts/eval/capacity-1380/diff.mjs --out=DIR   -> DIR/diff.json
import fs from 'node:fs';
import path from 'node:path';
import { levenshtein } from '../lib/metrics.mjs';
import { prep } from './score-ocr.mjs';

const OUT = process.argv.find((a) => a.startsWith('--out='))?.slice(6);
const ENG = ['agy', 'haiku', 'sonnet', 'opus'];
const CAP = 2500;
const J = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const words = (s) => String(s || '').normalize('NFC').toLowerCase().replace(/<[^>]+>/g, ' ').match(/[\p{L}\p{N}']+/gu) || [];
const cjk = (s) => [...String(s || '')].filter((c) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(c));

function textDir(task, eng, id) {
  const dir = path.join(OUT, task, eng);
  const m = J(path.join(dir, `${id}.meta.json`));
  const f = path.join(dir, `${id}.txt`);
  if (!m || m.exit !== 0 || !fs.existsSync(f)) return null;
  const t = fs.readFileSync(f, 'utf8');
  return t.trim() ? t : null;
}
const strings = (o) => (o == null ? '' : typeof o === 'string' ? o : Array.isArray(o) ? o.map(strings).join(' ') : typeof o === 'object' ? Object.keys(o).sort().map((k) => strings(o[k])).join(' ') : String(o));

const tasks = {};
// OCR: tokens after the CER normalisation (letters for alphabetic scripts are compared as words of the raw read).
const ocrSet = J(path.join(OUT, 'ocr-set.json')) || [];
tasks.ocr = Object.fromEntries(ENG.map((e) => [e, new Map(ocrSet.map((it) => { const t = textDir('ocr', e, it.page_id); return [it.page_id, t == null ? null : it.language === 'Chinese' ? cjk(prep(t, 'Chinese')) : words(t)]; }).filter(([, v]) => v))]));
const trSet = J(path.join(OUT, 'tr-set.json')) || [];
tasks.translation = Object.fromEntries(ENG.map((e) => [e, new Map(trSet.map((it) => [it.page_id, textDir('tr', e, it.page_id)]).filter(([, v]) => v).map(([k, v]) => [k, words(v)]))]));
const PIC = { opus: 'records-c.jsonl', agy: 'records-c-agy.jsonl', haiku: 'records-c-haiku.jsonl', sonnet: 'records-c-sonnet.jsonl' };
tasks.picture = Object.fromEntries(ENG.map((e) => [e, new Map(readJsonl(path.join(OUT, 'pic', PIC[e])).filter((r) => r.out && !String(r.id).startsWith('ctl')).map((r) => [r.id, words(strings(r.out))]))]));
tasks.categorize = Object.fromEntries(ENG.map((e) => [e, new Map(readJsonl(path.join(OUT, 'cat', e, 'derived-cache.jsonl')).map((r) => [r.id, words(strings(r.derived)).sort()]))]));
tasks.summary = Object.fromEntries(ENG.map((e) => {
  const dir = path.join(OUT, 'sum', e);
  const m = new Map();
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) { const r = J(path.join(dir, f)); if (r?.summary?.brief) m.set(r.book_id, words([r.summary.brief, r.summary.abstract, r.summary.detailed].join(' '))); }
  return [e, m];
}));

const out = {};
for (const [task, by] of Object.entries(tasks)) {
  out[task] = {};
  for (let i = 0; i < ENG.length; i++) for (let j = i + 1; j < ENG.length; j++) {
    const a = by[ENG[i]], b = by[ENG[j]];
    const ids = [...a.keys()].filter((k) => b.has(k));
    if (!ids.length) continue;
    let differ = 0, dist = 0, len = 0;
    for (const id of ids) {
      const x = a.get(id).slice(0, CAP), y = b.get(id).slice(0, CAP);
      const d = levenshtein(x, y);
      if (d > 0) differ++;
      dist += d; len += Math.max(x.length, y.length);
    }
    out[task][`${ENG[i]}~${ENG[j]}`] = { n: ids.length, differ_share: +(differ / ids.length).toFixed(3), word_diff_share: len ? +(dist / len).toFixed(3) : null };
  }
}
out.note = `Word-level edit distance over the first ${CAP} tokens of each output; picture records over all their string fields; categorize over the sorted labels. Repeated runs of the same engine were not made, so the within-engine floor is not in this table.`;
fs.writeFileSync(path.join(OUT, 'diff.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
