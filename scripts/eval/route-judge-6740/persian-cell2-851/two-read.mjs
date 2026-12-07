#!/usr/bin/env node
// PRIOR ART: scripts/batch/claude-ocr-two-read.mjs (#6780): strips at native resolution, two independent sealed Opus
// reads, a folded token diff and one zoomed adjudication call. It does not fit as is because it is written for German
// Kurrent. Its language slot, its adjudicator prompt ("one German manuscript page") and its token fold (ai/ei, v/u, ß)
// are all German. This driver keeps its parseRulings/assemble/tokenize and claude-ocr.mjs's claudeCall, and supplies
// a Persian slot, a Persian adjudicator prompt and a Perso-Arabic fold (ي/ی, ك/ک, ZWNJ, tatweel). It reads the exact
// image bytes the #851 cell test judged (cell/img), not a fresh fetch. Nothing is written to the database or to R2.
/**
 * Two arms of the #851 second Persian cell test, from one run:
 *   strips    = read A alone: whole page + 4 overlapping full-resolution strips, the Persian slot (right column
 *               first, dots letter by letter, scribe's text kept, numerals as written).
 *   two-read  = reads A and B, diffed, and every disputed span ruled on by a third Opus call with 2x zoom crops.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/route-judge-6740/persian-cell2-851/two-read.mjs \
 *        --cell-dir=<#851 cell dir with selection.json and img/> --out=DIR [--concurrency=2] [--limit=N] [--cell=print]
 *
 * Writes DIR/arms/strips/<page_id>.txt|.meta.json and DIR/arms/two-read/<page_id>.txt|.meta.json (both reads and every
 * ruling in the meta). Re-running skips pages done. A usage-limit reply stops the run (exit 3).
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { claudeCall } from '../../../batch/claude-ocr.mjs';
import { tokenize, parseRulings, assemble } from '../../../batch/claude-ocr-two-read.mjs';
import { ocrReadProblem, unwrapSentinels, OCR_SENTINEL_INSTRUCTION } from '../../../lib/cli-chatter.mjs';
import { liveOcrPrompt } from '../../../lib/live-ocr-prompt.mjs';

const arg = (n) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=');
const CELL = path.resolve(arg('cell-dir') ?? '.');
const OUT = path.resolve(arg('out') ?? '.');
const CONCURRENCY = Math.max(1, Math.min(4, Number(arg('concurrency') || 2)));
const LIMIT = Number(arg('limit') || Infinity);
const MODEL = 'opus';
const STRIPS = 4, OVERLAP = 0.06, MAX_DISPUTES = 120;
const sha = (s) => createHash('sha256').update(s).digest('hex');

export const PERSIAN_INSTRUCTION = '**Source language:** This book is in Persian, in Perso-Arabic script; a page may also carry Arabic, Urdu or another language in the same script. Transcribe every language on the page, and report the primary language of THIS page in the <language> tag (e.g. <language>Persian</language>).\n'
  + '**Right-to-left layout (CRITICAL; this overrides the Column layout rule above):** the page reads right to left. With two or more text columns, transcribe the RIGHT column first, then <column-break/>, then the column to its left. Verse written as two hemistich columns, where each row is one couplet, is NOT two columns: transcribe it row by row, the right hemistich first, then " — ", then the left hemistich, one couplet a line.\n'
  + '**Letters (CRITICAL):** read every word letter by letter and every dot: ب پ ت ث ن ی, ج چ ح خ, د ذ, ر ز ژ, س ش, ص ض, ط ظ, ع غ, ف ق, ک گ. Write what the scribe or printer wrote, not the word you expect: never correct a spelling, and never move a variant line of a well-known poem or text toward its familiar wording. Numerals (Persian, Arabic-Indic or Western) are written as on the page, digits in the order written.\n'
  + '**Above the line and in the margins:** a word written above a line with a mark showing where it goes, or that completes the sentence, goes into the line at that place. A gloss explaining a word goes in <gloss>. Marginal commentary goes in <margin>: transcribe what can be read and put only what cannot be read in <unclear>. A catchword below the last line goes in <meta>.\n'
  + '**Uncertain words:** a word you cannot read letter by letter goes in <unclear>…</unclear>; never put a plausible word in its place.';

const readInstruction = () => '\n\n**This call: one page, as five image files in this folder.** `page.jpg` is the whole page (use it for the layout: columns, margins, the order of blocks). `s1.jpg` … `s4.jpg` are overlapping horizontal strips of the same page, top to bottom, at full resolution: READ THE TEXT FROM THE STRIPS. A line that falls in the overlap of two strips appears in both: transcribe it once. Open every file with the Read tool before you answer. Transcribe the page in the format above. '
  + OCR_SENTINEL_INSTRUCTION + '\n';

/** A token folded for comparison: Perso-Arabic spelling variants that do not change the word compare equal. */
export function foldFa(tok) {
  return String(tok).trim()
    .replace(/<\/?[a-z-]+\/?>/g, '')
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[ةہۂۃۀە]/g, 'ه').replace(/[أإآٱ]/g, 'ا').replace(/ؤ/g, 'و')
    .replace(/[‌‍ـ]/g, '')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06F0)).replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[.,;:!?()[\]"'«»،؛؟٪*#|—–\-…]+/g, '');
}

const NOTE = /<(warning|meta|vocab|image-desc|scan-quality|language|script)\b[^>]*>[\s\S]*?<\/\1>/g;
const range = (a, b) => Array.from({ length: Math.max(0, b - a) }, (_, k) => a + k);
function inNotes({ lead, toks }) {
  const text = lead + toks.join('');
  const spans = [...text.matchAll(NOTE)].map((x) => [x.index, x.index + x[0].length]);
  let at = lead.length;
  return toks.map((t) => { const s = at; at += t.length; return spans.some(([a, b]) => s >= a && s < b); });
}

/** claude-ocr-two-read.mjs diffReads with the Perso-Arabic fold (the same LCS, note handling and hunk merging). */
export function diffFa(textA, textB) {
  const A = tokenize(textA), B = tokenize(textB);
  const fa = A.toks.map(foldFa), fb = B.toks.map(foldFa);
  const n = fa.length, m = fb.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = fa[i] === fb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const pairs = [];
  for (let i = 0, j = 0; i < n && j < m;) { if (fa[i] === fb[j]) { pairs.push([i, j]); i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; }
  const na = inNotes(A), nb = inNotes(B);
  const hunks = [];
  let pi = 0, pj = 0;
  for (const [i, j] of [...pairs, [n, m]]) {
    if (i > pi || j > pj) {
      const ab = range(pi, i).filter((k) => !na[k]), bb = range(pj, j).filter((k) => !nb[k]);
      const contiguous = (xs) => xs.length < 2 || xs[xs.length - 1] - xs[0] === xs.length - 1;
      if (ab.length || bb.length) {
        if (!contiguous(ab) || !contiguous(bb)) hunks.push({ a0: pi, a1: i, b0: pj, b1: j });
        else hunks.push({ a0: ab.length ? ab[0] : i, a1: ab.length ? ab[ab.length - 1] + 1 : i, b0: bb.length ? bb[0] : j, b1: bb.length ? bb[bb.length - 1] + 1 : j });
      }
    }
    pi = i + 1; pj = j + 1;
  }
  const merged = [];
  for (const h of hunks) {
    const last = merged[merged.length - 1];
    if (last && h.a0 - last.a1 <= 2 && h.b0 - last.b1 <= 2 && !range(last.a1, h.a0).some((k) => na[k])) { last.a1 = h.a1; last.b1 = h.b1; } else merged.push({ ...h });
  }
  return { A, B, hunks: merged, agreement_folded: n + m ? (2 * pairs.length) / (n + m) : 1 };
}

const span = (toks, i0, i1) => toks.slice(i0, i1).join('').trim();
export function adjudicationPromptFa(d) {
  const { A, B, hunks } = d;
  const lines = (A.lead + A.toks.join('')).split('\n').length;
  const items = hunks.map((h, k) => {
    const line = (A.lead + A.toks.slice(0, h.a0).join('')).split('\n').length;
    const before = span(A.toks, Math.max(0, h.a0 - 6), h.a0).replace(/\s+/g, ' ');
    const after = span(A.toks, h.a1, h.a1 + 6).replace(/\s+/g, ' ');
    return `D${k + 1} — around line ${line} of ${lines}, after «${before}» and before «${after}»:\n  reading A: «${span(A.toks, h.a0, h.a1) || '(nothing)'}»\n  reading B: «${span(B.toks, h.b0, h.b1) || '(nothing)'}»`;
  });
  return 'Two independent transcriptions of one Persian page (Perso-Arabic script, read right to left; printed, lithographed or handwritten) disagree at the places listed below. You are the adjudicator. '
    + 'The folder holds the page (`page.jpg`), four overlapping horizontal strips top to bottom at full resolution (`s1.jpg` … `s4.jpg`), and each strip\'s left and right half at 2x zoom (`s1L.jpg`, `s1R.jpg`, … `s4R.jpg`). '
    + 'For EACH disputed place: find the line in the strips, OPEN the zoom crop that holds it with the Read tool (never rule from the two readings alone), and write what the page actually says there, letter by letter and dot by dot. '
    + 'That may be reading A, reading B, or a better reading than either. Keep the writer\'s own spelling; never move a line toward the familiar wording of a known text. Numerals are written as on the page. '
    + 'Put a word you still cannot settle inside <unclear>…</unclear>. If neither reading\'s words are on the page (show-through, an invented line), answer (nothing). Keep any tags (<unclear>, <margin>, <gloss>, <column-break/>…) in the same format as the readings. '
    + 'Keep the line breaks the page has: when the span runs over a line end, write the line break.\n\n'
    + items.join('\n\n')
    + `\n\nAnswer with, for each place in order, a line \`===== Dn =====\` followed by your reading of that span only (not its context). Output nothing before the first marker and no commentary anywhere. There are ${hunks.length} places: D1 … D${hunks.length}.\n`;
}

async function cutImages(buf, dir, { zoom }) {
  const sharp = (await import('sharp')).default;
  const { width: W, height: H } = await sharp(buf).metadata();
  fs.writeFileSync(path.join(dir, 'page.jpg'), buf);
  const step = Math.ceil(H / STRIPS), ov = Math.round(H * OVERLAP);
  for (let k = 0; k < STRIPS; k++) {
    const top = Math.max(0, k * step - ov), bottom = Math.min(H, (k + 1) * step + ov);
    const strip = await sharp(buf).extract({ left: 0, top, width: W, height: bottom - top }).jpeg({ quality: 92 }).toBuffer();
    fs.writeFileSync(path.join(dir, `s${k + 1}.jpg`), strip);
    if (!zoom) continue;
    const half = Math.ceil(W / 2), hov = Math.round(W * 0.04);
    for (const [side, left, w] of [['L', 0, Math.min(W, half + hov)], ['R', Math.max(0, half - hov), W - Math.max(0, half - hov)]]) {
      const z = await sharp(strip).extract({ left, top: 0, width: w, height: bottom - top }).resize({ width: w * 2, kernel: 'lanczos3' }).jpeg({ quality: 92 }).toBuffer();
      fs.writeFileSync(path.join(dir, `s${k + 1}${side}.jpg`), z);
    }
  }
  return { width: W, height: H, strips: STRIPS, overlap_px: ov };
}

async function main() {
  if (!arg('cell-dir') || !arg('out')) throw new Error('two-read.mjs: --cell-dir and --out are required');
  const sel = JSON.parse(fs.readFileSync(path.join(CELL, 'selection.json'), 'utf8'));
  const cells = arg('cell') ? [arg('cell')] : ['print', 'manuscript'];
  const pages = cells.flatMap((c) => sel[c].map((p) => ({ ...p, cell: c })));
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 60000 });
  await client.connect();
  const { base, ref } = await liveOcrPrompt(client.db('bookstore'), PERSIAN_INSTRUCTION);
  await client.close();
  const sent = base + readInstruction();
  for (const a of ['strips', 'two-read', 'prompts']) fs.mkdirSync(path.join(OUT, a === 'prompts' ? a : `arms/${a}`), { recursive: true });
  const save = (t) => { const h = sha(t).slice(0, 16); const f = path.join(OUT, 'prompts', `${h}.txt`); if (!fs.existsSync(f)) fs.writeFileSync(f, t); return h; };
  const sentHash = save(sent);
  fs.writeFileSync(path.join(OUT, 'prompt-ref.json'), JSON.stringify({ ...ref, slot: 'PERSIAN_INSTRUCTION', sent_hash: sentHash }));
  // --retry-failed: a page whose two-read failed is done again, reusing its two stored reads when both are clean.
  const RETRY = process.argv.includes('--retry-failed');
  const metaOf = (p) => { try { return JSON.parse(fs.readFileSync(path.join(OUT, 'arms/two-read', `${p.page_id}.meta.json`), 'utf8')); } catch { return null; } };
  const done = (p) => { const m = metaOf(p); return !!m && (!RETRY || m.exit === 0); };
  const todo = pages.filter((p) => !done(p)).slice(0, LIMIT);
  console.log(`${pages.length} pages; ${todo.length} to read; ${CONCURRENCY} pages at a time; prompt ${ref.name} v${ref.version} + Persian slot (${sentHash})`);
  const sealRoot = path.join(process.env.TMPDIR || os.tmpdir(), 'persian-two-read-851');
  const callLog = path.join(OUT, 'calls.jsonl');
  let stop = null;

  const call = async (p, label, prompt, buf, zoom) => {
    const dir = path.join(sealRoot, `${p.page_id}-${label}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const geom = await cutImages(buf, dir, { zoom });
    const r = await claudeCall(prompt, MODEL, dir);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.appendFileSync(callLog, JSON.stringify({ ts: new Date().toISOString(), page_id: p.page_id, call: label, model: r.model, secs: Math.round(r.secs), cls: r.cls, usage: r.usage }) + '\n');
    if (r.cls === 'usage_limit') stop = `usage limit: ${r.err || r.text.slice(0, 200)}`;
    return { ...r, geom };
  };
  const transcribe = async (p, label, buf) => {
    let last;
    for (let attempt = 0; attempt < 2 && !stop; attempt++) {
      const r = await call(p, `${label}${attempt}`, sent, buf, false);
      const u = unwrapSentinels(r.text);
      const text = u.inside ?? '';
      const problem = r.cls || (u.inside == null ? 'no BEGIN marker' : !u.closed ? 'cut before END' : u.outside ? 'text outside the markers' : ocrReadProblem(text));
      last = { label, text, problem, model: r.model, secs: Math.round(r.secs), usage: r.usage, geom: r.geom, attempts: attempt + 1 };
      if (!problem) break;
    }
    return last;
  };
  const write = (arm, p, text, meta) => {
    fs.writeFileSync(path.join(OUT, 'arms', arm, `${p.page_id}.txt`), text);
    fs.writeFileSync(path.join(OUT, 'arms', arm, `${p.page_id}.meta.json`), JSON.stringify({ page_id: p.page_id, book_id: p.book_id, page_number: p.page_number, cell: p.cell, model_requested: MODEL, prompt_sent_hash: sentHash, ...meta, chars: text.length }, null, 1));
  };
  const readPage = async (p) => {
    const t0 = Date.now();
    const buf = fs.readFileSync(path.join(CELL, 'img', `${p.page_id}.jpg`));
    const image = { image_file: `img/${p.page_id}.jpg`, image_sha256: sha(buf) };
    const kept = (metaOf(p)?.two_read?.reads || metaOf(p)?.reads || []).filter((r) => r.text && !r.problem);
    const [ra, rb] = kept.length === 2 ? kept.map((r) => ({ ...r, label: r.call, reused: true }))
      : await Promise.all([transcribe(p, 'A', buf), transcribe(p, 'B', buf)]);
    if (stop) return;
    const reads = [ra, rb].map((r) => ({ call: r.label, model: r.model, text: r.text, chars: r.text.length, secs: r.secs, attempts: r.attempts, usage: r.usage, problem: r.problem || null }));
    if (!ra.reused) write('strips', p, ra.problem ? '' : ra.text, { exit: ra.problem ? 1 : 0, error_class: ra.problem || null, model: ra.model, ...image, strips: ra.geom, usage: ra.usage });
    if (ra.problem || rb.problem) { write('two-read', p, '', { exit: 1, error_class: `read ${ra.problem ? 'A' : 'B'}: ${ra.problem || rb.problem}`, ...image, reads }); console.log(`  ${p.cell} ${p.page_id}: read failed`); return; }
    const d = diffFa(ra.text, rb.text);
    const two = { reads, agreement_folded: +d.agreement_folded.toFixed(4), hunks: d.hunks.length, adjudication: null, disputes: [] };
    let text = ra.text;
    if (d.hunks.length > MAX_DISPUTES) { write('two-read', p, '', { exit: 1, error_class: `disputes_over_cap ${d.hunks.length}`, ...image, two_read: two }); console.log(`  ${p.cell} ${p.page_id}: ${d.hunks.length} disputes, over the cap`); return; }
    if (d.hunks.length) {
      // At most CHUNK places a call: one call ruling on 51 places came back with the wrong marker count twice.
      const CHUNK = 20;
      let rulings = [], r;
      two.adjudication = [];
      for (let c = 0; c < d.hunks.length && rulings; c += CHUNK) {
        const sub = { ...d, hunks: d.hunks.slice(c, c + CHUNK) };
        const prompt = adjudicationPromptFa(sub);
        const ph = save(prompt);
        let got = null;
        for (let attempt = 0; attempt < 2 && !got && !stop; attempt++) {
          r = await call(p, `J${c / CHUNK}-${attempt}`, prompt, buf, true);
          // A one-line preamble ("I've looked at all four strips…") before complete markers is chatter, not a ruling.
          got = r.cls ? null : parseRulings(r.text, sub.hunks.length) ?? parseRulings(String(r.text).slice(Math.max(0, String(r.text).search(/^[ \t]*=====\s*D1\s*=====/m))), sub.hunks.length);
        }
        if (stop) return;
        two.adjudication.push({ model: r.model, secs: Math.round(r.secs), usage: r.usage, prompt_hash: ph, places: sub.hunks.length, ok: !!got, ...(!got && { reply_tail: String(r.text).slice(-600) }) });
        rulings = got ? rulings.concat(got) : null;
      }
      if (!rulings) { write('two-read', p, '', { exit: 1, error_class: `adjudication: ${r.cls || 'markers do not match'}`, ...image, two_read: two }); console.log(`  ${p.cell} ${p.page_id}: adjudication failed`); return; }
      const a = assemble(d, rulings);
      text = a.text;
      two.disputes = a.disputes;
    }
    write('two-read', p, text, { exit: 0, error_class: null, model: ra.model, ...image, two_read: two });
    const by = two.disputes.reduce((o, x) => ({ ...o, [x.chose]: (o[x.chose] || 0) + 1 }), {});
    console.log(`  ${p.cell} ${p.page_id}: agreement ${(d.agreement_folded * 100).toFixed(0)}%; ${d.hunks.length} disputes ${JSON.stringify(by)} (${Math.round((Date.now() - t0) / 1000)}s)`);
  };
  const queue = [...todo];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => { while (queue.length && !stop) await readPage(queue.shift()); }));
  if (stop) { console.error(`STOPPED: ${stop}`); process.exit(3); }
  console.log('done');
}

// Importable (#851 test 3 reuses PERSIAN_INSTRUCTION and foldFa): main runs only when this file is the entry point.
if (import.meta.url === (await import('node:url')).pathToFileURL(process.argv[1] ?? '').href) await main();
