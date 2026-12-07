// PRIOR ART: scripts/eval/error-zoo/labels.mjs gathers every label store for the predictor (no per-defect class,
// severity_v2 or writing model); zoo-stats.py cross-tabs the 11-11 gather, before paired-fifths rows carried
// frame.stratum and severity_v2. This reads paired-fifths rows only, uniform stratum filterable.
// Read-only: paired-fifths defects by error-zoo class, severity, layer, and the lane that wrote the text.
// Newest row per book only (an older row read text the newer check saw). Writes JSON to argv[2].
import { MongoClient } from 'mongodb';
import { writeFileSync } from 'node:fs';
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const db = c.db('bookstore');
const rows = await db.collection('book_checks').find({ method_id: 'paired-fifths-check' },
  { projection: { book_id: 1, checked_at: 1, run_id: 1, pages_read: 1, page_notes: 1, page_findings: 1, text_provenance: 1, frame: 1, exposure: 1 } })
  .sort({ checked_at: -1 }).toArray();
const seen = new Set(); const newest = [];
for (const r of rows) { if (!seen.has(r.book_id)) { seen.add(r.book_id); newest.push(r); } }
const pageIds = []; const pidOf = new Map();
for (const r of newest) for (const p of [...(r.frame?.page_provenance ?? []), ...(r.text_provenance ?? [])]) if (p?.page_id) { pidOf.set(`${r.book_id}|${p.page_number}`, p.page_id); pageIds.push(p.page_id); }
const pages = new Map();
for (let i = 0; i < pageIds.length; i += 2000) {
  const ids = pageIds.slice(i, i + 2000);
  for await (const p of db.collection('pages').find({ id: { $in: ids } }, { projection: { id: 1, 'ocr.model': 1, 'ocr.source': 1, 'ocr.updated_at': 1, 'translation.model': 1, 'translation.source': 1 } }).batchSize(1000)) pages.set(p.id, p);
}
const books = new Map();
for await (const b of db.collection('books').find({ id: { $in: newest.map((r) => r.book_id) } }, { projection: { id: 1, language: 1, published: 1, year: 1, provider: 1, source: 1, script: 1 } }).batchSize(1000)) books.set(b.id, b);
const out = [];
for (const r of newest) {
  const b = books.get(r.book_id) ?? {};
  for (const n of r.page_notes ?? []) {
    const p = pages.get(pidOf.get(`${r.book_id}|${n.page_number}`)) ?? {};
    out.push({ stratum: r.frame?.stratum ?? r.frame?.draw?.stratum ?? r.frame?.kind, frame_keys: Object.keys(r.frame ?? {}).join(","), book: r.book_id, run: r.run_id, at: r.checked_at, page: n.page_number, outcome: n.outcome, verdict: n.verdict,
      lang: b.language, year: b.year ?? b.published ?? null, provider: b.provider ?? b.source,
      ocr_model: p.ocr?.model, ocr_source: p.ocr?.source, tr_model: p.translation?.model, tr_source: p.translation?.source,
      defects: (n.defects ?? []).map((d) => ({ layer: d.layer, cls: d.class, sev: d.severity_v2 ?? d.severity, sure: d.severity_v2_sure, what: (d.what ?? '').slice(0, 200) })) });
  }
}
writeFileSync(process.argv[2], JSON.stringify(out));
console.log('rows', rows.length, 'books', newest.length, 'pages', out.length, 'with page doc', out.filter((o) => o.ocr_model || o.tr_model).length);
await c.close();
