#!/usr/bin/env node
/**
 * #1304 part 1, step A: the blind WorldCat sample and planned queries for the Chinese frame (Siku Zongmu, census #784).
 * The six-language waves (#954, #1217) measured how much an English record search finds that the census missed; the
 * Chinese frame had 30 works in the first wave and none in the second, so it has no measured blind spot. This builds
 * the inputs; the search runs on the laptop with the TU Delft key (worldcat-check.mjs --frame zh), and the screen and
 * verify steps come after it. It calls no catalogue and writes no production store.
 *
 *   sample    seeded (1304) draw from the census's 1,000 verdicts (eval-data/siku-census-784/siku-final-verdicts.jsonl):
 *             300 negatives (final not_found, no partial English tag, not unsure), allocated to the four 部 in
 *             proportion to the 10,254-work frame (zongmu-frame.json) by largest remainder; and as controls every
 *             census-translated work (final translated, tag N) plus the partial finds that are a standalone English
 *             book (monograph, thesis, selected translation), each with its known English citation. The 30 Chinese
 *             works of the first wave (worldcat-api/works.json) are left out; the second wave had none.
 *   variants  Sonnet (claude -p, subscription, no tools), 15 works a call, blind to role (the card has no verdict and
 *             controls and negatives are shuffled together): title and author in characters, Hanyu Pinyin (spaced,
 *             word-divided as library catalogues file it, and joined), Wade-Giles, a literal English title, and the
 *             English titles a translator would use. Same JSON shape as the wave-2 variants.jsonl plus the new fields.
 *   queries   deterministic: 4-8 WorldCat query strings per work in the form worldcat-check.mjs sends (kw:/au: terms
 *             ANDed; the English limit is the inLanguage=eng parameter, added by the fetcher, as in both waves).
 *
 * PRIOR ART: scripts/analysis/translation-gap-paper-954/worldcat-wave2-sample.py (the second draw: six languages,
 * "Chinese none", Python over the works file, not the Siku verdicts) and scripts/analysis/translation-gap-g-831/
 * offline-probe.mjs (the variants stage; its prompt and claude -p call shape are reused here, its card has no Wade-Giles
 * or literal-English field and its query builder is OpenAlex's). worldcat-check.mjs queriesFor() builds three or four
 * queries from the European fields and would send pinyin as one surname; the planned queries replace it for this frame.
 *
 * Usage: node scripts/analysis/translation-gap-paper-954/worldcat-zh-sample.mjs --stage sample|variants|queries [--concurrency 3]
 * Writes scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-zh/{probe-sample,control-sample,sample,
 * variants,planned-queries}.jsonl, controls.json and draw.json. works.json and answer-key.json are then written by
 * worldcat-check.mjs --frame zh --build-only --out <that dir>.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { makeRng } from '../../eval/lib/paired-stats.mjs';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');
const SIKU = path.join(REPO, 'scripts/analysis/eval-data/siku-census-784');
const W1 = path.join(REPO, 'scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api');
const W2 = path.join(REPO, 'scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-wave2');
const OUT = path.join(REPO, 'scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-zh');
const SEED = 1304, N_NEG = 300, MAX_CTRL = 40, CONC = Number(arg('concurrency', 3));
const readj = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const writej = (f, rows) => fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.mkdirSync(OUT, { recursive: true });

function shuffle(a, rnd) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// ---- sample
function sample() {
  const verdicts = readj(path.join(SIKU, 'siku-final-verdicts.jsonl'));
  const cards = new Map(JSON.parse(fs.readFileSync(path.join(SIKU, 'siku-blind.json'), 'utf8')).works.map((w) => [w.key, w]));
  const enriched = new Map(JSON.parse(fs.readFileSync(path.join(SIKU, 'siku-recall-blind.json'), 'utf8')).works.map((w) => [w.key, w]));
  const types = new Map(JSON.parse(fs.readFileSync(path.join(SIKU, 'translation-types.json'), 'utf8')).rows.map((r) => [r.key, r]));
  const frame = JSON.parse(fs.readFileSync(path.join(SIKU, 'zongmu-frame.json'), 'utf8')).works;
  const taken = new Set([W1, W2].flatMap((d) => JSON.parse(fs.readFileSync(path.join(d, 'works.json'), 'utf8')))
    .filter((w) => w.lang === 'chinese').map((w) => w.key));
  // The census keys (ZH0001..) are the same keys the first wave used; check that before trusting the exclusion.
  const v1 = new Map(verdicts.map((v) => [v.key, v]));
  const w1zh = JSON.parse(fs.readFileSync(path.join(W1, 'works.json'), 'utf8')).filter((w) => w.lang === 'chinese');
  const mismatch = w1zh.filter((w) => v1.get(w.key)?.title_zh !== w.title);
  if (mismatch.length) throw new Error(`first-wave Chinese keys do not match the census: ${mismatch.map((w) => w.key).join(', ')}`);

  const row = (v, kind) => {
    const c = cards.get(v.key) || {}, e = enriched.get(v.key) || {};
    return { key: v.key, lang: 'chinese', pool: null, wave: 'zh', frame_key: v.frame_key, author: v.author_zh || '',
      author_pinyin: c.author_pinyin || null, title: v.title_zh, title_pinyin: c.title_pinyin || null, titles: [v.title_zh, ...(e.alt_titles || [])],
      print_year: null, dynasty: v.dynasty, dynasty_group: v.dynasty_group, part: v.part, class: v.class, category: c.category || null,
      attributed: c.attributed ?? null, weight: null, ...(e.author_style_names?.length ? { author_style_names: e.author_style_names } : {}) };
  };

  // negatives: allocation by the frame's 部, largest remainder
  const frameN = frame.length, byPart = {};
  for (const w of frame) byPart[w.part] = (byPart[w.part] || 0) + 1;
  const quota = Object.fromEntries(Object.entries(byPart).map(([p, n]) => [p, Math.floor(N_NEG * n / frameN)]));
  const rem = Object.entries(byPart).map(([p, n]) => [p, N_NEG * n / frameN - quota[p]]).sort((a, b) => b[1] - a[1]);
  for (let i = 0, left = N_NEG - Object.values(quota).reduce((a, b) => a + b, 0); i < left; i++) quota[rem[i][0]]++;
  const negPool = verdicts.filter((v) => v.final === 'not_found' && v.tag == null && !taken.has(v.key));
  const rnd = makeRng(SEED);
  const neg = [], poolByPart = {};
  for (const p of Object.keys(quota).sort()) {
    const pool = negPool.filter((v) => v.part === p).sort((a, b) => a.key.localeCompare(b.key));
    poolByPart[p] = pool.length;
    if (pool.length < quota[p]) throw new Error(`part ${p}: pool ${pool.length} < quota ${quota[p]}`);
    neg.push(...shuffle(pool, rnd).slice(0, quota[p]).sort((a, b) => a.key.localeCompare(b.key)));
  }

  // controls: every census-translated work, then the standalone-book partial finds
  const STANDALONE = new Set(['monograph', 'thesis']);
  const ctrlRows = verdicts.filter((v) => !taken.has(v.key)).map((v) => ({ v, t: types.get(v.key) })).filter(({ v, t }) =>
    (v.final === 'translated' && v.tag === 'N') ||
    (v.tag === 'partial' && t && (t.type === 'abridged_or_adaptation' || STANDALONE.has(t.where)) && !/snippet only/i.test(t.basis)));
  const tier = ({ v, t }) => v.tag === 'N' ? (t?.type === 'abridged_or_adaptation' ? 'substantial' : 'complete') : 'partial_book';
  const order = { complete: 0, substantial: 1, partial_book: 2 };
  const ctrl = ctrlRows.sort((a, b) => order[tier(a)] - order[tier(b)] || a.v.key.localeCompare(b.v.key)).slice(0, MAX_CTRL);
  const controls = ctrl.map(({ v, t }) => ({ key: v.key, title_zh: v.title_zh, author_zh: v.author_zh, part: v.part, tier: tier({ v, t }),
    type: t?.type || null, translator: v.translator || null, first_english_year: v.first_english_year ?? t?.first_year ?? null,
    best_year: t?.best_year ?? null, citation: t?.basis || v.prior, source: v.first_english_source || null }));

  const negRows = neg.map((v) => row(v, 'negative')), ctrlRowsOut = ctrl.map(({ v }) => row(v, 'control'));
  writej(path.join(OUT, 'probe-sample.jsonl'), negRows);
  writej(path.join(OUT, 'control-sample.jsonl'), ctrlRowsOut);
  writej(path.join(OUT, 'sample.jsonl'), shuffle([...negRows, ...ctrlRowsOut], makeRng(SEED + 1)));   // unlabelled: the variants stage reads this
  fs.writeFileSync(path.join(OUT, 'controls.json'), JSON.stringify(controls, null, 1));
  const draw = { issue: '#1304', parent: ['#954', '#784'], seed: SEED, generated: new Date().toISOString().slice(0, 10),
    census: 'siku-census-784/siku-final-verdicts.jsonl (n=1,000, seed 7751, a uniform draw of the frame)', frame_n: frameN, frame_by_part: byPart,
    excluded_first_wave: [...taken].sort(), negatives: { rule: 'final not_found, tag null (no partial English find), not unsure', n: neg.length,
      quota_by_part: quota, pool_by_part: poolByPart, pool: negPool.length },
    controls: { rule: 'final translated tag N (all), then partial finds that are a standalone English book (monograph, thesis or selected translation; not snippet-only); max 40',
      n: controls.length, by_tier: controls.reduce((m, c) => ({ ...m, [c.tier]: (m[c.tier] || 0) + 1 }), {}),
      note: 'the census found 27 N works in 1,000; 5 were first-wave controls, so 22 remain, short of 40' } };
  fs.writeFileSync(path.join(OUT, 'draw.json'), JSON.stringify(draw, null, 1));
  console.log(JSON.stringify(draw.negatives), JSON.stringify(draw.controls.by_tier));
}

// ---- variants (Sonnet, subscription, blind to role)
function claude(prompt, model) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('claude', ['-p', prompt, '--model', model, '--strict-mcp-config', '--setting-sources', 'local',
      '--disable-slash-commands', '--no-session-persistence', '--tools', '',
      '--system-prompt', 'You are a careful sinologist and bibliographer. Answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 15 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      try { const env = JSON.parse(out); resolve({ text: String(env.result || ''), wall_s: Math.round((Date.now() - t0) / 1000) }); }
      catch { resolve({ fail: `exit ${code}: ${(err || out).slice(0, 300)}` }); }
    });
  });
}
const parseArr = (t) => { const a = t.indexOf('['), b = t.lastIndexOf(']'); try { return a >= 0 ? JSON.parse(t.slice(a, b + 1)) : null; } catch { return null; } };
async function pool(items, fn) { let i = 0; await Promise.all(Array.from({ length: CONC }, async () => { while (i < items.length) await fn(items[i++]); })); }
const card = (w) => `${w.key} | ${w.title}${w.titles.length > 1 ? ` (also: ${w.titles.slice(1).join(', ')})` : ''} | frame pinyin "${w.title_pinyin || ''}" | author ${w.author || 'anonymous'}${w.author_pinyin ? ` (frame pinyin "${w.author_pinyin}")` : ''}${w.author_style_names ? ` ${w.author_style_names.join(' ')}` : ''} | ${w.dynasty || 'dynasty not given'} | ${w.category || w.part + ' ' + w.class}`;

async function variants() {
  const sample = readj(path.join(OUT, 'sample.jsonl'));
  const OUTF = path.join(OUT, 'variants.jsonl');
  const done = new Set(readj(OUTF).map((r) => r.key));
  const todo = sample.filter((w) => !done.has(w.key));
  const batches = []; for (let i = 0; i < todo.length; i += 15) batches.push(todo.slice(i, i + 15));
  console.log(`variants: ${todo.length} works in ${batches.length} calls`);
  await pool(batches, async (b) => {
    const prompt = `For each work below, from the Siku Quanshu Zongmu (the 18th-century imperial catalogue of Chinese books), give the NAME and TITLE forms under which an English translation or an English-language scholarly study of it would be catalogued in a library. Do not say whether a translation exists; give forms only.

Notes:
- The frame pinyin is machine-made and can be wrong on polyphonic characters (e.g. 說 shuo, 樂 yue/le, 傳 zhuan, 長 chang); correct it.
- The author field is the catalogue's lead and may carry an office, place or courtesy name before the personal name (e.g. "東楚湯垕君載" is Tang Hou); give the person's usual name. "anonymous" means none; then surname and author fields are empty.
- title_pinyin: Hanyu Pinyin without tones, word-divided as US library catalogues (ALA-LC) file it, e.g. "Dongjing meng hua lu", "Huainanzi", "Zhou bi suan jing". title_pinyin_joined: the same with no spaces, e.g. "Dongjingmenghualu".
- title_wade_giles / author_wade_giles: Wade-Giles with apostrophes and ü, hyphenating syllables within a given name, e.g. "T'ai hsüan ching", "Yang Hsiung".
- title_literal: a literal English rendering of the title. english_titles: up to 3 titles a translator would plausibly use (not the literal one).

WORKS:
${b.map(card).join('\n')}

Reply with ONE JSON array, one object per work, and nothing else:
[{"key": "<key>", "surname": "<pinyin surname, or empty if anonymous>", "author_zh": "<the person's name in characters, or empty>", "author_pinyin": "<e.g. Liu Daochun, or empty>", "author_wade_giles": "<e.g. Liu Tao-ch'un, or empty>", "author_variants": ["<up to 4 forms: pinyin, Wade-Giles, characters, a common English or courtesy-name form>"], "title_zh": "<title in characters>", "title_pinyin": "<word-divided>", "title_pinyin_joined": "<joined>", "title_wade_giles": "<Wade-Giles>", "title_literal": "<literal English>", "short_title": "<the title in characters>", "latin_title": "", "english_titles": ["<up to 3>"], "keywords": ["<2-3 distinctive content words, in English>"], "subject": "<one English subject word a catalogue would use: poetry, history, medicine, ritual, painting, Taoism, Confucianism, Buddhism, mathematics, geography, music, law, philosophy, essays, ...>"}]`;
    const r = await claude(prompt, 'sonnet');
    const arr = r.text ? parseArr(r.text) : null;
    if (!Array.isArray(arr)) { console.log(`variants FAIL ${b[0].key}: ${r.fail || r.text?.slice(0, 200)}`); return; }
    let n = 0;
    for (const v of arr) if (b.some((w) => w.key === v.key) && !done.has(v.key)) { fs.appendFileSync(OUTF, JSON.stringify({ ...v, model: 'claude-sonnet' }) + '\n'); done.add(v.key); n++; }
    console.log(`variants ok ${b[0].key}.. (${n}/${b.length}) ${r.wall_s}s`);
  });
  const left = sample.filter((w) => !done.has(w.key)).length;
  console.log(left ? `${left} works still without variants; run the stage again` : 'all works have variants');
}

// ---- queries (deterministic from the variants)
// The fetcher's clean() strips these; here they are stripped before a token is built, so that the string written in
// planned-queries.jsonl is exactly the string sent. Apostrophes (Wade-Giles aspiration) stay inside quoted phrases.
const strip = (s) => String(s || '').replace(/["():;,.?!\[\]·・]/g, ' ').replace(/\s+/g, ' ').trim();
const tokens = (s, min = 1) => strip(s).split(' ').filter((t) => t.length >= min);
const phraseOrToken = (s) => { const t = strip(s); return t.includes(' ') || t.includes("'") ? `"${t}"` : t; };
const STOP = new Set(['the', 'of', 'and', 'on', 'a', 'an', 'in', 'to', 'for', 'from', 'with', 'by', 'at', 'records', 'record', 'collected', 'works', 'book', 'notes']);
const engWords = (s) => tokens(s, 4).filter((t) => !STOP.has(t.toLowerCase()));
function commonWord(titles) {
  const n = new Map(), first = [];
  for (const t of titles) for (const w of new Set(engWords(t).map((x) => x.toLowerCase()))) { if (!n.has(w)) first.push(w); n.set(w, (n.get(w) || 0) + 1); }
  const best = first.sort((a, b) => n.get(b) - n.get(a))[0];   // stable sort: ties keep first-seen order
  return best ? best[0].toUpperCase() + best.slice(1) : null;
}

function queriesFor(w, v) {
  const out = [], add = (type, q) => { if (q && !out.some((x) => x.q === q)) out.push({ key: w.key, type, q }); };
  const tz = strip(v.title_zh || w.title).replace(/ /g, '');
  const py = tokens(v.title_pinyin), pyJoined = strip(v.title_pinyin_joined).replace(/ /g, '');
  const au = tokens(v.author_pinyin), auWg = strip(v.author_wade_giles);
  const lit = engWords(v.title_literal);
  const subject = strip(v.subject).split(' ')[0];
  // 1 pinyin title, word-divided, every word ANDed (catalogues file the romanised title word by word)
  if (py.length) add('pinyin_title', py.map((t) => `kw:${t}`).join(' AND '));
  // 2 pinyin title joined, when it is short enough to be how English writers cite it (Huainanzi, Shitong)
  if (pyJoined && py.length > 1 && pyJoined.length <= 14) add('pinyin_joined', `kw:${pyJoined}`);
  // 3 Wade-Giles title as one phrase (apostrophes and hyphens make single tokens unsafe)
  if (v.title_wade_giles) add('wade_giles_title', `kw:${phraseOrToken(v.title_wade_giles)}`);
  // 4 the title in characters (an English book with a parallel Chinese title carries it)
  if (tz) add('characters_title', `kw:"${tz}"`);
  if (au.length) {
    // 5 author + ONE English-title word: the word most of the English renderings share (ties by order). The author's
    // full name is the anchor, so one word is about as narrow as the six-language waves' surname + two words, and a
    // second guessed word would drop a translation whose real title differs from both guesses.
    const common = commonWord([...(v.english_titles || []), v.title_literal]);
    if (common) add('author_english_title', [...au.map((t) => `kw:${t}`), `kw:${common}`].join(' AND '));
    // 6 author alone with a subject word
    if (subject) add('author_subject', `${au.map((t) => `au:${t}`).join(' AND ')} AND kw:${subject}`);
    // 7 Wade-Giles author + the same word, for pre-pinyin translations (Legge, Giles, Acker, Hirth); skipped when the
    // Wade-Giles form is the pinyin one (Liu An), where it repeats query 5
    if (auWg && common && strip(auWg).toLowerCase() !== au.join(' ').toLowerCase()) add('wade_giles_author_title', `kw:${phraseOrToken(auWg)} AND kw:${common}`);
  } else {
    // anonymous: the English title words carry the search, with the pinyin head word as anchor
    const eng0 = engWords((v.english_titles || [])[0]);   // one rendering's words, not a mix of three renderings
    if (eng0.length >= 2) add('english_title', eng0.slice(0, 3).map((t) => `kw:${t}`).join(' AND '));
    if (lit.length >= 2) add('literal_title', lit.slice(0, 3).map((t) => `kw:${t}`).join(' AND '));
    // the longest pinyin word (a one-syllable word like "Zi" matches everything) with the subject word
    const head = [...py].sort((a, b) => b.length - a.length)[0];
    if (head && head.length >= 4 && subject) add('pinyin_subject', `kw:${head} AND kw:${subject}`);
  }
  return out.slice(0, 8);
}

function queries() {
  const sample = readj(path.join(OUT, 'sample.jsonl'));
  const V = new Map(readj(path.join(OUT, 'variants.jsonl')).map((v) => [v.key, v]));
  const missing = sample.filter((w) => !V.has(w.key));
  if (missing.length) { console.error(`${missing.length} works have no variants (${missing.slice(0, 5).map((w) => w.key).join(', ')})`); process.exit(1); }
  const rows = sample.flatMap((w) => queriesFor(w, V.get(w.key)));
  writej(path.join(OUT, 'planned-queries.jsonl'), rows);
  const per = new Map(); for (const r of rows) per.set(r.key, (per.get(r.key) || 0) + 1);
  const counts = [...per.values()];
  const byType = rows.reduce((m, r) => ({ ...m, [r.type]: (m[r.type] || 0) + 1 }), {});
  console.log(`${rows.length} queries for ${per.size} works (min ${Math.min(...counts)}, max ${Math.max(...counts)} a work)`, JSON.stringify(byType));
}

const STAGE = ({ sample, variants, queries })[arg('stage')];
if (!STAGE) { console.error('usage: --stage sample|variants|queries'); process.exit(2); }
await STAGE();
