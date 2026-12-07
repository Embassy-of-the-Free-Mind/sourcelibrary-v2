#!/usr/bin/env node
// PRIOR ART: scripts/eval/reference-notes-1417/score.mjs (the draft scorer: anchor window + a lexical key-term share as
// the "same point" test, with --packets writing pairs for a judge it never ran). This is that judge, and the scorer
// built on it (#1433 step 1): a blind Opus call per page and arm decides which candidate notes make each reference
// note's point; the lexical test is kept only to be compared against. The runner is plain-6728/run-arm.mjs (claude -p,
// keys stripped, resumable, stops on the weekly meter), unchanged.
/**
 * #1433: recall of the #1417 reference notes by a notes arm, judged by a blind Opus match.
 *
 *   node scripts/eval/notes-v5-1433/match.mjs items --arms a,v3[,v5]   → $W/match/req.jsonl + key.json (+ notes-<arm>.jsonl)
 *   node scripts/eval/plain-6728/run-arm.mjs --requests $W/match/req.jsonl --out $W/match/out.jsonl --engine claude --model opus
 *   node scripts/eval/notes-v5-1433/match.mjs score --arms a,v3[,v5] [--out FILE]
 *
 * One item = one page × one arm: the page's English, its reference notes R1.. (corrections and Fable-dropped notes
 * excluded, as score.mjs's default) and the arm's notes C1.. under no arm name. The judge says, per reference note,
 * which candidates make its point ("yes") or head toward it ("partly"). Arm notes come from:
 *   a   the stored inline notes of the snapshot read ($W/ref/inputs.jsonl, build-ref.mjs)
 *   v3, v5   $W/arms/ref-<arm>.jsonl replies, parsed by lib.mjs parseNotesV2 against the snapshot English
 * Controls, planted into candidate lists (seeded by slug and arm, so adding an arm does not move earlier plants):
 *   positive  the first sentence of one of the page's reference notes, on that note's anchor → must be matched (yes|partly)
 *   negative  a reference note of ANOTHER page, on one of this page's reference anchors → must match nothing
 * Pages with no reference notes, or an arm with no notes on a page, get no call (all extra / all missed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseNotesV2, md5 } from '../notes-step-7965/lib.mjs';
import { unwrapRead } from '../../lib/agy-cli.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REF = path.join(HERE, '../reference-notes-1417');
const W = process.env.NOTES_W || `${process.env.JOB_SCRATCH}/w`;
const MD = path.join(W, 'match');
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : d; };
const ARMS = arg('arms', 'a,v3').split(',');
const jl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const h = (s) => parseInt(md5(s).slice(0, 8), 16) / 0xffffffff;

export const MATCH_PROMPT = `You are comparing two sets of reader's notes on ONE page of an English translation of a historical book.
The REFERENCE notes were written by an expert editor. The CANDIDATE notes come from another editor. For each
reference note, decide which candidate notes, if any, make the same point.

A candidate makes a reference note's point when a reader who read the candidate would come away with the reference
note's key information: the identification, the meaning, or the fact that is the reason the reference note exists,
about the same words or the same passage. Extra or missing secondary detail does not matter, and a candidate may be
much shorter. Missing the key fact does.
 "yes"     the candidate makes the reference note's key point, attached to the same words or to words in the same or
           a neighbouring sentence;
 "partly"  the candidate is about the same words and heads toward the point, but leaves out its key fact (for
           example it says a term is alchemical where the point is which substance it names);
 not listed: the candidate is about something else, or about the same words but makes a different point, or states
           the point wrongly.
A candidate may match several reference notes, and a reference note may be matched by several candidates. Judge only
whether the point is made, not whether the notes are well written. Each note is shown with the words of the
translation it is attached to.

Output ONE JSON object, {"matches": {"R1": {"yes": ["C2"], "partly": []}, "R2": {"yes": [], "partly": []}, ...}},
covering every reference note id, between two marker lines, <<<BEGIN>>> and <<<END>>>. Nothing outside the markers.
`;
export const MATCH_PROMPT_MD5 = md5(MATCH_PROMPT);

const firstSentence = (s) => { const m = String(s).match(/^.*?[.!?](?=\s|$)/s); return (m ? m[0] : s).trim(); };

function loadRefs() {
  const pages = JSON.parse(fs.readFileSync(path.join(REF, 'pages.json'), 'utf8')).pages;
  const refs = jl(path.join(REF, 'notes.jsonl')).filter((n) => n.id && ['supported', 'fixed'].includes(n.fable_check?.result) && !n.is_translation_correction);
  return { pages, refs };
}

/** The notes of one arm on every reference page: Map slug → [{anchor, body, type}]. */
export function armNotes(arm) {
  const inputs = jl(path.join(W, 'ref', 'inputs.jsonl'));
  const out = new Map();
  if (arm === 'a') { for (const r of inputs) out.set(r.slug, (r.inline || []).map((n) => ({ anchor: n.anchor, body: n.body, type: n.type }))); return out; }
  const reads = new Map(jl(path.join(W, 'arms', `ref-${arm}.jsonl`)).filter((r) => r.text).map((r) => [r.uid, r.text]));
  for (const r of inputs) {
    if (!reads.has(r.uid)) { out.set(r.slug, null); continue; }
    const p = parseNotesV2(reads.get(r.uid), r.english);
    out.set(r.slug, p.annotations.map((a) => ({ anchor: a.anchor.exact, body: a.body, type: a.type, how: a.how })));
  }
  return out;
}

function items() {
  const { pages, refs } = loadRefs();
  fs.mkdirSync(MD, { recursive: true });
  const reqs = [], key = {};
  for (const arm of ARMS) {
    const notes = armNotes(arm);
    // the lexical scorer's input, for the calibration comparison
    fs.writeFileSync(path.join(MD, `notes-${arm}.jsonl`), [...notes].flatMap(([slug, ns]) => (ns || []).map((n) => JSON.stringify({ slug, anchor: n.anchor, body: n.body }))).join('\n') + '\n');
    for (const p of pages) {
      const R = refs.filter((r) => r.slug === p.slug);
      const C = notes.get(p.slug);
      if (C == null) { console.log(`${arm} ${p.slug}: no read`); continue; }
      const uid = `${p.slug}|${arm}`;
      const k = { slug: p.slug, arm, refs: R.map((r, i) => ({ id: `R${i + 1}`, ref_id: r.id })), cands: [] };
      key[uid] = k;
      if (!R.length || !C.length) continue;   // nothing to match: scored without a call
      const cands = C.map((n) => ({ ...n }));
      // controls (positive on ~1/3 of items, negative on another ~1/3, by a hash of slug and arm)
      const roll = h(`1433|${uid}`);
      if (roll < 1 / 3) {
        const r = R[Math.floor(h(`pos|${uid}`) * R.length)];
        cands.splice(Math.floor(h(`posat|${uid}`) * (cands.length + 1)), 0, { anchor: r.anchor, body: firstSentence(r.body), plant: 'positive', target: r.id });
      } else if (roll < 2 / 3) {
        const other = refs.filter((r) => r.slug !== p.slug && pages.find((x) => x.slug === r.slug)?.stratum !== p.stratum);
        const o = other[Math.floor(h(`neg|${uid}`) * other.length)];
        const host = R[Math.floor(h(`negat|${uid}`) * R.length)];
        cands.splice(Math.floor(h(`negpos|${uid}`) * (cands.length + 1)), 0, { anchor: host.anchor, body: o.body, plant: 'negative', from: o.id });
      }
      k.cands = cands.map((n, i) => ({ id: `C${i + 1}`, plant: n.plant || null, target: n.target || null, from: n.from || null, anchor: n.anchor, body: n.body }));
      const prompt = `${MATCH_PROMPT}
English translation of the page:
"""
${p.english}
"""

Reference notes:
${R.map((r, i) => `R${i + 1} · on "${r.anchor}": ${r.body}`).join('\n')}

Candidate notes:
${cands.map((n, i) => `C${i + 1} · on "${n.anchor || '(no words: the page)'}": ${n.body}`).join('\n')}
`;
      reqs.push({ uid, prompt, prompt_hash: md5(prompt) });
    }
  }
  // keep earlier arms' requests and keys when adding an arm
  const prevKey = fs.existsSync(path.join(MD, 'key.json')) ? JSON.parse(fs.readFileSync(path.join(MD, 'key.json'), 'utf8')) : {};
  const prevReq = jl(path.join(MD, 'req.jsonl')).filter((r) => !ARMS.includes(r.uid.split('|')[1]));
  fs.writeFileSync(path.join(MD, 'key.json'), JSON.stringify({ ...prevKey, ...key }, null, 1));
  fs.writeFileSync(path.join(MD, 'req.jsonl'), [...prevReq, ...reqs].map((r) => JSON.stringify(r)).join('\n') + '\n');
  const plants = (kind) => Object.values(key).filter((k) => k.cands.some((c) => c.plant === kind)).length;
  console.log(`match items: ${reqs.length} calls for arms ${ARMS.join(',')}; plants positive ${plants('positive')}, negative ${plants('negative')}; match prompt md5 ${MATCH_PROMPT_MD5}`);
}

function parse(raw, k) {
  const t = unwrapRead(raw).text || raw;
  const m = String(t).match(/\{[\s\S]*\}/);
  try {
    const o = JSON.parse(m[0]).matches;
    if (!k.refs.every((r) => o?.[r.id])) return null;
    return o;
  } catch { return null; }
}

/** Lexical scorer (reference-notes-1417/score.mjs) per reference id: caught | near_only | missed. */
function lexical(arm) {
  const s = JSON.parse(execFileSync('node', [path.join(REF, 'score.mjs'), `--notes=${path.join(MD, `notes-${arm}.jsonl`)}`, '--list'], { encoding: 'utf8' }));
  const by = new Map(s.missed.map((x) => [x.id, x.result]));
  return (id) => by.get(id) || 'caught';
}

function score() {
  const { pages, refs } = loadRefs();
  const key = JSON.parse(fs.readFileSync(path.join(MD, 'key.json'), 'utf8'));
  const outs = new Map(jl(path.join(MD, 'out.jsonl')).filter((r) => r.text).map((r) => [r.uid, r]));
  const refById = new Map(refs.map((r) => [r.id, r]));
  const res = { issue: 1433, match_prompt_md5: MATCH_PROMPT_MD5, scored_at: new Date().toISOString(), reference_notes: refs.length, arms: {}, controls: { positive: 0, positive_yes: 0, positive_partly: 0, negative: 0, negative_clean: 0, unparsed: 0 } };
  const perRef = {};
  for (const arm of ARMS) {
    const lex = lexical(arm);
    const t = () => ({ n: 0, yes: 0, partly: 0 });
    const A = { overall: t(), by_job: {}, by_priority: {}, by_stratum: {}, notes: 0, extra: 0, pages_scored: 0, missing_pages: [], lexical_vs_judge: {} };
    for (const p of pages) {
      const uid = `${p.slug}|${arm}`, k = key[uid];
      if (!k) { A.missing_pages.push(p.slug); continue; }
      let m = null;
      const real = k.cands.filter((c) => !c.plant);
      const nNotes = k.cands.length ? real.length : (armNotes(arm).get(p.slug) || []).length;
      if (k.refs.length && k.cands.length) {
        const o = outs.get(uid);
        m = o ? parse(o.text, k) : null;
        if (!m) { A.missing_pages.push(p.slug); res.controls.unparsed++; continue; }
      }
      A.pages_scored++; A.notes += nNotes;
      const plantIds = new Map(k.cands.filter((c) => c.plant).map((c) => [c.id, c]));
      const used = new Set();
      for (const r of k.refs) {
        const v = m?.[r.id] || { yes: [], partly: [] };
        const yes = (v.yes || []).filter((id) => !plantIds.has(id)), partly = (v.partly || []).filter((id) => !plantIds.has(id));
        for (const id of [...yes, ...partly]) used.add(id);
        const ref = refById.get(r.ref_id);
        const res1 = yes.length ? 'yes' : partly.length ? 'partly' : 'no';
        for (const [o, kk] of [[A, 'overall'], [A.by_job, ref.job], [A.by_priority, ref.priority], [A.by_stratum, p.stratum]]) {
          const b = kk === 'overall' ? o.overall : (o[kk] ||= t());
          b.n++; if (res1 === 'yes') b.yes++; if (res1 === 'partly') b.partly++;
        }
        const lx = lex(r.ref_id);
        A.lexical_vs_judge[`${lx}→${res1}`] = (A.lexical_vs_judge[`${lx}→${res1}`] || 0) + 1;
        (perRef[r.ref_id] ||= {})[arm] = { judge: res1, lexical: lx, yes: yes.map((id) => k.cands.find((c) => c.id === id)?.body), partly: partly.map((id) => k.cands.find((c) => c.id === id)?.body) };
        // controls
        for (const [id, c] of plantIds) {
          if (c.plant === 'positive' && c.target === r.ref_id) { res.controls.positive++; if ((v.yes || []).includes(id)) res.controls.positive_yes++; else if ((v.partly || []).includes(id)) res.controls.positive_partly++; }
        }
      }
      for (const [id, c] of plantIds) if (c.plant === 'negative') { res.controls.negative++; if (!k.refs.some((r) => [...(m?.[r.id]?.yes || []), ...(m?.[r.id]?.partly || [])].includes(id))) res.controls.negative_clean++; }
      A.extra += real.length ? real.filter((c) => !used.has(c.id)).length : nNotes;
    }
    const pct = (b) => (b.n ? Math.round((1000 * b.yes) / b.n) / 10 : null);
    A.overall.recall_pct = pct(A.overall);
    for (const g of ['by_job', 'by_priority', 'by_stratum']) for (const b of Object.values(A[g])) b.recall_pct = pct(b);
    A.notes_per_page = Math.round((100 * A.notes) / Math.max(1, A.pages_scored)) / 100;
    A.extra_per_page = Math.round((100 * A.extra) / Math.max(1, A.pages_scored)) / 100;
    res.arms[arm] = A;
  }
  const c = res.controls;
  c.valid = c.positive > 0 && (c.positive_yes + c.positive_partly) / c.positive >= 0.9 && c.negative > 0 && c.negative_clean / c.negative >= 0.9;
  const out = arg('out');
  if (out) fs.writeFileSync(out, JSON.stringify(res, null, 1) + '\n');
  fs.writeFileSync(path.join(MD, 'per-ref.json'), JSON.stringify(perRef, null, 1));
  console.log(JSON.stringify(res, null, 1));
}

const stage = process.argv[2];
if (stage === 'items') items();
else if (stage === 'score') score();
else if (stage === 'md5') console.log(MATCH_PROMPT_MD5);
else { console.error('stage: items | score | md5'); process.exit(2); }
