#!/usr/bin/env node
/**
 * Seeded uniform draw of n works from the Siku Zongmu frame (#784), and the blind cards the adjudicators read.
 *
 * PRIOR ART: scripts/analysis/translation-share-sample.mjs — the same draw for the European languages (#7751, #783),
 * over the phase-11 works frame in Mongo; this frame is a file (siku-zongmu-frame.py), so the draw is a seeded shuffle
 * of it. Same PRNG (mulberry32) and seed (7751).
 *
 * Card: Chinese title, pinyin, author (with pinyin), dynasty, Siku category (part · class). No English label, no
 * 存目 flag, no tiyao text. The frame key (SK…) is carried for the join; the adjudicator re-keys and never shows it.
 *
 * Usage: node scripts/analysis/siku-census-sample.mjs [--n 1000] [--seed 7751]
 * Reads  scripts/analysis/eval-data/siku-census-784/zongmu-frame.json
 * Writes scripts/analysis/eval-data/siku-census-784/siku-blind.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'eval-data/siku-census-784');
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const N = Number(arg('n', 1000)), SEED = Number(arg('seed', 7751));
const frame = JSON.parse(fs.readFileSync(path.join(DIR, 'zongmu-frame.json'), 'utf8'));
function mulberry32(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const rnd = mulberry32(SEED);
const PART = { 經: '經部 (Classics)', 史: '史部 (Histories)', 子: '子部 (Masters)', 集: '集部 (Collections)' };
const cap = (s) => s ? s.replace(/v/g, 'ü').replace(/(^|\s)\S/g, (c) => c.toUpperCase()) : s;
const GLOSS = { 明: 'Ming', 宋: 'Song', 元: 'Yuan', 唐: 'Tang', 漢: 'Han', 晉: 'Jin', 金: 'Jin (Jurchen)', 梁: 'Liang', 周: 'Zhou', 魏: 'Wei', 劉宋: 'Liu Song', 隋: 'Sui', 陳: 'Chen', 齊: 'Qi', 遼: 'Liao', 秦: 'Qin', 蜀: 'Shu', 吳: 'Wu', 五代: 'Five Dynasties', 南唐: 'Southern Tang', 後漢: 'Later Han', 後魏: 'Northern Wei', 北周: 'Northern Zhou', 北齊: 'Northern Qi', 南齊: 'Southern Qi', 後蜀: 'Later Shu', 後周: 'Later Zhou', 南宋: 'Southern Song' };
const drawn = frame.works.map((w) => ({ w, r: rnd() })).sort((a, b) => a.r - b.r).slice(0, N).map(({ w }) => w);
const works = drawn.map((w, i) => ({
  key: `ZH${String(i + 1).padStart(4, '0')}`, frame_key: w.key,
  title_zh: w.title, title_pinyin: cap(w.title_pinyin), author_zh: w.author, author_pinyin: cap(w.author_pinyin),
  dynasty: w.dynasty === '國朝' ? '清 (國朝, Qing)' : w.dynasty ? `${w.dynasty} (${GLOSS[w.dynasty] || '?'})` : null, attributed: w.attributed,
  category: `${PART[w.part]} · ${w.class}`,
  // not shown to the judges; kept for the estimate
  part: w.part, class: w.class, cunmu: w.cunmu, dynasty_group: w.dynasty_group, juan: w.juan,
}));
assert(new Set(works.map((w) => w.frame_key)).size === N, 'duplicate draw');
fs.writeFileSync(path.join(DIR, 'siku-blind.json'), JSON.stringify({ issue: '#784', seed: SEED, frame_n: frame.n, n: N, works }, null, 1));
const tally = (k) => Object.fromEntries([...works.reduce((m, w) => m.set(w[k], (m.get(w[k]) || 0) + 1), new Map())].sort());
console.log(`drew ${N} of ${frame.n} (seed ${SEED}); parts`, tally('part'), 'groups', tally('dynasty_group'), '存目', works.filter((w) => w.cunmu).length);
function assert(c, m) { if (!c) { console.error(m); process.exit(1); } }
