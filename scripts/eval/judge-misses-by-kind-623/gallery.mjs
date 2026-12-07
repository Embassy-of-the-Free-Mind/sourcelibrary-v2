// PRIOR ART: scripts/eval/judge-planted-sites-578/record-clean-finding.mjs (the recordPageVerdicts pattern, reused
// below for --record) and paper/figures/example-misread.png (one hand-made crop, Fitzjames 1495). Nothing else crops
// page bands from a scored difference list; searched scripts/eval/INDEX.md for "crop", "gallery", "figure".
/**
 * Gallery for the paper (#623, #571): crops of real misreads on the typed-reference study's PRINT pages (our own
 * public-domain books; never CHURRO). A difference qualifies only when both adjudicators gave the same class, R1 or R2.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/judge-misses-by-kind-623/gallery.mjs candidates
 *   node --env-file=... gallery.mjs crop --pick=<key>:<i>[:<y0>:<y1>],... --dest=<paper>/figures/gallery
 *   node --env-file=... gallery.mjs record --pick=<key>:<i>,... [--apply]   (meaning-changing R1 on served pages)
 *
 * crop: a full-width band (at least 900 px wide) from the study image at the adjudicator's height, or at y0..y1
 * (shares of the image height) when given after checking the band. No marks are drawn.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MongoClient } from 'mongodb';
import sharp from 'sharp';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(HERE, 'results');
const TY = '/root/jobs/judge-data-571/router-defaults-calib-7263/judge-cal-7866bar';
const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
const jsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const stage = process.argv[2];

const diffs = jsonl(path.join(RESULTS, 'differences.jsonl')).filter((r) => r.stratum === 'typed-print');
const verdicts = new Map(jsonl(path.join(TY, 'verdicts.jsonl')).filter((v) => v.set === 'item' && v.verdict).map((v) => [v.uid, v.verdict]));
const pages = new Map(jsonl(path.join(RESULTS, 'pages.jsonl')).filter((p) => p.stratum === 'typed-print').map((p) => [p.key, p]));
const agreed = (r) => ['R1', 'R2'].includes(r.cls_opus) && r.cls_flash === r.cls_opus;
const picks = (arg('pick') || '').split(',').filter(Boolean).map((s) => { const [key, i, y0, y1] = s.split(':'); return { key, i: +i, y0: y0 == null ? null : +y0, y1: y1 == null ? null : +y1 }; });

const client = new MongoClient(process.env.MONGODB_URI);
await client.connect();
try {
  const db = client.db('bookstore');
  const meta = async (p) => {
    const page = await db.collection('pages').findOne({ id: p.page_id }, { projection: { page_number: 1, 'ocr.data': 1, book_id: 1 } });
    const book = await db.collection('books').findOne({ $or: [{ id: p.book_id }, { _id: p.book_id }] }, { projection: { title: 1, display_title: 1, author: 1, published: 1, year: 1, publication_year: 1 } });
    return { page, book };
  };
  const has = (text, w) => String(text || '').replace(/\s+/g, ' ').includes(String(w).replace(/\s+/g, ' ').replace(/[.,;:]+$/, ''));

  if (stage === 'candidates') {
    for (const r of diffs.filter(agreed)) {
      const p = pages.get(r.key);
      console.log([r.group, r.key, r.i, r.cls_opus, `ed=${r.ed_print}`, r.misleads ? 'misleads' : '', `y=${r.y}`, JSON.stringify(r.read), '->', JSON.stringify(r.printed), `still_bad=${p?.opus?.still_bad}`].join(' '));
    }
  } else if (stage === 'crop') {
    const dest = arg('dest'); fs.mkdirSync(dest, { recursive: true });
    const out = [];
    let n = 0;
    for (const pk of picks) {
      const r = diffs.find((d) => d.key === pk.key && d.i === pk.i);
      if (!r || !agreed(r)) throw new Error(`${pk.key}:${pk.i} is not an agreed R1/R2 typed-print difference`);
      const p = pages.get(r.key), uid = r.key.slice(3), v = verdicts.get(uid);
      const img = path.join(TY, 'img', `${uid}.jpg`);
      const { width: W, height: H } = await sharp(img).metadata();
      if (W < 900) throw new Error(`${uid} is ${W} px wide`);
      const y0 = Math.max(0, Math.round((pk.y0 ?? r.y - 0.03) * H)), y1 = Math.min(H, Math.round((pk.y1 ?? r.y + 0.03) * H));
      const file = `${++n}-${uid}.png`;
      await sharp(img).extract({ left: 0, top: y0, width: W, height: y1 - y0 }).png().toFile(path.join(dest, file));
      const { page, book } = await meta(p);
      out.push({ n, file, uid, book_id: p.book_id, page_id: p.page_id, title: book?.display_title || book?.title || null, author: book?.author || null,
        year: [book?.published, book?.year, book?.publication_year].find((y) => y && y !== 'Unknown') ?? null, page_number: page?.page_number ?? null,
        reader_url: `https://sourcelibrary.org/book/${p.book_id}?page=${page?.page_number}`,
        read_word: r.read, printed_word: r.printed, class: r.cls_opus, edit_distance: r.ed_print, misleads: r.misleads,
        judge: { caught: r.group === 'caught', accept: v?.accept ?? null, fidelity: v?.fidelity ?? null },
        served_text_still_has_read_word: has(page?.ocr?.data, r.read),
        crop_px: { width: W, top: y0, bottom: y1 }, source: 'typed-reference study (#7263) image; classes from #623 (Opus and Gemini 3.8 Flash agree)' });
    }
    fs.writeFileSync(path.join(dest, 'gallery.json'), JSON.stringify({ made_by: 'scripts/eval/judge-misses-by-kind-623/gallery.mjs (#623)', items: out }, null, 2) + '\n');
    console.log(JSON.stringify(out, null, 1));
  } else if (stage === 'record') {
    // as #578 (record-clean-finding.mjs): one judged-pages row per book through the shared recordPageVerdicts
    const { recordPageVerdicts } = await import('../../lib/book-checks.mjs');
    const { contentHash } = await import('../../lib/write-provenance.mjs');
    const RUN_ID = 'judge-misses-by-kind-623', REPO = path.resolve(HERE, '../../..');
    const input = [], evidence = { method: 'judged-pages v1', source: 'judge-misses-by-kind-623 (#623)', run_id: RUN_ID, written_at: new Date().toISOString(), pages: [] };
    for (const pk of picks) {
      const r = diffs.find((d) => d.key === pk.key && d.i === pk.i);
      if (!r || r.cls_opus !== 'R1' || r.cls_flash !== 'R1' || !r.misleads) throw new Error(`${pk.key}:${pk.i} is not an agreed misleading R1`);
      const p = pages.get(r.key);
      const page = await db.collection('pages').findOne({ id: p.page_id }, { projection: { 'ocr.data': 1, 'translation.data': 1, page_number: 1 } });
      const served = has(page?.ocr?.data, r.read);
      console.log(`${r.key} p.${page?.page_number}: "${r.read}" for "${r.printed}"; served text still has it: ${served}`);
      if (!served) continue;
      const problem = `The text reads "${r.read}" where the page prints "${r.printed}"; the wrong word changes the meaning.`;
      input.push({ page_id: p.page_id, outcome: 'serious', page_verdict: 'caveat', note: problem, errors: [{ stage: 'ocr', class: 'O6', problem }],
        defects: [{ severity: 'misleads', class: 'O6', what: problem, quote: r.read }], judged: { ocr: page.ocr.data, translation: page.translation?.data ?? '' } });
      evidence.pages.push({ book_id: p.book_id, page_number: page.page_number, page_id: p.page_id, text: contentHash(page.ocr.data), read: r.read, printed: r.printed, cls_opus: r.cls_opus, cls_flash: r.cls_flash });
    }
    if (!input.length) { console.log('nothing to record'); }
    else {
      const file = path.join(REPO, 'scripts/eval/results/judged-pages', `${RUN_ID}.json`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(evidence, null, 1) + '\n');
      const res = await recordPageVerdicts(db, {
        method_id: 'judged-pages', method_version: 1, run_id: RUN_ID, checked_at: new Date(), selection: 'picked', stages: ['ocr'],
        reader: { kind: 'model', model: 'claude-opus-5-5', image_opened: true }, evidence_path: path.relative(REPO, file), reader_warning: true,
        frame: { source: 'judge-misses-by-kind-623: misreads the route judge accepted, adjudicated by Opus and Gemini 3.8 Flash', issue: 623 },
        note: 'A wrong word that changes the meaning, on a page the route judge accepted (#623). Two model adjudicators agree, reading the page image.',
        verdicts: input,
      }, { apply: process.argv.includes('--apply') });
      console.log(JSON.stringify({ inserted: res.inserted, already: res.already, failed: res.failed, rows: res.rows.map((x) => ({ book_id: x.book_id, verdict: x.verdict, pages_read: x.pages_read })) }));
    }
  } else { console.error('stage: candidates | crop | record'); process.exitCode = 2; }
} finally { await client.close(); }
