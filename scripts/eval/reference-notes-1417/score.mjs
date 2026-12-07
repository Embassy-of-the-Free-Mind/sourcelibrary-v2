#!/usr/bin/env node
// PRIOR ART: scripts/eval/notes-step-7965/score-v4.mjs (and score-v3) score the notes a prompt WROTE, through a blind
// judge's verdict on each; none counts the reference notes a prompt MISSED, which is what this set is for (#1417).
// notes-layer-5942/align.mjs follows an anchor across a rewrite (word diff), not across two note lists on one text.
/**
 * DRAFT scorer for the #1417 reference notes. It has not been run against any prompt (#1417: scoring is the next
 * step, after Derek has seen the set). Offline, no model call, no DB.
 *
 * Input: a prompt's notes on the same pages, one JSON object per line:
 *   { "slug": "sala-31", "anchor": "chemical Cerberus", "body": "..." }   (or page_id instead of slug)
 * The anchor must be words of the page's English as stored in pages.json (`english`). A note whose anchor is not
 * found there is reported as unanchored and cannot catch anything.
 *
 * Matching, per page:
 *   1. Anchor area: the prompt note's anchor span lies within WINDOW characters of the reference anchor span
 *      (overlap counts as distance 0).
 *   2. Same point: a cheap lexical proxy, the share of the reference note's KEY TERMS (capitalised words, numbers,
 *      source_word tokens, words of 6+ letters that are not common English) found in the prompt note's body.
 *      key-term recall >= POINT (default 0.34) -> "caught"; anchor near but below POINT -> "near_only" (needs a judge).
 *   The lexical proxy is a draft. The intended final form sends every near_only pair (and a sample of caught pairs)
 *   to a blind judge with the page image; `--packets=<dir>` writes those pairs as judge packets and runs nothing.
 *
 * Output (stdout, JSON): caught / near_only / missed counts by job and by priority, overall and per stratum; the
 * prompt notes that match no reference note ("extra": not in the set, which is not the same as wrong); and,
 * with --list, the missed reference notes.
 *
 *   node scripts/eval/reference-notes-1417/score.mjs --notes=<prompt-notes.jsonl> [--window=60] [--point=0.34]
 *        [--include-corrections] [--fable=supported] [--list] [--packets=<dir>]
 *
 * By default, reference notes whose point is that the stored English or transcription is WRONG
 * (is_translation_correction) are left out: a notes step that sees only the transcription and the English cannot
 * catch an OCR or translation error it is not shown. --include-corrections scores them too.
 * --fable=supported keeps only notes Fable rated supported (default: supported and fixed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
if (!args.notes) { console.error('usage: score.mjs --notes=<prompt-notes.jsonl> [--window=60] [--point=0.34] [--include-corrections] [--list] [--packets=<dir>]'); process.exit(2); }
const WINDOW = Number(args.window ?? 60);
const POINT = Number(args.point ?? 0.34);
const FABLE_OK = args.fable === 'supported' ? new Set(['supported']) : new Set(['supported', 'fixed']);

const jl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const pages = JSON.parse(fs.readFileSync(path.join(HERE, 'pages.json'), 'utf8')).pages;
const bySlug = new Map(pages.map((p) => [p.slug, p]));
const byPageId = new Map(pages.map((p) => [p.page_id, p]));
const refs = jl(path.join(HERE, 'notes.jsonl')).filter((n) => n.id)
  .filter((n) => FABLE_OK.has(n.fable_check?.result))
  .filter((n) => args['include-corrections'] || !n.is_translation_correction);
const prompt = jl(args.notes).map((n) => ({ ...n, slug: n.slug || byPageId.get(n.page_id)?.slug }));

const COMMON = new Set('which there their these those would should could about after before other being where while through between because against during without within under above below again further their itself himself herself themselves always little another nothing something everything'.split(' '));
function keyTerms(n) {
  const text = `${n.body} ${n.source_word || ''}`;
  const terms = new Set();
  for (const w of text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}'’-]*/gu) || []) {
    const lw = w.toLowerCase();
    if (/^\p{Lu}/u.test(w) && w.length > 2) terms.add(lw);
    else if (/\d/.test(w)) terms.add(lw);
    else if (/[^\p{Script=Latin}\p{N}'’-]/u.test(w)) terms.add(lw); // Greek, Hebrew, Han etc.
    else if (w.length >= 6 && !COMMON.has(lw)) terms.add(lw);
  }
  // the anchor's own words say where, not what: drop them
  for (const w of (n.anchor.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [])) terms.delete(w);
  return [...terms];
}
function span(text, anchor) {
  const i = text.indexOf(anchor);
  if (i >= 0) return [i, i + anchor.length];
  const j = text.toLowerCase().indexOf(anchor.toLowerCase().trim());
  return j >= 0 ? [j, j + anchor.trim().length] : null;
}
const dist = (a, b) => (a[1] < b[0] ? b[0] - a[1] : b[1] < a[0] ? a[0] - b[1] : 0);

const tally = () => ({ caught: 0, near_only: 0, missed: 0 });
const out = { window: WINDOW, point: POINT, reference_notes: refs.length, prompt_notes: prompt.length, unanchored_prompt_notes: 0,
  overall: tally(), by_job: {}, by_priority: {}, by_stratum: {}, extra_prompt_notes: 0, missed: [], packets: 0 };
const bump = (o, k, r) => { (o[k] ||= tally())[r]++; };

const promptBySlug = new Map();
for (const n of prompt) {
  const p = bySlug.get(n.slug);
  const s = p && n.anchor ? span(p.english, n.anchor) : null;
  if (!s) { out.unanchored_prompt_notes++; continue; }
  if (!promptBySlug.has(n.slug)) promptBySlug.set(n.slug, []);
  promptBySlug.get(n.slug).push({ ...n, span: s, matched: false });
}

const packets = [];
for (const r of refs) {
  const p = bySlug.get(r.slug);
  const rs = [r.anchor_start, r.anchor_start + r.anchor.length];
  const terms = keyTerms(r);
  let best = null;
  for (const n of promptBySlug.get(r.slug) || []) {
    if (dist(rs, n.span) > WINDOW) continue;
    const body = `${n.body} ${n.anchor}`.toLowerCase();
    const recall = terms.length ? terms.filter((t) => body.includes(t)).length / terms.length : 0;
    if (!best || recall > best.recall) best = { n, recall };
  }
  const result = !best ? 'missed' : best.recall >= POINT ? 'caught' : 'near_only';
  if (best && result === 'caught') best.n.matched = true;
  if (best && result === 'near_only') best.n.near = true;
  out.overall[result]++; bump(out.by_job, r.job, result); bump(out.by_priority, r.priority, result); bump(out.by_stratum, p.stratum, result);
  if (result !== 'caught' && args.list) out.missed.push({ id: r.id, slug: r.slug, job: r.job, priority: r.priority, anchor: r.anchor, result });
  if (best && args.packets) packets.push({ ref_id: r.id, slug: r.slug, image_url: p.image_url, english: p.english, reference: { anchor: r.anchor, body: r.body }, candidate: { anchor: best.n.anchor, body: best.n.body }, lexical_recall: Math.round(best.recall * 100) / 100, question: 'Does the candidate note make the same point as the reference note, for the same words? yes / partly / no' });
}
for (const list of promptBySlug.values()) for (const n of list) if (!n.matched && !n.near) out.extra_prompt_notes++;
if (args.packets) { fs.mkdirSync(args.packets, { recursive: true }); fs.writeFileSync(path.join(args.packets, 'pairs.jsonl'), packets.map((x) => JSON.stringify(x)).join('\n') + '\n'); out.packets = packets.length; }
const rate = (t) => { const n = t.caught + t.near_only + t.missed; return n ? Math.round((t.caught / n) * 1000) / 10 : null; };
out.caught_pct = rate(out.overall);
for (const k of ['by_job', 'by_priority', 'by_stratum']) for (const v of Object.values(out[k])) v.caught_pct = rate(v);
if (!args.list) delete out.missed;
console.log(JSON.stringify(out, null, 1));
