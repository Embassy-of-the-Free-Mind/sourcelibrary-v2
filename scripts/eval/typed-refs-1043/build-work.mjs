#!/usr/bin/env node
// #1043 step 1: a work directory in the #6012 layout (books.jsonl, <dir>/manifest.jsonl, <dir>/derived/*.jsonl.gz,
// <dir>/candidates.jsonl) for the TCP same-edition books that #6012 did not align, so that
// scripts/eval/typed-refs-6012/align.mjs runs on them unchanged.
//
// PRIOR ART: scripts/eval/typed-refs-6012/ingest.mjs + match.mjs — the same layout, built from whole packages
//   (13 GB EEBO zip; no ECCO/Evans) and from catalogue matching. Here the candidates are already chosen by the
//   #1030 survey (scripts/eval/typed-editions/matches.jsonl), so for EEBO only the shards holding those texts
//   are pulled from R2 (#6012's derived/eebo/tei-pages-v1, same PARSE_VERSION), and ECCO/Evans texts are
//   fetched one XML at a time from the TCP's GitHub repositories and parsed with the same teiPages.
//   export-books.mjs exports every book; this exports the 138 only.
//
// READ-ONLY on Mongo (books projection). $0. Nothing is written to Mongo or R2. TCP text stays in scratch.
//   node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/typed-refs-1043/build-work.mjs --work=$JOB_SCRATCH/work
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { MongoClient, ObjectId } from 'mongodb';
import { argOf, sha256, getToFile, keyOf, decodeBytes, teiPages, PARSE_VERSION, UA } from '../typed-refs-6012/lib.mjs';

const WORK = argOf('work');
if (!WORK) throw new Error('--work=DIR');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../..');
const readJsonl = (f) => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const writeJsonl = (f, rows) => fs.writeFileSync(f, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));

// The #1043 filter, verbatim from the issue.
const matches = readJsonl(path.join(ROOT, 'scripts/eval/typed-editions/matches.jsonl'))
  .filter((m) => /tcp$/.test(m.source) && m.page_alignment_feasible && m.verified !== 'aligned')
  // --books=a,b (#1441): only these books' texts, for a side panel that needs two books, not 138.
  .filter((m) => !argOf('books') || argOf('books').split(',').includes(m.book_id));
const pairs = [...new Map(matches.map((m) => [`${m.source}|${m.source_id}|${m.book_id}`, m])).values()];
console.log('matches', matches.length, 'distinct pairs', pairs.length);
fs.mkdirSync(WORK, { recursive: true });
writeJsonl(path.join(WORK, 'issue-1043-matches.jsonl'), matches);

// ── books ───────────────────────────────────────────────────────────────────
const c = new MongoClient(process.env.MONGODB_URI); await c.connect();
const ids = [...new Set(pairs.map((m) => m.book_id))];
const oids = ids.filter((x) => /^[0-9a-f]{24}$/.test(x)).map((x) => new ObjectId(x));
const books = await c.db('bookstore').collection('books').find({ $or: [{ id: { $in: ids } }, { _id: { $in: oids } }] }, { projection: {
  id: 1, title: 1, author: 1, published: 1, language: 1, languages: 1, pages_count: 1, pages_ocr: 1, visible: 1, hidden_reason: 1, work_id: 1, edition_key: 1,
  ia_identifier: 1, 'image_source.provider': 1, 'image_source.identifier': 1, 'pipeline_auto.held': 1, 'pipeline_auto.status': 1 } }).toArray();
await c.close();
const byAny = new Map();
for (const b of books) { b._id = String(b._id); b.id = b.id || b._id; byAny.set(b.id, b); byAny.set(b._id, b); }
const missing = ids.filter((x) => !byAny.has(x));
if (missing.length) console.log('books not found', missing);
// align.mjs keys books by `id` and reads pages by book_id = that id.
for (const m of pairs) { const b = byAny.get(m.book_id); if (b && b.id !== m.book_id) { console.log('re-keyed', m.book_id, '->', b.id); m.book_id = b.id; } }
writeJsonl(path.join(WORK, 'books.jsonl'), books);

// ── typed texts ─────────────────────────────────────────────────────────────
const dirOf = { 'eebo-tcp': 'eebo', 'ecco-tcp': 'ecco', 'evans-tcp': 'evans' };
for (const [source, dir] of Object.entries(dirOf)) {
  const want = pairs.filter((m) => m.source === source);
  const D = path.join(WORK, dir); fs.mkdirSync(path.join(D, 'derived'), { recursive: true });
  const sids = [...new Set(want.map((m) => m.source_id))];
  const manifest = [], shard = [];
  if (source === 'eebo-tcp') {
    // #6012's manifest (on R2) names the derived shard of every EEBO text; only those shards are pulled.
    const mf = path.join(WORK, 'eebo-manifest.jsonl.gz');
    if (!fs.existsSync(mf)) await getToFile(keyOf('manifests/eebo-tcp.manifest.jsonl.gz'), mf);
    const rows = new Map(zlib.gunzipSync(fs.readFileSync(mf)).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => sids.includes(r.source_id)).map((r) => [r.source_id, r]));
    const shards = [...new Set([...rows.values()].map((r) => r.derived_shard))];
    for (const s of shards) {
      const f = path.join(WORK, 'shard-cache', s); fs.mkdirSync(path.dirname(f), { recursive: true });
      if (!fs.existsSync(f)) await getToFile(keyOf(`derived/eebo/${PARSE_VERSION}/${s}`), f);
      for (const l of zlib.gunzipSync(fs.readFileSync(f)).toString('utf8').split('\n')) {
        if (!l) continue; const r = JSON.parse(l);
        if (rows.has(r.source_id)) shard.push(r);
      }
      fs.rmSync(f);
    }
    for (const sid of sids) { const r = rows.get(sid); if (r) manifest.push({ ...r, derived_shard: `${dir}-1043.jsonl.gz`, from_6012_shard: r.derived_shard }); else console.log('not in the 6012 manifest', sid); }
  } else {
    for (const sid of sids) {
      // One repository per text; the XML is TEI P5 (the TCP's GitHub release).
      const url = `https://raw.githubusercontent.com/textcreationpartnership/${sid}/master/${sid}.xml`;
      const rawFile = path.join(D, 'raw', `${sid}.xml`); fs.mkdirSync(path.dirname(rawFile), { recursive: true });
      if (!fs.existsSync(rawFile)) {
        const res = await fetch(url, { headers: { 'user-agent': UA } });
        if (!res.ok) { console.log('fetch', sid, res.status); continue; }
        fs.writeFileSync(rawFile, Buffer.from(await res.arrayBuffer()));
      }
      const buf = fs.readFileSync(rawFile), xml = decodeBytes(buf);
      const head = xml.slice(0, Math.max(0, xml.search(/<\/teiHeader>/i)));
      const avail = (head.match(/<availability[^>]*>([\s\S]*?)<\/availability>/i) || [])[1]?.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || null;
      const pages = teiPages(xml);
      shard.push({ source, source_id: sid, parse_version: PARSE_VERSION, pages });
      manifest.push({ source, source_id: sid, title: (head.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1]?.trim() || null, url, availability: avail,
        licence_key: /CC0|Creative Commons 0|public ?domain/i.test(avail || '') ? `${source}-cc0-or-pd` : `${source}-header-silent`,
        sha256_raw: sha256(buf), bytes_raw: buf.length, retrieved_at: new Date().toISOString().slice(0, 10), parse_version: PARSE_VERSION,
        n_pages: pages.filter((p) => p.n != null || p.facs != null).length, chars: pages.reduce((a, p) => a + p.text.length, 0), gaps: pages.reduce((a, p) => a + p.gaps, 0),
        derived_shard: `${dir}-1043.jsonl.gz` });
    }
  }
  fs.writeFileSync(path.join(D, 'derived', `${dir}-1043.jsonl.gz`), zlib.gzipSync(shard.map((r) => JSON.stringify(r)).join('\n') + '\n'));
  writeJsonl(path.join(D, 'manifest.jsonl'), manifest);
  const have = new Set(manifest.map((r) => r.source_id));
  const cands = want.filter((m) => have.has(m.source_id)).map((m) => ({ source: source, source_id: m.source_id, book_id: m.book_id, tier: 'survey-1030', reason: `#1030 ${m.method}; ${m.basis}`, status: m.status }));
  writeJsonl(path.join(D, 'candidates.jsonl'), cands);
  console.log(source, 'texts', manifest.length, '/', sids.length, 'candidates', cands.length, '/', want.length);
}
