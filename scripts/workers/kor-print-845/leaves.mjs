// PRIOR ART: scripts/batch/cli-ocr.mjs (--gpu-draft: the Route C correction of a GPU draft, one page = one image) and
// scripts/eval/route-judge-6740/results/cjk-gpu-cell-845/bin/mkdraft.mjs (the #845 test's draft file). cli-ocr reads
// and writes one image per page row; a Korean print page here is a SPREAD read as two leaves, so this file keeps the
// read per leaf (one cli-ocr read dir per side, R / L / S) and does the page assembly and the write itself.
//
// The Korean hanmun print release (#845, job kor-release-845), steps after the GPU drafts:
//   mkdraft  --root DIR [--t23]   one cli-ocr read dir per side: DIR/agy/<side>/{gpu-draft.json, ids.json, img/}
//   assemble --root DIR [--t23]   reads DIR/agy/<side>/reads, writes DIR/assembled.jsonl (one row a page: the text
//                                 to write, or why the page stays unwritten). Files only; nothing touches Mongo.
// The write (with provenance) is write.mjs, which reads assembled.jsonl.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { loopVerdict } from '../../lib/ocr-loop-guard.mjs';
import { ocrReadProblem } from '../../lib/cli-chatter.mjs';
import { checkWrittenText } from '../../lib/write-text-guard.mjs';
import { changeShare, CHECK_FLAG_SHARE } from '../../lib/draft-change-share.mjs';
import { contentHash } from '../../lib/write-provenance.mjs';

const argv = process.argv.slice(2);
const CMD = argv[0];
const arg = (k, d = null) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : d; };
const SIDES = ['R', 'L', 'S'];
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const HAN = /[㐀-䶿一-鿿豈-﫿\u{20000}-\u{3134f}]/gu;
export const hanOf = (s) => (String(s || '').match(HAN) || []);
const REFUSAL = /\bI (cannot|can't|am unable to) (provide|transcribe|reproduce)|content restrictions|safety filters|^#{2,3} Summary\b|overview and summary of the text/im;

/**
 * The furniture guard (kor-release-845 gate 1): on 御製文集 the corrector wrote <header>徽州府志目錄</header> from a
 * half-visible fold strip and a page number the leaf does not carry. A running head, signature or page number whose
 * Han characters are mostly not in the GPU draft is the corrector's, not the leaf's: it is dropped (furniture only;
 * body text is never dropped here). FURNITURE_MIN: share of the tag's Han characters that must be in the draft.
 */
// `insert` added after the gate-1 recheck: on 瀛奎律髓 (3e43 L) the corrector wrote <insert>三省堂印</insert> and
// <insert>王氏圖書</insert> (seal names, 0.25 / 0.50 of their Han in the draft) over two boxed 增註 marks whose draft
// was a garbled 瑠. On the 21 test pages no other insert, and no note, margin or gloss under 0.6, was invented
// (the one other, <note>冷齋</note> at 0.50, is on the leaf; notes, margins and glosses are left alone).
export const FURNITURE_TAGS = ['header', 'sig', 'page-num', 'insert'];
export const FURNITURE_MIN = 0.6;
export function furnitureGuard(text, draft) {
  const have = new Set(hanOf(draft));
  const dropped = [];
  const out = text.replace(new RegExp(`<(${FURNITURE_TAGS.join('|')})>([\\s\\S]*?)<\\/\\1>\\n?`, 'g'), (m, tag, inner) => {
    const h = hanOf(inner);
    if (h.length < 2) return m;
    const share = h.filter((c) => have.has(c)).length / h.length;
    if (share >= FURNITURE_MIN) return m;
    dropped.push({ tag, text: inner.trim(), in_draft: Number(share.toFixed(2)) });
    return '';
  });
  return { text: out, dropped };
}

/**
 * Body lines of 8+ Han characters fewer than 40 % of which are in the draft: a line the corrector may have made up.
 * Recorded on the page and listed for the by-eye spot check; not a refusal (a garbled draft line rewritten from the
 * image looks the same).
 */
export function novelLines(text, draft) {
  const have = new Set(hanOf(draft));
  return text.split('\n').filter((l) => !/^\s*</.test(l)).map((l) => ({ l, h: hanOf(l) }))
    .filter(({ h }) => h.length >= 8 && h.filter((c) => have.has(c)).length / h.length < 0.4).map(({ l }) => l.trim());
}

const HEAD_TAGS = ['scan-quality', 'language', 'script', 'page-type'];
/** Split a leaf reply into its header tags and its body. */
export function splitHead(text) {
  const head = {};
  let body = text;
  for (const t of HEAD_TAGS) {
    const re = new RegExp(`<${t}>\\s*([^<]*?)\\s*</${t}>\\n?`);
    const m = body.match(re);
    if (m) { head[t] = m[1].trim(); body = body.replace(re, ''); }
  }
  return { head, body: body.trim() };
}

const QUALITY = ['good', 'fair', 'poor'];
/** One page from its leaves, right leaf first (a Korean book reads right to left). */
export function joinLeaves(leaves) {
  const parts = leaves.map((lf) => ({ side: lf.side, ...splitHead(lf.text) }));
  const first = parts[0].head;
  const types = [...new Set(parts.map((p) => p.head['page-type']).filter(Boolean))];
  const q = parts.map((p) => QUALITY.indexOf(p.head['scan-quality'])).filter((i) => i >= 0);
  const head = [
    q.length ? `<scan-quality>${QUALITY[Math.max(...q)]}</scan-quality>` : null,
    `<language>${first.language || 'Classical Chinese'}</language>`,
    '<script>printed</script>',
    `<page-type>${types.length === 1 ? types[0] : 'text'}</page-type>`,
  ].filter(Boolean).join('\n');
  return `${head}\n\n${parts.map((p) => p.body).filter(Boolean).join('\n\n')}`;
}

// ---- the units: every page, its leaves, the crop each leaf was read from, and its GPU draft ----

/** Pages of the release run (DIR/prep/<bid>.json, prep.mjs) or of the 23 test spreads (t23: prep.json + manifest). */
export function loadPages(root, { t23 = false } = {}) {
  const pages = [];
  if (t23) {
    const prep = JSON.parse(fs.readFileSync(path.join(root, 'prep.json'), 'utf8'));
    const where = new Map();
    for (const l of fs.readFileSync(path.join(root, 'manifest.tsv'), 'utf8').split('\n').filter(Boolean)) {
      const [bid, pnSide, rel] = l.split('\t');
      where.set(path.basename(rel), { bid, pn: Number(pnSide.split('-')[0]), out: path.join(root, 'out', bid, pnSide) });
    }
    for (const r of prep) {
      if (r.excluded || !r.leaves) continue;
      const leaves = r.leaves.filter((lf) => !lf.blank).map((lf) => ({ ...lf, out: where.get(path.basename(lf.crop_file))?.out }));
      const w = where.get(path.basename(r.leaves.find((lf) => !lf.blank)?.crop_file || ''));
      if (!w) continue;
      pages.push({ bid: w.bid, pn: w.pn, pid: r.page_id, spread: r.spread, cut: r.cut, w: r.w, h: r.h, fold: r.fold, gutter: r.gutter, ruler_row: r.ruler_row, all_leaves: r.leaves, leaves });
    }
    return pages;
  }
  for (const f of fs.readdirSync(path.join(root, 'prep')).filter((x) => x.endsWith('.json')).sort()) {
    const b = JSON.parse(fs.readFileSync(path.join(root, 'prep', f), 'utf8'));
    for (const r of b.pages) {
      if (!r || r.error) { pages.push({ bid: b.bid, pn: r?.pn, pid: r?.pid, src: r?.src, prep_error: r?.error || 'missing' }); continue; }
      const leaves = r.leaves.filter((lf) => !lf.blank).map((lf) => ({ ...lf, out: path.join(root, 'out', b.bid, `${r.pn}-${lf.side}`) }));
      pages.push({ bid: b.bid, pn: r.pn, pid: r.pid, src: r.src, ndl: b.ndl, spread: r.spread, cut: r.cut, w: r.w, h: r.h, fold: r.fold, gutter: r.gutter, ruler_row: r.ruler_row, all_leaves: r.leaves, leaves });
    }
  }
  return pages;
}

const readMaybe = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

function latestRun(root) {
  const dir = path.join(root, 'runs');
  const fs_ = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort() : [];
  return fs_.length ? JSON.parse(fs.readFileSync(path.join(dir, fs_.at(-1)), 'utf8')) : null;
}

function mkdraft(root, t23) {
  const pages = loadPages(root, { t23 });
  const run = latestRun(root) || latestRun('/root/jobs/kor-release-845/lane');
  if (!run?.weights_sha256) { console.error('no GPU run record (runs/*.json) with a weights hash'); process.exit(2); }
  const t = {};
  for (const side of SIDES) {
    const dir = path.join(root, 'agy', side);
    fs.mkdirSync(path.join(dir, 'img'), { recursive: true });
    const draftFile = path.join(dir, 'gpu-draft.json');
    const drafts = fs.existsSync(draftFile) ? JSON.parse(fs.readFileSync(draftFile, 'utf8')) : {};
    drafts._engine = { name: 'paddleocr-vl', model: 'PaddleOCR-VL-1.6-0.9B', ...run, layout: 0,
      input: 'one leaf of the page: the spread cut at its fold (kor-print-845/frame.mjs foldBand) or at detectGutterPixel with 3 % overlap, NDL ruler cropped, long side <= 3600 px, JPEG q92' };
    const ids = new Set(fs.existsSync(path.join(dir, 'ids.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'ids.json'), 'utf8')) : []);
    for (const p of pages) for (const lf of p.leaves || []) {
      if (lf.side !== side || p.cut === 'gutter-overlap') continue; // never written (assemble: split_unverified)
      const txt = readMaybe(`${lf.out}.txt`);
      if (txt == null) { t[`${side}_no_draft`] = (t[`${side}_no_draft`] || 0) + 1; continue; }
      if (drafts[p.pid]) { t[`${side}_had`] = (t[`${side}_had`] || 0) + 1; continue; }
      const buf = fs.readFileSync(lf.crop_file);
      if (sha(buf) !== lf.crop_sha256) { console.log(`SHA MISMATCH ${p.pid} ${side}`); continue; }
      const img = path.join(dir, 'img', `${p.pid}.jpg`);
      if (!fs.existsSync(img)) fs.symlinkSync(lf.crop_file, img);
      drafts[p.pid] = { text: txt.trim(), image_sha256: lf.crop_sha256 };
      ids.add(p.pid); t[`${side}_new`] = (t[`${side}_new`] || 0) + 1;
    }
    fs.writeFileSync(draftFile, JSON.stringify(drafts));
    fs.writeFileSync(path.join(dir, 'ids.json'), JSON.stringify([...ids]));
  }
  console.log(JSON.stringify(t));
}

/** One leaf's verdict from its cli-ocr read: { text } to use, or { refuse } with the reason. */
export function leafVerdict(root, p, lf) {
  // cli-ocr runs four calls a process, so a side is read by several processes, each into its own reads* dir.
  const sideDir = path.join(root, 'agy', lf.side);
  const dirs = fs.existsSync(sideDir) ? fs.readdirSync(sideDir).filter((d) => /^reads(-\d+)?$/.test(d)).sort() : [];
  const dir = path.join(sideDir, dirs.find((d) => fs.existsSync(path.join(sideDir, d, `${p.pid}.meta.json`))) || 'reads');
  const draftRaw = readMaybe(`${lf.out}.txt`);
  if (draftRaw == null) return { refuse: readMaybe(`${lf.out}.err`) ? 'gpu_error' : 'no_gpu_draft' };
  const draft = draftRaw.trim();
  if (draft.replace(/[^\p{L}\p{N}]/gu, '').length < 30) return { refuse: 'short_draft_not_corrected', han: hanOf(draft).length };
  const metaRaw = readMaybe(path.join(dir, `${p.pid}.meta.json`));
  if (!metaRaw) return { refuse: 'not_read' };
  const m = JSON.parse(metaRaw);
  let text = (readMaybe(path.join(dir, `${p.pid}.txt`)) || '').trim();
  if (m.exit !== 0) return { refuse: `cli_exit_${m.exit}` };
  if (m.wrapper) return { refuse: `wrapper:${m.wrapper}` };
  if (m.draft?.image_sha256 !== lf.crop_sha256 || m.image_sha256 !== lf.crop_sha256) return { refuse: 'image_sha_mismatch' };
  if (m.draft?.text_hash !== contentHash(draft)) return { refuse: 'draft_hash_mismatch' };
  const leaf = { side: lf.side, meta: m, draft, change: null, furniture_dropped: [], unchanged: false };
  if (text.length < 5) return { refuse: 'empty_read' };
  if (/^UNCHANGED\.?$/i.test(text)) {
    // The draft stands: written as the GPU draft under a printed header (Paddle emits no tags).
    return { ...leaf, unchanged: true, text: `<language>Classical Chinese</language>\n<script>printed</script>\n<page-type>text</page-type>\n\n${draft}` };
  }
  if (/^CONTAIN\s*:/i.test(text) && !/<page-type>/.test(text)) return { refuse: 'contain_claim', claim: text.slice(0, 300) };
  if (text.length > 25000) return { refuse: 'over_25k' };
  if ((text.match(/<page-type>/g) || []).length !== 1) return { refuse: 'header_count' };
  if (REFUSAL.test(text)) return { refuse: 'refusal' };
  const hand = (text.match(/<script>\s*(\w+)\s*<\/script>/i)?.[1] || '').toLowerCase();
  if (hand !== 'printed') return { refuse: `script_${hand || 'none'}` };
  const chatter = ocrReadProblem(text, { header: true });
  if (chatter) return { refuse: `chatter:${chatter}` };
  if (loopVerdict(text).refuse) return { refuse: 'loop' };
  const g = checkWrittenText(text, { kind: 'ocr' });
  if (g.verdict === 'truncated') return { refuse: 'truncated' };
  if (g.verdict === 'repaired_mid') text = g.repaired;
  const fg = furnitureGuard(text, draft);
  const share = changeShare(draft, fg.text);
  return { ...leaf, text: fg.text, furniture_dropped: fg.dropped, novel_lines: novelLines(fg.text, draft),
    change: { change_share: Number(share.toFixed(4)), check_flag: share >= CHECK_FLAG_SHARE, check_threshold: CHECK_FLAG_SHARE } };
}

function assemble(root, t23) {
  const pages = loadPages(root, { t23 });
  const out = [];
  const t = { pages: 0, write: 0, unwritten: {} };
  for (const p of pages) {
    t.pages++;
    const row = { bid: p.bid, pn: p.pn, pid: p.pid };
    const no = (why, extra = {}) => { out.push({ ...row, write: false, why, ...extra }); t.unwritten[why] = (t.unwritten[why] || 0) + 1; };
    if (p.prep_error) { no('prep_error', { err: p.prep_error }); continue; }
    if (!p.leaves.length) { no('blank_page'); continue; }
    // A spread with no fold band was cut at detectGutterPixel's valley; gate 2 found that valley at 0.30 of the width on a
    // Kyujanggak photo whose fold sits at the centre (one leaf short, the other carrying the facing page). Unverified
    // splits are not written (#845).
    if (p.cut === 'gutter-overlap') { no('split_unverified', { gutter_frac: p.w ? +(p.gutter / p.w).toFixed(3) : null }); continue; }
    const order = p.leaves.slice().sort((a, b) => SIDES.indexOf(a.side) - SIDES.indexOf(b.side));
    const vs = order.map((lf) => ({ lf, v: leafVerdict(root, p, lf) }));
    const bad = vs.find(({ v }) => v.refuse);
    if (bad) { no(bad.v.refuse, { side: bad.lf.side, ...(bad.v.claim && { claim: bad.v.claim }) }); continue; }
    const text = joinLeaves(vs.map(({ lf, v }) => ({ side: lf.side, text: v.text })));
    t.write++;
    out.push({ ...row, write: true, text, spread: p.spread, cut: p.cut, src: p.src ?? null,
      prep: { w: p.w, h: p.h, ruler_row: p.ruler_row ?? null, gutter: p.gutter ?? null, fold: p.fold ?? null, blank_leaves: p.all_leaves.filter((lf) => lf.blank).map((lf) => lf.side) },
      leaves: vs.map(({ lf, v }) => ({ side: lf.side, box: lf.box, ink: lf.ink, crop_size: lf.crop_size, crop_sha256: lf.crop_sha256,
        unchanged: v.unchanged, draft_hash: contentHash(v.draft), draft_chars: v.draft.length,
        read: { cli_version: v.meta.cli_version, model: v.meta.model, started_at: v.meta.started_at, finished_at: v.meta.finished_at, prompt_sent_hash: v.meta.prompt_sent_hash, prompt_sent_chars: v.meta.prompt_sent_chars, lane: v.meta.lane, usage: v.meta.usage },
        change: v.change, furniture_dropped: v.furniture_dropped, novel_lines: v.novel_lines || [] })) });
  }
  fs.writeFileSync(path.join(root, 'assembled.jsonl'), out.map((r) => JSON.stringify(r)).join('\n') + '\n');
  console.log(JSON.stringify(t));
}

const MAIN = import.meta.url === `file://${path.resolve(process.argv[1] || '')}`;
if (MAIN) {
  const root = path.resolve(arg('--root', '/root/jobs/kor-release-845/lane'));
  const t23 = argv.includes('--t23');
  if (CMD === 'mkdraft') mkdraft(root, t23);
  else if (CMD === 'assemble') assemble(root, t23);
  else { console.error('usage: leaves.mjs mkdraft|assemble --root DIR [--t23]'); process.exit(2); }
}
