#!/usr/bin/env node
// PRIOR ART: scripts/audit/quality-sample-snapshot.mjs is the standing quality-sample headline (fix and "any severe
// defect" share of books, design-weighted, from page_findings), and scripts/eval/route-judge-6740/defect-rate.py the
// per-1,000-words rate of route tests (misleads / wrong_text, gamma-Poisson). Neither reads the #656 rubric grade, and
// neither corrects a text-only grade by an image calibration. This is the one-off re-statement of the uniform
// stratum on the new scale, old numbers beside it (#656 step 4); the snapshot takes over once v3 rows accrue.
/**
 * severity-v2-headline — the uniform stratum of paired-fifths-check v2, re-stated on critical / major / minor (#656).
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/error-zoo/severity-v2-headline.mjs --dir=DIR [--boot=1000]
 *
 * Frame: the latest v2 uniform row of each book. Pages whose transcription or English changed since the check are
 * left out of counts and words both. Words: #7952's words() (book-grade-7263/lib.mjs) (whitespace tokens; CJK characters / 1.5; Tibetan
 * tsheg). Grades: DIR/grades.jsonl (text-only back-score); cosmetic defects not in it count as minor (the rule the
 * cosmetic sample allowed). Correction: DIR/calib (severity-v2-calibration.mjs): for each layer × old severity, the
 * share of text-critical findings the image reader called critical (PPV) and of text-non-critical ones it called critical
 * (FOR); corrected criticals = Σ text-critical × PPV + text-non-critical × FOR. Intervals: books resampled, and the
 * calibration findings resampled within their cells, together.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withMongo } from '../../lib/mongo.mjs';
import { contentHash } from '../../lib/write-provenance.mjs';
// book-grade-7263/lib.mjs carries #7952's words() unchanged; book-grades.mjs itself runs and rewrites its results on import.
import { words } from '../book-grade-7263/lib.mjs';

const arg = (n, d) => process.argv.find((a) => a.startsWith(`--${n}=`))?.split('=').slice(1).join('=') ?? d;
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }) : []);
const LAYERS = ['transcription', 'english'];

/** A seeded RNG (mulberry32). */
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const q = (xs, p) => { const a = [...xs].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.max(0, Math.floor(p * a.length)))]; };

/** Calibration cells (uniform stratum): `${severity}|${layer}` → [{ txt, img }] booleans per predicate. */
function calibration(dir, pred) {
  const draws = new Map(readJsonl(path.join(dir, 'calib', 'draw.jsonl')).map((d) => [d.key, d]));
  const text = new Map(readJsonl(path.join(dir, arg('calib-grades', 'calib-grades-low.jsonl'))).map((g) => [g.key, g]));
  const cells = {};
  for (const v of readJsonl(path.join(dir, 'calib', 'verdicts.jsonl'))) {
    if (!v.ok || v.repeat) continue;
    v.keys.forEach((k, i) => {
      const d = draws.get(k), g = text.get(k), f = v.findings[i];
      if (!d || !g || d.stratum !== 'uniform') return;
      (cells[`${d.severity}|${d.layer}`] ??= []).push({ txt: pred.text(g), img: pred.image(f) });
    });
  }
  return cells;
}
const rates = (items) => {
  const tc = items.filter((x) => x.txt), tn = items.filter((x) => !x.txt);
  return { ppv: tc.length ? tc.filter((x) => x.img).length / tc.length : null, for: tn.length ? tn.filter((x) => x.img).length / tn.length : null, n_tc: tc.length, n_tn: tn.length };
};

async function main() {
  const dir = path.resolve(arg('dir', path.join(process.env.JOB_SCRATCH || '.', 'backscore')));
  const B = Number(arg('boot', 1000));
  const grades = new Map(readJsonl(path.join(dir, 'grades.jsonl')).map((g) => [g.key, g]));
  const defects = readJsonl(path.join(dir, 'defects.jsonl')).filter((d) => d.stratum === 'uniform' && d.method_version === '2');
  const byRow = new Map(); for (const d of defects) { if (!byRow.has(d.row)) byRow.set(d.row, []); byRow.get(d.row).push(d); }

  // Per book: the latest uniform v2 row; per page, words and counts, pages with changed text left out.
  const books = [];
  let pagesAll = 0, pagesChanged = 0;
  await withMongo(async (db) => {
    const rows = await db.collection('book_checks').find({ method_id: 'paired-fifths-check', method_version: '2', 'frame.stratum': 'uniform' },
      { projection: { _id: 1, book_id: 1, checked_at: 1, verdict: 1, page_notes: 1, text_provenance: 1, frame: 1 } }).toArray();
    const latest = new Map();
    for (const r of rows) if (!latest.has(r.book_id) || latest.get(r.book_id).checked_at < r.checked_at) latest.set(r.book_id, r);
    const langOf = new Map(defects.map((d) => [d.book_id, d.lang]));
    for (const r of latest.values()) {
      const pages = await db.collection('pages').find({ book_id: r.book_id, page_number: { $in: (r.page_notes ?? []).map((n) => n.page_number) } }, { projection: { page_number: 1, 'ocr.data': 1, 'translation.data': 1 } }).toArray();
      const live = new Map(pages.map((p) => [p.page_number, p]));
      const prov = new Map((r.text_provenance ?? []).map((t) => [t.page_number, t]));
      const ds = byRow.get(String(r._id)) ?? [];
      const book = { book_id: r.book_id, fix: r.verdict === 'fix', pages: [] };
      for (const n of r.page_notes ?? []) {
        pagesAll++;
        const t = prov.get(n.page_number), p = live.get(n.page_number);
        if (!t?.ocr_hash || !p || contentHash(p.ocr?.data ?? '') !== t.ocr_hash || contentHash(p.translation?.data ?? '') !== t.translation_hash) { pagesChanged++; continue; }
        const lang = langOf.get(r.book_id) ?? '';
        const pd = ds.filter((d) => d.page_number === n.page_number);
        book.pages.push({ words: { transcription: words(p.ocr?.data, lang), english: words(p.translation?.data, 'English') }, serious_old: n.outcome === 'serious',
          defects: pd.map((d) => { const g = grades.get(d.key); return { layer: d.layer, old: d.severity, sev: g?.severity ?? (d.severity === 'cosmetic' ? 'minor' : null), sure: g?.sure ?? false }; }) });
      }
      if (book.pages.length) books.push(book);
    }
  }, { noTimeout: true });
  const ungraded = books.flatMap((b) => b.pages.flatMap((p) => p.defects)).filter((d) => d.sev === null).length;

  const preds = {
    sure_critical: { text: (g) => g.severity === 'critical' && g.sure === true, image: (f) => f.severity === 'critical' && f.sure === true, d: (d) => d.sev === 'critical' && d.sure },
    critical: { text: (g) => g.severity === 'critical', image: (f) => f.severity === 'critical', d: (d) => d.sev === 'critical' },
  };
  const stat = (bs, cal) => {
    const out = {};
    for (const L of LAYERS) {
      const W = bs.reduce((s, b) => s + b.pages.reduce((t, p) => t + p.words[L], 0), 0) / 1000;
      const ds = bs.flatMap((b) => b.pages.flatMap((p) => p.defects.filter((d) => d.layer === L)));
      const c = (f) => ds.filter(f).length / W;
      const row = { kwords: W, old_serious_per_1k: c((d) => d.old !== 'cosmetic'), old_wrong_text_per_1k: c((d) => d.old === 'wrong_text'), major_per_1k: c((d) => d.sev === 'major') };
      for (const [name, pr] of Object.entries(preds)) {
        row[`${name}_per_1k`] = c(pr.d);
        if (cal) {
          let corr = 0;
          for (const old of ['wrong_text', 'misleads', 'cosmetic']) {
            const r = rates(cal[name][`${old}|${L}`] ?? []);
            const sel = ds.filter((d) => d.old === old), tc = sel.filter(pr.d).length, tn = sel.length - tc;
            corr += tc * (r.ppv ?? 1) + tn * (r.for ?? 0);
          }
          row[`${name}_per_1k_corrected`] = corr / W;
        }
      }
      out[L] = row;
    }
    const pages = bs.flatMap((b) => b.pages);
    out.pages = pages.length; out.books = bs.length;
    out.pct_pages_serious_old = pages.filter((p) => p.serious_old).length / pages.length;
    out.pct_pages_sure_critical = pages.filter((p) => p.defects.some(preds.sure_critical.d)).length / pages.length;
    out.pct_pages_sure_critical_transcription = pages.filter((p) => p.defects.some((d) => d.layer === 'transcription' && preds.sure_critical.d(d))).length / pages.length;
    out.pct_pages_sure_critical_english = pages.filter((p) => p.defects.some((d) => d.layer === 'english' && preds.sure_critical.d(d))).length / pages.length;
    out.pct_books_fix = bs.filter((b) => b.fix).length / bs.length;
    return out;
  };
  const calFull = { sure_critical: calibration(dir, preds.sure_critical), critical: calibration(dir, preds.critical) };
  const point = stat(books, calFull);
  // Bootstrap: books resampled; calibration findings resampled within each cell.
  const R = rng(656), pick = (a) => a[Math.floor(R() * a.length)];
  const boots = [];
  for (let i = 0; i < B; i++) {
    const bs = books.map(() => pick(books));
    const cal = Object.fromEntries(Object.entries(calFull).map(([k, cells]) => [k, Object.fromEntries(Object.entries(cells).map(([c, it]) => [c, it.map(() => pick(it))]))]));
    boots.push(stat(bs, cal));
  }
  const ci = (get) => [q(boots.map(get), 0.025), q(boots.map(get), 0.975)];
  const table = [];
  const line = (what, get) => table.push({ what, value: get(point), ci95: ci(get) });
  for (const L of LAYERS) {
    line(`${L}: sure criticals per 1k words (text-only grade)`, (s) => s[L].sure_critical_per_1k);
    line(`${L}: sure criticals per 1k words, corrected by the image calibration`, (s) => s[L].sure_critical_per_1k_corrected);
    line(`${L}: all criticals per 1k words (text-only)`, (s) => s[L].critical_per_1k);
    line(`${L}: all criticals per 1k words, corrected`, (s) => s[L].critical_per_1k_corrected);
    line(`${L}: majors per 1k words (text-only)`, (s) => s[L].major_per_1k);
    line(`${L}: OLD misleads + wrong_text per 1k words`, (s) => s[L].old_serious_per_1k);
    line(`${L}: OLD wrong_text per 1k words`, (s) => s[L].old_wrong_text_per_1k);
  }
  line('pages with a sure critical (either pane)', (s) => s.pct_pages_sure_critical);
  line('pages with a sure critical in the transcription', (s) => s.pct_pages_sure_critical_transcription);
  line('pages with a sure critical in the English', (s) => s.pct_pages_sure_critical_english);
  line('OLD pages serious', (s) => s.pct_pages_serious_old);
  line('books fix', (s) => s.pct_books_fix);
  const calN = Object.fromEntries(Object.entries(calFull.sure_critical).map(([c, it]) => [c, { n: it.length, ...rates(it) }]));
  const out = { at: new Date().toISOString(), frame: 'latest paired-fifths-check v2 uniform row per book', books: point.books, pages: point.pages, pages_left_out_text_changed: pagesChanged, pages_in_rows: pagesAll,
    kwords: { transcription: point.transcription.kwords, english: point.english.kwords }, ungraded_severe_defects: ungraded, boot: B, calibration_cells_sure_critical: calN, table };
  fs.writeFileSync(path.join(dir, 'headline.json'), JSON.stringify(out, null, 1));
  console.log(JSON.stringify({ ...out, table: undefined }, null, 1));
  for (const r of table) console.log(`${r.what.padEnd(78)} ${r.value.toFixed(3)}  [${r.ci95.map((x) => x.toFixed(3)).join(', ')}]`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
