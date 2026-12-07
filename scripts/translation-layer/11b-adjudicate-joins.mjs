#!/usr/bin/env node
/**
 * Phase 11b — a CLI-adjudicated pass over the DOUBTFUL book→work joins of phase 11
 * (#1659). A model reads each pair of titles (our book; the closest USTC edition in
 * the work it joined, plus two other titles there) and says same work / different /
 * unsure. "different" rows become the --reject file phase 11 reads on its next run,
 * which keeps those books out of the title passes. Nothing else is written.
 *
 * PRIOR ART: scripts/catalog-coverage/backfill-ustc-matches.mjs — matches ONE book to
 *   USTC with Gemini tool calls and WRITES books.ustc_id; this only reviews joins the
 *   graph already made, writes a local file, and runs on the subscription.
 *   scripts/eval/picture-derive-1358/judge.mjs — the claude -p call shape (allowlisted
 *   env, no tools, JSON envelope) copied here.
 *   v2#7791 B ("work-grouping precision", agy one pair per call) — same question, a
 *   30-pair measurement, no file the graph reads.
 *
 * Doubtful = a title join (not direct) with cover < 0.5 (--below). Measured 2026-12-03 on a
 * seeded 64-join sample: cover ≥ 0.5 was 32/32 the same work, cover < 0.5 27/32. Model: claude -p --model sonnet on the subscription login
 * (claudeSubscriptionEnv; never an API key) screens; every "different" is read again by
 * --confirm-model (opus) and stands only if it agrees (a first 80-pair Sonnet batch called
 * 3 different, and 2 were plainly the same work). Each item carries a KEY the reply must
 * echo, so a reply that drifted off its item is dropped. Batches of BATCH pairs;
 * resumable — books already in the verdict file are skipped.
 *
 * Reads:  scripts/output/work-graph.jsonl, work-graph-sl-links.jsonl, ustc-latin-editions.jsonl
 * Writes: scripts/output/adjudicated-joins.jsonl  (one verdict per book)
 *         scripts/output/rejected-joins.jsonl     ({book_id} per "different": 11 --reject)
 *
 * Usage: node scripts/translation-layer/11b-adjudicate-joins.mjs [--limit N] [--concurrency 3] [--model sonnet]
 *        node scripts/translation-layer/11-work-graph.mjs --reject scripts/output/rejected-joins.jsonl …
 */
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { claudeSubscriptionEnv } from '../lib/claude-cli-env.mjs';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dir, '../../scripts/output');
const argOf = (f, d) => { const i = process.argv.indexOf(f); return i === -1 ? d : process.argv[i + 1]; };
const LIMIT = Number(argOf('--limit', Infinity));
const CONC = Number(argOf('--concurrency', 3));
const MODEL = argOf('--model', 'sonnet');
const BATCH = Number(argOf('--batch', 40));
const CONFIRM = argOf('--confirm-model', 'opus'); // a "different" stands only if this model says so too
const DOUBT_COVER = Number(argOf('--below', 0.5));
const VERDICTS = path.join(OUT, 'adjudicated-joins.jsonl');
const readJsonl = (p) => fs.readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));

export const isDoubtful = (r) => (r.method === 'title' || r.method === 'anon_title') && r.cover < DOUBT_COVER;

const PROMPT = (cards) => `You check a library catalogue match. Each item pairs one of OUR books (early printed, mostly Latin) with a WORK in the Universal Short Title Catalogue: a group of printed editions of one work. You see the closest edition's author and title, and up to two other titles from the same group.

For each item decide: is our book an edition (any printing or year; with or without commentary; one volume of it) of the SAME WORK as the group?
- "same": same author and same text.
- "different": another work — a different work by the same author, a different author, or a commentary/collection that is clearly a different book from the group's work.
- "unsure": the titles cannot settle it (a title too short or generic to tell).
Name forms vary (Latin, vernacular, genitive, u/v and i/j spellings); that alone is not a difference. Be strict: if the titles name different works, say "different".

${cards}

Answer with ONE JSON object only, no prose: {"verdicts": [{"i": 1, "key": "<the item's KEY>", "v": "same|different|unsure"}, ...]} with one entry per item.`;

function card(k, r, eds, work) {
  const e = eds.get(r.sn) || {};
  const others = (work?.ustc_sns || []).filter((s) => s !== r.sn && eds.has(s)).slice(0, 2).map((s) => eds.get(s).title.slice(0, 160));
  return `ITEM ${k} (KEY ${keyOf(r)})
  ours: ${r.author || '(no author)'} — ${String(r.title).slice(0, 220)}
  catalogue (${work?.ustc_sns?.length || 1} editions): ${e.author_1 || '(no author)'} — ${String(e.title || r.ustc_title || '').slice(0, 220)} (${e.year || '?'})${others.map((o) => `\n    also in group: ${o}`).join('')}`;
}

const keyOf = (r) => String(r.book_id).slice(-5);

function call(prompt, model = MODEL) {
  return new Promise((resolve) => {
    const child = spawn('claude', ['-p', '--model', model, '--setting-sources', 'local', '--disable-slash-commands', '--tools', '',
      '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'], { cwd: OUT, stdio: ['pipe', 'pipe', 'pipe'], env: claudeSubscriptionEnv() });
    let out = '', err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 600e3);
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.stdin.end(prompt);
    child.on('close', (code) => {
      clearTimeout(timer);
      let j = {}; try { j = JSON.parse(out); } catch { /* not JSON */ }
      const text = String(j.result ?? '');
      resolve({ text, code, limit: /usage limit|limit reached|hit your (?:usage )?limit|out of extra usage/i.test(`${j.is_error ? text : ''} ${err}`), err: err.slice(0, 300) });
    });
  });
}

async function main() {
  const links = readJsonl(path.join(OUT, 'work-graph-sl-links.jsonl'));
  const works = new Map(readJsonl(path.join(OUT, 'work-graph.jsonl')).filter((w) => w.sl_books?.length).map((w) => [w.work, w]));
  const eds = new Map(readJsonl(path.join(OUT, 'ustc-latin-editions.jsonl')).map((e) => [e.sn, e]));
  // a verdict is about one PAIR: a rebuilt graph that joins the book to another edition is judged again
  const pairOf = (r) => `${r.book_id}|${r.sn}`;
  const done = new Set(fs.existsSync(VERDICTS) ? readJsonl(VERDICTS).map(pairOf) : []);
  const todo = links.filter(isDoubtful).filter((r) => !done.has(pairOf(r))).slice(0, LIMIT);
  console.log(`doubtful joins: ${links.filter(isDoubtful).length} | already judged ${done.size} | to judge now ${todo.length} (${MODEL}, "different" confirmed by ${CONFIRM}, batch ${BATCH}, ×${CONC})`);
  // one model over a list of links → Map(book_id → verdict); a reply whose KEY does not
  // match its item is dropped as misaligned (the verdict is "missing", judged again next run)
  let stop = false;
  async function judge(list, model, label) {
    const batches = [];
    for (let i = 0; i < list.length; i += BATCH) batches.push(list.slice(i, i + BATCH));
    const got = new Map();
    let next = 0, n = 0, misaligned = 0;
    async function worker() {
      while (!stop && next < batches.length) {
        const b = batches[next++];
        const prompt = PROMPT(b.map((r, k) => card(k + 1, r, eds, works.get(r.work))).join('\n\n'));
        let res, parsed = null;
        for (let attempt = 0; attempt < 2 && !parsed; attempt++) {
          res = await call(prompt, model);
          if (res.limit) { console.error('usage limit reached: stopping'); stop = true; return; }
          const m = res.text.match(/\{[\s\S]*\}/);
          try { parsed = m ? JSON.parse(m[0]).verdicts : null; } catch { parsed = null; }
        }
        if (!Array.isArray(parsed)) { console.error(`batch failed (${res.code}): ${res.err || res.text.slice(0, 200)}`); continue; }
        const byI = new Map(parsed.map((v) => [Number(v.i), v]));
        b.forEach((r, k) => {
          const v = byI.get(k + 1);
          if (!v || String(v.key) !== keyOf(r)) { misaligned++; return; }
          got.set(String(r.book_id), ['same', 'different', 'unsure'].includes(v.v) ? v.v : 'missing');
        });
        n += b.length;
        if (n % (BATCH * 10) === 0 || n === list.length) console.log(`  ${label}: ${n}/${list.length}`);
      }
    }
    await Promise.all(Array.from({ length: CONC }, worker));
    if (misaligned) console.log(`  ${label}: ${misaligned} replies dropped (key mismatch)`);
    return got;
  }
  const first = await judge(todo, MODEL, MODEL);
  const diff = todo.filter((r) => first.get(String(r.book_id)) === 'different');
  const second = CONFIRM && diff.length && !stop ? await judge(diff, CONFIRM, `confirm ${CONFIRM}`) : new Map();
  const rows = todo.filter((r) => first.has(String(r.book_id))).map((r) => {
    const id = String(r.book_id), v1 = first.get(id), v2 = second.get(id) ?? null;
    if (v1 === 'different' && CONFIRM && !v2) return null; // confirmation not reached: judge again next run
    const verdict = v1 !== 'different' || !CONFIRM ? v1 : v2 === 'different' ? 'different' : v2 === 'same' ? 'same' : 'unsure';
    return { book_id: r.book_id, sn: r.sn, work: r.work, score: r.score, cover: r.cover, verdict, screen: v1, confirm: v2, model: MODEL, confirm_model: v2 ? CONFIRM : null, at: new Date().toISOString() };
  }).filter(Boolean);
  if (rows.length) fs.appendFileSync(VERDICTS, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const failed = todo.length - rows.length;
  const all = readJsonl(VERDICTS);
  const latest = new Map(all.map((r) => [String(r.book_id), r]));
  const tally = {}; for (const r of latest.values()) tally[r.verdict] = (tally[r.verdict] || 0) + 1;
  fs.writeFileSync(path.join(OUT, 'rejected-joins.jsonl'), [...latest.values()].filter((r) => r.verdict === 'different').map((r) => JSON.stringify({ book_id: r.book_id, sn: r.sn, reason: 'adjudicated different (#1659)' })).join('\n') + '\n');
  console.log(`verdicts: ${JSON.stringify(tally)} | failed this run ${failed}${stop ? ' | STOPPED at usage limit' : ''}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
