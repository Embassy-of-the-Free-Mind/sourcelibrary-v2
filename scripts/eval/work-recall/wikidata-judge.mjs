#!/usr/bin/env node
/**
 * wikidata-judge.mjs — blind judge for the Wikidata work pilot (#1704): is this Wikidata item the WORK our cluster holds?
 *
 * PRIOR ART: scripts/eval/work-recall/judge.mjs — the same lean `claude -p` subscription call and the
 * work-identity-gold-rubric relations, but it judges book-vs-book from catalogue fields with Sonnet; this one judges
 * a cluster against a Wikidata ITEM (label, aliases, author, date, description, P31) with our title-page OCR in the
 * packet, on Opus with thinking off, and plants known-wrong and known-right pairs among the real ones.
 *
 *   prep   node --env-file=.env.production.local wikidata-judge.mjs prep <resolveDir> <outDir> [--arm A] [--high 150] [--medium 50] [--wrong 40] [--right 20] [--seed 1704]
 *   run    node wikidata-judge.mjs run <outDir> [--per 6] [--conc 3]
 *
 * prep writes judge-packets.jsonl (what the judge sees: opaque pair id, our side, the item — never the matcher's
 * tier, score, arm or stratum) and judge-key.jsonl (pid → stratum, cluster, QID, per-arm tiers; for the scorer only).
 * Strata: `high`, `medium` (uniform seeded draws from the chosen arm's HIGH / MEDIUM proposals), `planted_wrong` (same
 * author, a different work of theirs, preferring one that shares a title word — the judge must say different),
 * `known_right` (a positive-control cluster against the QID we already hold — the judge should say same work).
 * run calls `claude -p --model opus` (subscription env, MAX_THINKING_TOKENS=0, no tools), packets in a seeded
 * shuffle so strata interleave, and appends {pid, rel, why, model} to judge-out.jsonl; it resumes.
 * Reads only. Writes nothing to Mongo or Wikidata.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { claudeSubscriptionEnv } from '../../lib/claude-cli-env.mjs';
import { makeRng } from '../lib/paired-stats.mjs';
import { ARMS, tok, entities } from '../../lib/wikidata-work-match.mjs';

const [mode, ...rest] = process.argv.slice(2);
const opt = (k, d) => (rest.includes(k) ? rest[rest.indexOf(k) + 1] : d);
const readJsonl = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const writeJsonl = (f, rows) => fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
const RELS = ['same_work', 'translation', 'part', 'volume', 'different', 'unsure'];

function sample(xs, n, rng) { const a = [...xs]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a.slice(0, n); }
const stripOcr = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/[#*>_`|-]{1,}/g, ' ').replace(/\s+/g, ' ').trim();

async function prep() {
  const [resolveDir, outDir] = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && rest[i - 1].startsWith('--')));
  const ARM = opt('--arm', 'en'); if (!ARMS.includes(ARM)) throw new Error(`--arm must be one of ${ARMS}`);
  const rng = makeRng(+opt('--seed', 1704));
  fs.mkdirSync(outDir, { recursive: true });
  const props = readJsonl(path.join(resolveDir, 'proposals.jsonl'));
  const pos = readJsonl(path.join(resolveDir, 'positive-control.jsonl'));
  const ents = new Map(readJsonl(path.join(resolveDir, 'wd-entities.jsonl')).map((e) => [e.qid, e]));
  const { items } = JSON.parse(fs.readFileSync(path.join(resolveDir, 'wd-author-items.json'), 'utf8'));
  const worksOf = (a) => (items[a] || []).filter((i) => !i.edition).map((i) => ents.get(i.qid)).filter((e) => e && (e.en || e.la));

  const pairs = [];
  const add = (stratum, r, qid) => pairs.push({ stratum, work_id: r.work_id, qid, author_qid: r.author_qid,
    tiers: r.arms ? Object.fromEntries(ARMS.map((a) => [a, r.arms[a].qid === qid ? r.arms[a].tier : null])) : null });
  const hi = props.filter((r) => r.arms[ARM].tier === 'HIGH'), me = props.filter((r) => r.arms[ARM].tier === 'MEDIUM');
  for (const r of sample(hi, +opt('--high', 150), rng)) add('high', r, r.arms[ARM].qid);
  for (const r of sample(me, +opt('--medium', 50), rng)) add('medium', r, r.arms[ARM].qid);
  // planted wrong: same author, another of their works; a title-word overlap makes it a real test, not a giveaway
  let planted = 0;
  for (const r of sample([...hi, ...me], hi.length + me.length, rng)) {
    if (planted >= +opt('--wrong', 40)) break;
    const proposed = ents.get(r.arms[ARM].qid);
    const others = worksOf(r.author_qid).filter((w) => w.qid !== proposed?.qid && (w.en || w.la) !== (proposed?.en || proposed?.la));
    if (!others.length) continue;
    const bt = new Set(r.titles.flatMap((t) => [...tok(t)]));
    const overlap = others.filter((w) => [...tok(`${w.en || ''} ${w.la || ''}`)].some((x) => bt.has(x)));
    const pick = (overlap.length ? overlap : others)[Math.floor(rng() * (overlap.length || others.length))];
    add('planted_wrong', r, pick.qid); planted++;
  }
  for (const r of sample(pos.filter((p) => p.known_in_candidates), +opt('--right', 20), rng)) add('known_right', { ...r, titles: [] }, r.work_id);

  // our side, from Mongo (read-only): catalogue fields + one title-page OCR excerpt
  const { MongoClient } = await import('mongodb');
  const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect(); const db = mc.db('bookstore');
  const workIds = [...new Set(pairs.map((p) => p.work_id))];
  const books = await db.collection('books').find({ work_id: { $in: workIds }, visible: true, pages_count: { $gt: 0 } },
    { projection: { _id: 0, id: 1, title: 1, work_id: 1, work_title: 1, author: 1, author_id: 1, year: 1, published: 1, language: 1, publisher: 1, place_published: 1, pages_count: 1 } }).toArray();
  const authorIds = [...new Set(books.map((b) => b.author_id).filter(Boolean))];
  const authors = new Map((await db.collection('authors').find({ _id: { $in: authorIds } }, { projection: { canonical_name: 1, wikidata_birth_year: 1, wikidata_death_year: 1 } }).toArray()).map((a) => [a._id, a]));
  const ocrOf = new Map();
  for (const wid of workIds) {
    for (const b of books.filter((x) => x.work_id === wid).slice(0, 3)) {
      const pages = await db.collection('pages').find({ book_id: b.id, page_number: { $lte: 12 } }, { projection: { page_number: 1, page_type: 1, 'ocr.data': 1 } }).sort({ page_number: 1 }).toArray();
      const tp = pages.find((p) => p.page_type === 'title-page' || /<page-type>title-page/.test(p.ocr?.data || '')) || pages.find((p) => stripOcr(p.ocr?.data).length >= 100);
      if (tp) { ocrOf.set(wid, { book_id: b.id, page: tp.page_number, text: stripOcr(tp.ocr.data).slice(0, 700) }); break; }
    }
  }
  await mc.close();

  // the Wikidata side: labels for P31 classes and P50 authors (one more read)
  const allQ = [...new Set(pairs.map((p) => p.qid))];
  const missing = allQ.filter((q) => !ents.has(q));
  if (missing.length) for (const [q, e] of (await entities(missing)).ents) ents.set(q, e);
  const aux = [...new Set(allQ.flatMap((q) => [...(ents.get(q)?.p31 || []), ...(ents.get(q)?.p50 || []), ...(ents.get(q)?.p629 || []), ...(ents.get(q)?.p361 || [])]))];
  const auxE = (await entities(aux)).ents;
  const lab = (q) => auxE.get(q)?.en || auxE.get(q)?.la || q;

  const packets = [], key = [];
  const pids = sample(pairs.map((_, i) => i), pairs.length, rng);
  pids.forEach((i, n) => {
    const p = pairs[i]; const pid = `P${String(n + 1).padStart(3, '0')}`;
    const bs = books.filter((b) => b.work_id === p.work_id); const a = authors.get(bs[0]?.author_id);
    const e = ents.get(p.qid) || {};
    packets.push({ pid,
      ours: { author: a?.canonical_name || bs[0]?.author, author_dates: [a?.wikidata_birth_year, a?.wikidata_death_year].filter(Boolean).join('–') || null,
        uniform_title: bs.find((b) => b.work_title)?.work_title || null,
        books: bs.slice(0, 5).map((b) => ({ title: String(b.title || '').slice(0, 220), year: b.year || b.published || null, language: b.language, place: b.place_published || null, pages: b.pages_count })),
        n_books: bs.length, title_page_ocr: ocrOf.get(p.work_id)?.text || null },
      wikidata: { qid: p.qid, label_en: e.en || null, label_la: e.la || null, aliases: (e.aliases || []).slice(0, 8), title_p1476: e.p1476 || [],
        description: e.desc || null, instance_of: (e.p31 || []).map(lab), authors: (e.p50 || []).map(lab), date: e.date || null,
        edition_of: (e.p629 || []).map(lab), part_of: (e.p361 || []).map(lab) } });
    key.push({ pid, ...p, ocr: ocrOf.get(p.work_id) || null });
  });
  writeJsonl(path.join(outDir, 'judge-packets.jsonl'), packets);
  writeJsonl(path.join(outDir, 'judge-key.jsonl'), key);
  const by = key.reduce((m, k) => ({ ...m, [k.stratum]: (m[k.stratum] || 0) + 1 }), {});
  console.log(JSON.stringify({ arm: ARM, pool: { high: hi.length, medium: me.length }, packets: packets.length, by_stratum: by, with_ocr: key.filter((k) => k.ocr).length }));
}

const RULES = `You compare one work held by our library (one or more scanned early printed books, with catalogue fields and the OCR of a title page) with ONE Wikidata item, and name their relation. Pick exactly one:
- same_work: the Wikidata item is the work our books are editions or printings of, in the same language (or the item is language-neutral).
- translation: our books are the same work in another language (a translation of the item's work, or the original of a work the item describes in translation).
- part: one holds only part of the other: our books hold one book, section or treatise of the item's work, or the item is one text inside a larger collection our books hold.
- volume: one volume of a multi-volume work against the whole set or another volume.
- different: a different work, including another work by the same author, a commentary on or reply to the work, and works that merely share a generic title word.
- unsure: the records do not let you decide.
Wikidata lists many works per author, so the same author is not evidence of the same work. Decide from what the titles and the title page actually name. Prefer unsure over a confident wrong call. The OCR may contain reading errors; uniform_title is written by our system and may be wrong.`;

function runClaude(prompt) {
  return new Promise((res) => {
    const c = spawn('claude', ['-p', '--model', 'opus', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--setting-sources', 'local',
      '--disable-slash-commands', '--no-session-persistence', '--system-prompt', 'You are a careful rare-books cataloguer. Answer only with the requested JSON array.'],
    { stdio: ['pipe', 'pipe', 'pipe'], env: claudeSubscriptionEnv(process.env, { MAX_THINKING_TOKENS: '0' }) });
    let o = '', e = ''; c.stdout.on('data', (d) => (o += d)); c.stderr.on('data', (d) => (e += d)); c.on('close', (code) => res({ code, o, e })); c.stdin.end(prompt);
  });
}

async function run() {
  const outDir = rest.find((a) => !a.startsWith('--'));
  const PER = +opt('--per', 6), CONC = +opt('--conc', 3);
  const packets = readJsonl(path.join(outDir, 'judge-packets.jsonl'));
  const outF = path.join(outDir, 'judge-out.jsonl');
  const done = new Set(fs.existsSync(outF) ? readJsonl(outF).map((r) => r.pid) : []);
  const todo = packets.filter((p) => !done.has(p.pid));
  const batches = []; for (let i = 0; i < todo.length; i += PER) batches.push(todo.slice(i, i + PER));
  const w = fs.createWriteStream(outF, { flags: 'a' }); let bi = 0, fails = 0;
  async function worker() {
    while (bi < batches.length) {
      const n = bi++; const b = batches[n];
      const prompt = `${RULES}\n\nFor each PAIR output one object. Output ONLY a JSON array: [{"pair":"<id>","rel":"<${RELS.join('|')}>","why":"<15 words max>"}].\n\n` +
        b.map((p) => `PAIR ${p.pid}\nOURS: ${JSON.stringify(p.ours)}\nWIKIDATA: ${JSON.stringify(p.wikidata)}`).join('\n\n');
      let parsed = null, model = null;
      for (let a = 0; a < 2 && !parsed; a++) {
        const r = await runClaude(prompt);
        try {
          const env = JSON.parse(r.o); const txt = env.result || ''; model = Object.keys(env.modelUsage || {}).join(',') || null;
          if (/usage limit|rate limit/i.test(txt) && !txt.includes('[')) { console.error('LIMIT', txt.slice(0, 200)); process.exit(3); }
          parsed = JSON.parse(txt.slice(txt.search(/\[\s*\{/), txt.lastIndexOf(']') + 1));
        } catch { console.error('parse fail', r.code, (r.o || r.e).slice(0, 300)); }
      }
      if (!parsed) { fails++; continue; }
      for (const p of b) { const j = parsed.find((x) => x.pair === p.pid); if (j && RELS.includes(j.rel)) w.write(JSON.stringify({ pid: p.pid, rel: j.rel, why: j.why, model }) + '\n'); }
      console.log(`batch ${n + 1}/${batches.length}`);
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker)); w.end(); console.log(`done fails=${fails}`);
}

if (mode === 'prep') await prep(); else if (mode === 'run') await run();
else { console.error('usage: wikidata-judge.mjs prep <resolveDir> <outDir> [...] | run <outDir> [...]'); process.exit(2); }
