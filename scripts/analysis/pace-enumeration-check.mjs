#!/usr/bin/env node
/**
 * Link and check the #787 pace enumeration: English translations published 1980–2025, listed from publisher and
 * series lists, each linked to a frame work and checked for being the FIRST English translation.
 *
 * PRIOR ART: scripts/analysis/gap-validation-cli-adjudicate.mjs — the per-work grounded read (agy) and the Opus
 * verifier this reuses (same agyCall/tool gate, same lean `claude -p` flags). It reads a blind card for a FRAME
 * work and asks "is there any English translation?"; here the input is a TRANSLATION and the questions are which
 * frame work it renders and whether an earlier English one exists, so the prompt and the reply schema differ.
 * gap-validation-counts.mjs holds the sample-side pace this enumeration corrects (pace-capture-recapture.mjs).
 *
 * Stages (all outputs under --dir, default $JOB_SCRATCH):
 *   --stage build   enum/*.jsonl → rows.json (ids E0001…; frame languages only; pub year 1980–2025 or unknown)
 *   --stage cands   USTC candidate clusters per European row (Supabase ustc_editions, read-only; author tokens, then
 *                   title tokens), Zongmu candidates per Chinese row (zongmu-frame.json) → cands.json
 *   --stage judge   one read per row → judge-<engine>.jsonl (resumable). --engine agy|claude, --model opus,
 *                   --only FILE (a JSON list of ids, e.g. the rows the count rests on), --shard k/K, --concurrency N
 *
 * Writes nothing to Mongo or Supabase.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { agyCall, installToolGate, gateCalls, CLI_SAFE_ARGS } from '../lib/agy-cli.mjs';
import { claudeBlocked } from '../lib/model-limits.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = arg('dir', process.env.JOB_SCRATCH || '.');
const STAGE = arg('stage', 'build');
const ENGINE = arg('engine', 'agy');
const MODEL = arg('model', 'opus');
const CONC = Number(arg('concurrency', 4));
const SHARD = arg('shard', '');
const ONLY = arg('only', '');
const OUT = arg('out', path.join(DIR, `judge-${ENGINE === 'agy' ? 'agy' : MODEL}.jsonl`));
const LANGS = { la: 'Latin', de: 'German', fr: 'French', it: 'Italian', es: 'Spanish', nl: 'Dutch', zh: 'Chinese' };
const rd = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const rdl = (f) => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l)) : [];

// ---------------------------------------------------------------- build
if (STAGE === 'build') {
  const rows = [];
  for (const f of fs.readdirSync(path.join(DIR, 'enum')).filter((f) => f.endsWith('.jsonl')).sort()) {
    for (const r of rdl(path.join(DIR, 'enum', f))) {
      if (!LANGS[r.orig_lang]) continue;
      if (r.pub_year != null && !(r.pub_year >= 1980 && r.pub_year <= 2025)) continue;
      rows.push({ ...r, file: f });
    }
  }
  rows.forEach((r, i) => { r.id = `E${String(i + 1).padStart(4, '0')}`; });
  fs.writeFileSync(path.join(DIR, 'rows.json'), JSON.stringify(rows, null, 1));
  console.log(`rows.json: ${rows.length} rows`);
}

// ---------------------------------------------------------------- candidates
const STOP = new Set(['von', 'van', 'der', 'den', 'des', 'del', 'della', 'delle', 'degli', 'de', 'di', 'da', 'la', 'le', 'du', 'and', 'the', 'saint', 'sister', 'pseudo', 'anonymous', 'various', 'other']);
const toks = (s, min = 4) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().split(/[^a-z]+/).filter((t) => t.length >= min && !STOP.has(t));

if (STAGE === 'cands') {
  const { createClient } = await import('@supabase/supabase-js');
  const sb = createClient(process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const rows = rd('rows.json');
  const zong = JSON.parse(fs.readFileSync(path.join(__dir, 'eval-data/siku-census-784/zongmu-frame.json'), 'utf8')).works;
  const out = fs.existsSync(path.join(DIR, 'cands.json')) ? rd('cands.json') : {};
  const q = async (col, tok, lang) => {
    for (let t = 0; t < 3; t++) {
      const { data, error } = await sb.from('ustc_editions').select('sn,author_1,title,year,work_cluster_id').ilike(col, `%${tok}%`)
        .eq('language_1', lang).gte('year', 1400).lte('year', 1700).order('year').limit(600);
      if (!error) return data;
      await new Promise((r) => setTimeout(r, 2000));
    }
    return [];
  };
  for (const r of rows) {
    if (out[r.id]) continue;
    if (r.orig_lang === 'zh') {
      const han = String(r.orig_title || '').match(/[㐀-鿿]{2,}/g) || [];
      // Title characters, or the author's pinyin (collected works carry other titles: 李賀詩 is 昌谷集 in the Zongmu).
      const py = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z]/g, '');
      const auths = String(r.orig_author || '').split(/[;,&]| and /).map(py).filter((a) => a.length >= 4);
      const hits = zong.filter((w) => han.some((h) => w.title.includes(h) || h.includes(w.title)) || (w.author_pinyin && auths.includes(py(w.author_pinyin))));
      out[r.id] = hits.slice(0, 25).map((w) => ({ key: w.key, title: w.title, author: w.author, dynasty: w.dynasty, part: w.part, class: w.class }));
      continue;
    }
    const lang = LANGS[r.orig_lang];
    let eds = [];
    for (const t of toks(r.orig_author).sort((a, b) => b.length - a.length).slice(0, 2)) eds.push(...await q('author_1', t, lang));
    if (!eds.length) for (const t of toks(r.orig_title, 6).sort((a, b) => b.length - a.length).slice(0, 2)) eds.push(...await q('title', t, lang));
    const by = new Map();
    for (const e of eds) {
      const k = e.work_cluster_id || `sn:${e.sn}`;
      if (!by.has(k)) by.set(k, { cluster: k, author: e.author_1, title: String(e.title || '').slice(0, 160), first_year: e.year, n_eds: 0 });
      by.get(k).n_eds++;
    }
    // Rank clusters by title-token overlap with the row's original and English titles, then by edition count.
    const want = new Set([...toks(r.orig_title, 4), ...toks(r.english_title, 5)]);
    const score = (c) => toks(c.title, 4).filter((t) => want.has(t)).length;
    out[r.id] = [...by.values()].sort((a, b) => score(b) - score(a) || b.n_eds - a.n_eds).slice(0, 30);
    if (Object.keys(out).length % 50 === 0) fs.writeFileSync(path.join(DIR, 'cands.json'), JSON.stringify(out));
  }
  fs.writeFileSync(path.join(DIR, 'cands.json'), JSON.stringify(out));
  const n0 = rows.filter((r) => !(out[r.id] || []).length).length;
  console.log(`cands.json: ${rows.length} rows, ${n0} with no candidate`);
}

// ---------------------------------------------------------------- judge
const card = (r) => [
  `English translation: "${r.english_title}"${r.translator ? `, tr. ${r.translator}` : ''}, ${r.publisher || ''}${r.series ? ` (${r.series}${r.vol ? `, ${r.vol}` : ''})` : ''}, ${r.pub_year ?? 'year not given'}.`,
  `Listed as translating: ${r.orig_author || 'author not given'}, ${r.orig_title || 'original title not given'} (${LANGS[r.orig_lang]}${r.orig_date ? `; ${r.orig_date}` : ''}). Listed extent: ${r.partial || 'not given'}.`,
  `Listing: ${r.listing_url}`,
].join('\n');

function prompt(r, cands) {
  const zh = r.orig_lang === 'zh';
  const lang = LANGS[r.orig_lang];
  const list = (cands || []).map((c, i) => zh
    ? `${i + 1}. [${c.key}] ${c.title} — ${c.author || '?'} (${c.dynasty || '?'}; ${c.part} ${c.class})`
    : `${i + 1}. [${c.cluster}] ${c.author} — ${c.title} (first ${c.first_year}; ${c.n_eds} eds.)`).join('\n') || '(none found)';
  const frame = zh
    ? 'The frame is the Siku Quanshu Zongmu (1782 imperial catalogue, 10,254 titles). Candidate Zongmu entries whose title shares characters with the work:'
    : `The frame is every ${lang}-language edition printed 1400–1700 in the Universal Short Title Catalogue (USTC), grouped into work clusters. Candidate clusters by the same author (or title words):`;
  return `You are checking one entry of a list of English translations published 1980–2025, for a study of how fast early works are being translated into English for the first time.

${card(r)}

${frame}
${list}

Answer five questions. Search the web to check; do not answer from memory where a search can settle it.
1. frame_link: which candidate is the SAME WORK as the text this English translation renders (a translation of part of a work links to the whole work)? Give its id in brackets. If none of the candidates is that work, answer "none" and say in frame_note whether the work was nevertheless ${zh ? 'catalogued in the Zongmu' : `printed in ${lang} between 1400 and 1700`} (true/false/unknown).${zh ? '' : ` If the translation renders a work composed in another language (for example a ${lang} translation of a Latin work, or the English is made from a different-language version), say so in origin.`}
2. origin: "N" if the work was composed in ${lang}; "V" if the ${lang} text is itself a translation of a work composed in another language; "X" if the English is not a translation of this work at all.
3. composition_year_est (integer) and composition_era: "antiquity|medieval|renaissance_early_modern|unknown" (renaissance_early_modern = composed after about 1350).
4. extent of THIS English translation: "complete" | "substantial" (most of the work, or a complete self-contained part such as whole books of it) | "selection" (excerpts).
5. first_english: is this the FIRST published English translation, complete or substantial, of this work? Earlier excerpts or anthology pieces do not count, and neither does an earlier translation of a different work. If an earlier complete or substantial English translation exists, answer false and give its year and citation in earlier. first_english_year = the year of the first complete or substantial English translation of the work (this one's year if it is the first).

Reply with ONE JSON object and nothing else:
{"frame_link": "<id or none>", "frame_note": "<string>", "origin": "N|V|X", "composition_year_est": <integer or null>, "composition_era": "...", "extent": "complete|substantial|selection", "pub_year": <integer: the year of THIS translation>, "first_english": true|false|null, "first_english_year": <integer or null>, "earlier": "<citation of the earliest complete or substantial English translation, or empty>", "evidence_url": "<URL you opened that shows it>", "evidence_strength": "strong|moderate|weak", "queries": ["..."], "reasoning": "<two sentences>"}`;
}

function parse(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0) return null;
  for (const t of [text.slice(a, b + 1), text.slice(a, b) + '"}', text.slice(a, b) + '"]}']) {
    try { const o = JSON.parse(t); if ('frame_link' in o) return o; } catch { /* next */ }
  }
  return null;
}

async function judgeAgy(r, cands) {
  const t0 = Date.now();
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-pace-'));
  const log = installToolGate(ws, { task: 'search' });
  const res = await agyCall(['-p', prompt(r, cands), '--model', 'gemini-3.8-flash-low', ...CLI_SAFE_ARGS], ws);
  const tools = gateCalls(log);
  fs.rmSync(ws, { recursive: true, force: true });
  const row = { id: r.id, engine: 'agy-gemini-3.8-flash-low', date: new Date().toISOString(), wall_s: Math.round((Date.now() - t0) / 1000), tool_calls: tools, raw: res.text };
  if (res.cls) Object.assign(row, { fail: `${res.cls}: ${(res.err || res.text || '').slice(0, 300)}` });
  else Object.assign(row, parse(res.text || '') ?? { fail: 'no JSON in reply' });
  if (!row.fail && !tools.some((t) => t === 'search_web')) row.no_search = true;
  return row;
}

function judgeClaude(r, cands) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('claude', ['-p', prompt(r, cands), '--model', MODEL, '--strict-mcp-config', '--setting-sources', 'local',
      '--disable-slash-commands', '--no-session-persistence', '--tools', 'WebSearch', 'WebFetch', '--allowedTools', 'WebSearch', 'WebFetch',
      '--system-prompt', 'You are a careful bibliographic researcher. Use the tools to search and verify, open the pages you cite, then answer exactly in the requested JSON.',
      '--output-format', 'json'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    const kill = setTimeout(() => p.kill('SIGTERM'), 15 * 60 * 1000);
    p.on('close', (code) => {
      clearTimeout(kill);
      const row = { id: r.id, engine: `claude-${MODEL}`, date: new Date().toISOString(), wall_s: Math.round((Date.now() - t0) / 1000) };
      try {
        const env = JSON.parse(out);
        row.usage = env.usage; row.raw = env.result;
        Object.assign(row, parse(String(env.result || '')) ?? { fail: 'no JSON in reply' });
      } catch { Object.assign(row, { fail: `exit ${code}: ${(err || out).slice(0, 300)}` }); }
      resolve(row);
    });
  });
}

// --stage export: rows + final verdict (Opus where it read the row, else agy) → eval-data/pace-enumeration-787.jsonl.
// A row is COUNTED as a first-English event when: origin N, extent complete|substantial, first_english true with a
// first_english_year in 1980–2025, the work is in the frame (a linked candidate, or the reader says it was printed
// in the language 1400–1700 / catalogued in the Zongmu), and for Latin it was composed after ~1350.
// Strata: latin (window 1480–1620 by the linked cluster's first edition, else by composition year, to match the
// #2684 sample), latin_out (Latin outside that window: reported, not in the estimator), vernacular, chinese.
const VERN = new Set(['de', 'fr', 'it', 'es', 'nl']);
export const isLinked = (v) => {
  const fl = String(v.frame_link ?? 'none').replace(/[[\]]/g, '').trim().toLowerCase();
  return (fl && fl !== 'none' && fl !== 'null') || /\btrue\b/i.test(String(v.frame_note || ''));
};
export function isCounted(r, v) {
  if (!v || v.fail) return null;
  const y = v.first_english_year;
  let ok = v.origin === 'N' && ['complete', 'substantial'].includes(v.extent) && v.first_english === true
    && Number.isInteger(y) && y >= 1980 && y <= 2025 && isLinked(v);
  if (r.orig_lang === 'la') ok = ok && v.composition_era === 'renaissance_early_modern';
  return ok;
}
const norm = (s) => String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9一-鿿]+/g, ' ').trim();

if (STAGE === 'export') {
  const rows = rd('rows.json'), cands = rd('cands.json');
  const last = (files) => { const m = new Map(); for (const f of files) for (const x of rdl(f)) if (!x.fail || !m.has(x.id)) m.set(x.id, x); return m; };
  const agy = last(fs.readdirSync(DIR).filter((f) => /^judge-agy-\d\.jsonl$/.test(f)).map((f) => path.join(DIR, f)));
  const opus = last([path.join(DIR, 'judge-opus.jsonl')]);
  const keep = ['frame_link', 'frame_note', 'origin', 'composition_year_est', 'composition_era', 'extent', 'pub_year', 'first_english', 'first_english_year', 'earlier', 'evidence_url', 'evidence_strength'];
  const pick = (v) => v && !v.fail ? Object.fromEntries(keep.map((k) => [k, v[k] ?? null])) : (v ? { fail: v.fail } : null);
  const out = [];
  for (const r of rows) {
    const a = agy.get(r.id), o = opus.get(r.id);
    const fin = o && !o.fail ? o : a;
    const link = fin && !fin.fail ? String(fin.frame_link ?? 'none').replace(/[[\]]/g, '').trim() : 'none';
    const linkedCand = (cands[r.id] || []).find((c) => (c.cluster || c.key) === link);
    const work_key = link && link.toLowerCase() !== 'none' ? `${r.orig_lang}:${link}` : `${r.orig_lang}:${norm(r.orig_author)}::${norm(r.orig_title).slice(0, 40)}`;
    let stratum = r.orig_lang === 'zh' ? 'chinese' : VERN.has(r.orig_lang) ? 'vernacular' : r.orig_lang === 'la' ? 'latin' : 'other';
    if (stratum === 'latin') {
      const fy = linkedCand?.first_year ?? fin?.composition_year_est ?? null;
      if (fy != null && (fy < 1480 || fy > 1620)) stratum = 'latin_out';
    }
    const counted = isCounted(r, fin);
    out.push({ id: r.id, src: r.src, series: r.series, pub_year_listed: r.pub_year, english_title: r.english_title, translator: r.translator,
      orig_author: r.orig_author, orig_title: r.orig_title, lang: r.orig_lang, listing_url: r.listing_url,
      stratum, work_key, counted, year: counted ? fin.first_english_year : null, comp_year: fin && !fin.fail ? fin.composition_year_est ?? null : null, frame_first_year: linkedCand?.first_year ?? null,
      final_by: o && !o.fail ? 'opus' : (a && !a.fail ? 'agy' : null), agy: pick(a), opus: pick(o),
      agy_counted: isCounted(r, a), opus_counted: o ? isCounted(r, o) : undefined });
  }
  const dest = arg('dest', path.join(__dir, 'eval-data/pace-enumeration-787.jsonl'));
  fs.writeFileSync(dest, out.map((x) => JSON.stringify(x)).join('\n') + '\n');
  const c = (f) => out.filter(f).length;
  console.log(`${out.length} rows → ${dest}; counted ${c((x) => x.counted)}; final by opus ${c((x) => x.final_by === 'opus')}, agy ${c((x) => x.final_by === 'agy')}, none ${c((x) => !x.final_by)}`);
  const both = out.filter((x) => x.opus_counted != null && x.agy_counted != null);
  console.log(`agy vs opus on ${both.length} rows both read: both counted ${c2(both, true, true)}, agy only ${c2(both, true, false)}, opus only ${c2(both, false, true)}, neither ${c2(both, false, false)}`);
  function c2(a, x, y) { return a.filter((r) => r.agy_counted === x && r.opus_counted === y).length; }
}

if (STAGE === 'judge') {
  const rows = rd('rows.json');
  const cands = rd('cands.json');
  const done = new Set(rdl(OUT).filter((x) => !x.fail).map((x) => x.id));
  let todo = rows.filter((r) => !done.has(r.id));
  if (ONLY) { const keep = new Set(JSON.parse(fs.readFileSync(ONLY, 'utf8'))); todo = todo.filter((r) => keep.has(r.id)); }
  if (SHARD) { const [k, K] = SHARD.split('/').map(Number); todo = todo.filter((_, i) => i % K === k - 1); }
  console.log(`${todo.length} to judge with ${ENGINE}${ENGINE === 'claude' ? `/${MODEL}` : ''} → ${OUT}`);
  let i = 0, n = 0, fails = 0;
  const worker = async () => {
    while (i < todo.length) {
      const r = todo[i++];
      if (ENGINE === 'claude') { const b = claudeBlocked({ weeklyMax: 85, sessionMax: 95 }); if (b) { console.log(`STOP: ${b.reason} until ${b.until}`); process.exit(3); } }
      const row = ENGINE === 'agy' ? await judgeAgy(r, cands[r.id]) : await judgeClaude(r, cands[r.id]);
      fs.appendFileSync(OUT, JSON.stringify(row) + '\n');
      n++; if (row.fail) fails++;
      if (/quota|RESOURCE_EXHAUSTED|usage limit|rate limit/i.test(row.fail || '')) { console.log(`STOP: ${row.fail}`); process.exit(3); }
      if (n % 20 === 0) console.log(`${n}/${todo.length} (${fails} fail)`);
    }
  };
  await Promise.all(Array.from({ length: CONC }, worker));
  console.log(`done ${n} (${fails} fail)`);
}
