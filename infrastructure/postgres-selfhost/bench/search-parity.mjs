#!/usr/bin/env node
/**
 * Does our Postgres give the same search ANSWERS as Supabase? (v3 #1147, pre-switch test 1 on #943)
 *
 * bench.mjs measured speed and postgrest-parity.mjs call shapes; this compares the rows. Real searches from
 * Mongo `search_queries` supply the arguments (filters, the book of an in-book search, the BPH book set, the
 * query string of a keyword function); each call runs on Supabase and on `sl-pg-1` under the site's role and
 * statement limit, and the vector functions are also run EXACTLY on our side (no index) as the truth.
 *
 * PRIOR ART: bench/bench.mjs (latency, EXPLAIN ANALYZE, row-vector probes: the probe idea and the call list are
 * taken from it), bench/postgrest-parity.mjs (shape + id overlap of one call per function, no truth, no timeouts),
 * live-copy/equality.py (rows, not rankings), scripts/audit/scoped-page-recall.mjs (one side, scoped pages only).
 * None replays real searches on both sides against an exact ranking.
 *
 *   node --env-file=<env> search-parity.mjs sample --out=$JOB_SCRATCH/private/plan.json
 *   OURS_PSQL='<cmd that runs psql on sl-pg-1 as postgres>' \
 *     node --env-file=<env> search-parity.mjs run --plan=… --out=calls.jsonl        # pass A: both sides, indexed
 *   OURS_PSQL=… node search-parity.mjs truth --plan=… --out=truth.jsonl               # pass B: exact, ours only
 *   node search-parity.mjs summary calls.jsonl truth.jsonl [--md]
 *   OURS_PSQL=… node search-parity.mjs sweep --plan=… --out=sweep.jsonl --only=<fn,…> [--guc=ivfflat.probes] --ef=40,100,200  # diagnosis
 *   node search-parity.mjs sweepsum sweep.jsonl truth.jsonl
 *
 * OURS_PSQL is a command line whose stdin is psql's (e.g. an ssh to sl-pg-1 running `sudo -u postgres psql -d
 * postgres`); no address is in this file. Supabase is reached by scripts/lib/pg-client.mjs (SUPABASE_DB_URL, TLS).
 *
 * Read only on both sides: every call is `BEGIN READ ONLY … ROLLBACK`. One call at a time against Supabase; a
 * connection error or a server-side refusal (not a timeout) waits 60 s and is tried once more, then stops the run.
 * The plan file holds real query strings and stays private ($JOB_SCRATCH/private); the jsonl outputs hold ids,
 * scores and error codes only.
 */
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { newPgClient } from '../../../scripts/lib/pg-client.mjs';
import { navTokens } from '../../../scripts/lib/site-nav-names.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const arg = (k, d) => {
  const a = rest.find((x) => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : d;
};
const lit = (s) => `'${String(s).replace(/\0/g, '').replace(/'/g, "''")}'`;
const arr = (xs) => (xs == null ? 'null' : `array[${xs.map(lit).join(',')}]::text[]`);
const num = (x) => (x == null || x === '' || Number.isNaN(Number(x)) ? 'null' : String(Math.trunc(Number(x))));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── ours: one long-lived psql over OURS_PSQL ───────────────────────────────────────────────────────────

class Psql {
  constructor(init = '') {
    if (!process.env.OURS_PSQL) throw new Error('OURS_PSQL unset');
    this.p = spawn('bash', ['-c', `${process.env.OURS_PSQL} -XAtq -v ON_ERROR_STOP=0`], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.buf = ''; this.err = ''; this.n = 0; this.waiters = [];
    this.p.stdout.on('data', (d) => { this.buf += d; this.pump(); });
    this.p.stderr.on('data', (d) => { this.err += d; });
    this.p.on('exit', (c) => { for (const w of this.waiters) w.reject(new Error(`psql exited ${c}: ${this.err.slice(-300)}`)); });
    if (init) this.p.stdin.write(init + '\n');
  }
  pump() {
    for (;;) {
      const w = this.waiters[0];
      if (!w) return;
      const i = this.buf.indexOf(w.marker);
      if (i < 0) return;
      const out = this.buf.slice(0, i); this.buf = this.buf.slice(i + w.marker.length + 1);
      const err = this.err; this.err = '';
      this.waiters.shift(); w.resolve({ out, err });
    }
  }
  /** Run one read-only transaction; returns { json, state, err, ms }. */
  async call(sql, { role = 'anon', timeout = '3s', settings = '' } = {}) {
    const id = ++this.n; const marker = `__END__${id}`;
    // search_path as PostgREST gives the site (`public`): since #1166 the superuser's own is `pg_catalog`, where
    // neither the `vector` type of a probe literal nor the functions' unqualified tables resolve (42704, #1176).
    const block = `begin read only;\nset local role ${role};\nset local search_path = public;\nset local statement_timeout = '${timeout}';\n${settings}\n${sql};\n\\echo __STATE__ :SQLSTATE\nrollback;\n\\echo ${marker}\n`;
    const t0 = performance.now();
    const done = new Promise((resolve, reject) => this.waiters.push({ marker, resolve, reject }));
    this.p.stdin.write(block);
    const { out, err } = await done;
    const lines = out.split('\n').filter(Boolean);
    const st = lines.find((l) => l.startsWith('__STATE__'));
    const state = st ? st.split(' ')[1] : 'XXXXX';
    const body = lines.filter((l) => !l.startsWith('__STATE__')).join('\n');
    return { json: state === '00000' && body ? JSON.parse(body) : null, state, err: state === '00000' ? null : (err.split('\n').find((l) => /ERROR:/.test(l)) || err.trim().split('\n').slice(-1)[0])?.slice(0, 200), ms: performance.now() - t0 };
  }
  async query(sql) { // superuser read (sampling, lag); json in, json out
    const r = await this.call(sql, { role: 'postgres', timeout: '120s' });
    if (r.state !== '00000') throw new Error(`ours: ${r.err}`);
    return r.json;
  }
  end() { this.p.stdin.end(); }
}

// ── Supabase: one client, one call at a time ───────────────────────────────────────────────────────────

class Supa {
  async open() { this.c = newPgClient({ direct: true }); this.c.on('error', () => {}); await this.c.connect(); }
  async call(sql, { role = 'anon', timeout = '3s', settings = '' } = {}) {
    for (let attempt = 0; ; attempt++) {
      const t0 = performance.now();
      try {
        await this.c.query('begin read only');
        await this.c.query(`set local role ${role}`);
        await this.c.query(`set local statement_timeout = '${timeout}'`);
        for (const s of settings.split(';').map((x) => x.trim()).filter(Boolean)) await this.c.query(s);
        const r = await this.c.query(sql);
        await this.c.query('rollback');
        return { json: r.rows[0] ? Object.values(r.rows[0])[0] : null, state: '00000', err: null, ms: performance.now() - t0 };
      } catch (e) {
        const ms = performance.now() - t0;
        await this.c.query('rollback').catch(() => {});
        // a statement error (timeout, permission, bad argument) is an answer; a broken connection is not
        if (e.code && !/^(08|53|57P)/.test(e.code)) return { json: null, state: e.code, err: String(e.message).slice(0, 200), ms };
        if (attempt >= 1) throw new Error(`supabase unavailable twice: ${e.code ?? ''} ${e.message}`);
        console.error(`supabase: ${e.code ?? ''} ${String(e.message).slice(0, 120)}; waiting 60 s`);
        await sleep(60_000);
        await this.c.end().catch(() => {});
        await this.open();
      }
    }
  }
  async query(sql) { const r = await this.call(sql, { role: 'postgres', timeout: '20s' }); if (r.state !== '00000') throw new Error(`supabase: ${r.err}`); return r.json; }
  end() { return this.c.end(); }
}

// ── the functions, as the site calls them ──────────────────────────────────────────────────────────────

/**
 * kind: vector | keyword. key: the returned id column. table/col: where the id lives, for the lag check.
 * k: how many of the top are compared (10, or match_count when smaller). sig: a row signature to tell a
 * changed row (copy lag) from a re-ranked one.
 */
const FN = {
  match_semantic: { kind: 'vector', key: 'page_id', table: 'page_translations', col: 'page_id', sig: 'md5(embedding::text)', area: 'global page search' },
  match_pages_in_books: { kind: 'vector', key: 'page_id', table: 'page_translations', col: 'page_id', sig: 'md5(embedding::text)', area: 'in-book' },
  match_books_semantic: { kind: 'vector', key: 'book_id', table: 'book_embeddings', col: 'book_id', sig: 'md5(embedding::text)', area: 'book-level' },
  match_semantic_untranslated: { kind: 'vector', key: 'page_id', table: 'page_translations', col: 'page_id', sig: 'md5(embedding::text)', area: 'global page search (original-text lane)', role: 'service_role', timeout: '4s' },
  match_page_texts: { kind: 'vector', key: 'page_id', table: 'page_texts', col: 'page_id', sig: 'md5(embedding::text)', area: 'localized vector (es)' },
  match_gallery_text: { kind: 'vector', key: 'id', table: 'gallery_text_embeddings', col: 'id', sig: 'md5(embedding::text)', area: 'gallery' },
  match_clip_text: { kind: 'vector', key: 'id', table: 'clip_embeddings', col: 'id', sig: 'md5(embedding::text)', area: 'gallery (CLIP)' },
  match_artworks_semantic: { kind: 'vector', key: 'book_id', table: 'artwork_embeddings', col: 'book_id', sig: 'md5(embedding::text)', area: 'artworks' },
  match_site_pages: { kind: 'vector', key: 'url', table: 'site_pages', col: 'url', sig: "md5(string_agg(md5(embedding::text), ',' order by id))", group: true, area: 'site pages' },
  match_pages_in_scope: { kind: 'vector', key: 'page_id', table: 'page_translations', col: 'page_id', sig: 'md5(embedding::text)', area: 'partner (BPH) pages' },
  match_books_semantic_in_books: { kind: 'vector', key: 'book_id', table: 'book_embeddings', col: 'book_id', sig: 'md5(embedding::text)', area: 'partner (BPH) books' },
  match_gallery_text_in_books: { kind: 'vector', key: 'id', table: 'gallery_text_embeddings', col: 'id', sig: 'md5(embedding::text)', area: 'partner (BPH) gallery' },
  search_page_texts: { kind: 'keyword', key: 'page_id', table: 'page_texts', col: 'page_id', sig: 'md5(tsv::text)', score: 'similarity', area: 'localized lexical (es)' },
  match_site_pages_by_name: { kind: 'keyword', key: 'url', table: 'site_pages', col: 'url', sig: "md5(string_agg(md5(coalesce(names::text,'')||coalesce(weight::text,'')), ',' order by id))", group: true, score: 'weight', area: 'site pages by name' },
};

/** The SQL of one call: one json value, the ranked [id, score] list. */
function callSql(c) {
  const f = FN[c.fn];
  const sc = f.score || 'similarity';
  const inner = c.sql;
  return `select coalesce(json_agg(json_build_array(t.${f.key}, (to_jsonb(t)->>'${sc}')) order by t.ordinality), '[]'::json) from ${inner} with ordinality as t`;
}

/** Exact truth: the same call with the vector index off — except the BPH page scope, whose function is
 * bounded work by design (nearest books + one HNSW pass); its truth is the exact ranking of the scope's pages. */
function truthSql(c) {
  if (c.fn === 'match_pages_in_scope') {
    return `select coalesce(json_agg(json_build_array(s.page_id, s.sim) order by s.d), '[]'::json) from (select page_id, (embedding <=> ${c.vec}) d, 1 - (embedding <=> ${c.vec}) sim from page_translations where book_id = any(${c.scopeSql}) and embedding is not null and 1 - (embedding <=> ${c.vec}) > ${c.threshold} order by embedding <=> ${c.vec} limit ${c.count}) s`;
  }
  return callSql(c);
}

// ── sample ─────────────────────────────────────────────────────────────────────────────────────────────

async function sample() {
  const { MongoClient } = await import('mongodb');
  const mc = new MongoClient(process.env.MONGODB_URI); await mc.connect();
  const db = mc.db(process.env.MONGODB_DB || 'bookstore');
  const sq = db.collection('search_queries');
  const since = new Date(Date.now() - 14 * 864e5);
  const hosts = { $in: ['sourcelibrary.org', 'bph.sourcelibrary.org'] };
  const draw = async (match, n) => sq.aggregate([{ $match: { ts: { $gte: since }, host: hosts, ok: { $ne: false }, ...match } }, { $sample: { size: n * 3 } }]).toArray();
  const distinct = (rows, n, keyf = (r) => (r.query || '').trim().toLowerCase()) => {
    const seen = new Set(); const out = [];
    for (const r of rows) { const k = keyf(r); if (!k || seen.has(k)) continue; seen.add(k); out.push(r); if (out.length >= n) break; }
    return out;
  };
  const N = { page: 60, pageLang: 20, inbook: 50, book: 50, untr: 30, site: 30, nav: 40, lex: 40, pt: 20, gal: 30, clip: 20, art: 20, bphPages: 40, bphBooks: 30, bphGal: 20 };
  const S = {
    page: distinct(await draw({ route: { $in: ['search', 'search.semantic.page'] }, tenant_slug: null, 'filters.book_id': { $exists: false } }, N.page), N.page),
    pageLang: distinct(await draw({ route: { $in: ['search', 'search.semantic.page'] }, tenant_slug: null, 'filters.languages.0': { $exists: true } }, N.pageLang), N.pageLang),
    inbook: distinct(await draw({ 'filters.book_id': { $exists: true, $ne: null } }, N.inbook), N.inbook, (r) => `${r.filters.book_id}|${(r.query || '').toLowerCase()}`),
    book: distinct(await draw({ route: { $in: ['search', 'search.semantic.book'] }, tenant_slug: null }, N.book), N.book),
    untr: distinct(await draw({ route: 'search', tenant_slug: null, 'filters.untranslated_lane': { $exists: true } }, N.untr), N.untr),
    site: distinct(await draw({ route: 'search', tenant_slug: null }, N.site), N.site),
    nav: distinct((await draw({ route: 'search', tenant_slug: null }, N.nav * 3)).filter((r) => { const t = navTokens(r.query || ''); return t.length > 0 && t.length <= 6; }), N.nav),
    lex: distinct(await draw({ route: 'search', tenant_slug: null }, N.lex), N.lex),
    pt: distinct(await draw({ route: 'search', tenant_slug: null }, N.pt), N.pt),
    gal: distinct(await draw({ route: 'search', tenant_slug: null }, N.gal), N.gal),
    clip: distinct(await draw({ route: 'search', tenant_slug: null }, N.clip), N.clip),
    art: distinct(await draw({ route: 'search', tenant_slug: null }, N.art), N.art),
    bphPages: distinct(await draw({ tenant_slug: 'bph' }, N.bphPages), N.bphPages),
    bphBooks: distinct(await draw({ tenant_slug: 'bph' }, N.bphBooks), N.bphBooks),
    bphGal: distinct(await draw({ tenant_slug: 'bph' }, N.bphGal), N.bphGal),
  };
  // the BPH shelf, as tenantSearchScope reads it
  const bphTenant = (await sq.findOne({ tenant_slug: 'bph', tenant_id: { $ne: null } }))?.tenant_id;
  const bphIds = (await db.collection('books').find({ tenantId: bphTenant, visible: true, hidden: { $ne: true } }, { projection: { _id: 0, id: 1 } }).toArray()).map((d) => d.id).filter(Boolean).sort();
  await mc.close();

  // probes from OUR side (Supabase is not read for them): even index = one row's vector, odd = the
  // normalised mean of two rows of different books
  const ours = new Psql();
  const probes = async (table, n, { where = 'true', bookCol = 'book_id', pct = 0.05, cast = 'vector' } = {}) => {
    const sql = `select json_agg(json_build_array(e, b)) from (select embedding::text e, ${bookCol}::text b from ${table} tablesample system (${pct}) where embedding is not null and ${where} limit ${n * 3}) x`;
    const rows = (await ours.query(sql)) || [];
    const out = []; const used = new Set();
    for (let i = 0; out.length < n && i < rows.length; i++) {
      if (used.has(i)) continue;
      used.add(i);
      if (out.length % 2 === 0) out.push({ kind: 'row', vec: `${lit(rows[i][0])}::${cast}` });
      else {
        // the partner comes from the far end of the draw, so it is of another book (and another sampled block)
        let j = rows.length - 1;
        while (j > i && (used.has(j) || rows[j][1] === rows[i][1])) j--;
        if (j <= i) continue;
        used.add(j);
        out.push({ kind: 'blend', vec: `l2_normalize(${lit(rows[i][0])}::${cast} + ${lit(rows[j][0])}::${cast})` });
      }
    }
    if (out.length < n) throw new Error(`only ${out.length} probes from ${table}`);
    return out;
  };
  const bookProbe = async (bookId, kind) => {
    const r = await ours.query(`select json_build_array((select embedding::text from page_translations where book_id = ${lit(bookId)} and embedding is not null order by random() limit 1), (select embedding::text from page_translations tablesample system (0.001) where embedding is not null limit 1))`);
    if (!r?.[0]) return null;
    return kind === 'row' ? `${lit(r[0])}::vector` : `l2_normalize(${lit(r[0])}::vector + ${lit(r[1])}::vector)`;
  };
  const bphSql = arr(bphIds);
  const P = {
    page: await probes('page_translations', N.page + N.pageLang + N.untr, { pct: 0.01 }),
    pt: await probes('page_texts', N.pt, { where: "lang = 'es'", pct: 5 }),
    book: await probes('book_embeddings', N.book, { pct: 5 }),
    gal: await probes('gallery_text_embeddings', N.gal + N.bphGal, { pct: 1 }),
    clip: await probes('clip_embeddings', N.clip, { pct: 0.5 }),
    art: await probes('artwork_embeddings', N.art, { pct: 20, cast: 'halfvec' }),
    site: await probes('site_pages', N.site, { bookCol: 'url', pct: 20 }),
    bph: await probes('page_translations', N.bphPages + N.bphBooks, { where: `book_id = any(${bphSql})`, pct: 0.5 }),
  };

  const calls = [];
  const add = (fn, src, probe, sql, extra = {}) => calls.push({ qid: `${fn}#${calls.filter((c) => c.fn === fn).length}`, fn, src: String(src._id), probe: probe?.kind ?? null, vec: probe?.vec, sql, k: Math.min(10, extra.count ?? 10), ...extra });
  const F = (r) => r.filters || {};
  const langs = (x) => (Array.isArray(x) && x.length ? x : null);
  let pi = 0;
  for (const r of [...S.page, ...S.pageLang]) {
    const p = P.page[pi++]; const f = F(r);
    const count = Number(f.max_per_book) > 0 ? 50 : 40;
    const ymin = f.year_from ?? f.year_min; const ymax = f.year_to ?? f.year_max;
    add('match_semantic', r, p, `match_semantic(${p.vec}, 0.3, ${count}, null, ${f.language ? lit(f.language) : 'null'}, ${num(ymin)}, ${num(ymax)}, ${arr(langs(f.languages))}, ${arr(langs(f.exclude_languages))})`, { count, filtered: !!(f.language || langs(f.languages) || langs(f.exclude_languages) || ymin || ymax) });
  }
  for (const r of S.untr) {
    const p = P.page[pi++];
    add('match_semantic_untranslated', r, p, `match_semantic_untranslated(${p.vec}, 0.3, 20)`, { count: 20 });
  }
  let i = 0;
  for (const r of S.inbook) {
    const kind = i++ % 2 ? 'blend' : 'row';
    const vec = await bookProbe(F(r).book_id, kind);
    if (!vec) continue; // a book with no page vectors: the site asks the same and both sides answer nothing
    add('match_pages_in_books', r, { kind, vec }, `match_pages_in_books(${vec}, ${arr([F(r).book_id])}, 0.3, 10)`, { count: 10 });
  }
  S.book.forEach((r, j) => { const p = P.book[j]; const f = F(r); add('match_books_semantic', r, p, `match_books_semantic(${p.vec}, 0.3, 25, ${f.language ? lit(f.language) : 'null'}, null, null)`, { count: 25 }); });
  S.pt.forEach((r, j) => { const p = P.pt[j]; add('match_page_texts', r, p, `match_page_texts(${p.vec}, 'es', 0.3, 40, null, null, null, null, null)`, { count: 40 }); });
  S.gal.forEach((r, j) => { const p = P.gal[j]; add('match_gallery_text', r, p, `match_gallery_text(${p.vec}, 0.15, 70)`, { count: 70 }); });
  S.clip.forEach((r, j) => { const p = P.clip[j]; add('match_clip_text', r, p, `match_clip_text(${p.vec}, 0.18, 44)`, { count: 44 }); });
  S.art.forEach((r, j) => { const p = P.art[j]; add('match_artworks_semantic', r, p, `match_artworks_semantic(${p.vec}, 0.3, 12, null, null, null, null)`, { count: 12 }); });
  S.site.forEach((r, j) => { const p = P.site[j]; add('match_site_pages', r, p, `match_site_pages(${p.vec}, 0.64, 6, null)`, { count: 6 }); });
  S.bphPages.forEach((r, j) => { const p = P.bph[j]; add('match_pages_in_scope', r, p, `match_pages_in_scope(${p.vec}, ${bphSql}, 0.3, 40)`, { count: 40, threshold: 0.3, scopeSql: bphSql, scope: 'bph' }); });
  S.bphBooks.forEach((r, j) => { const p = P.bph[N.bphPages + j]; add('match_books_semantic_in_books', r, p, `match_books_semantic_in_books(${p.vec}, ${bphSql}, 0.3, 25, null, null, null)`, { count: 25, scope: 'bph' }); });
  S.bphGal.forEach((r, j) => { const p = P.gal[N.gal + j]; add('match_gallery_text_in_books', r, p, `match_gallery_text_in_books(${p.vec}, ${bphSql}, 0.15, 70)`, { count: 70, scope: 'bph' }); });
  for (const r of S.lex) add('search_page_texts', r, null, `search_page_texts(${lit(r.query.trim())}, 'es', 25, null, null, null, null)`, { count: 25 });
  for (const r of S.nav) add('match_site_pages_by_name', r, null, `match_site_pages_by_name(${arr(navTokens(r.query))}, 80, null)`, { count: 80 });
  ours.end();

  const per = {}; for (const c of calls) per[c.fn] = (per[c.fn] || 0) + 1;
  fs.writeFileSync(arg('out'), JSON.stringify({ sampled_at: new Date().toISOString(), since: since.toISOString(), bph_books: bphIds.length, calls }));
  console.log(`${calls.length} calls from ${new Set(calls.map((c) => c.src)).size} logged searches; BPH shelf ${bphIds.length} books`);
  console.log(per);
}

// ── run (pass A): both sides, indexed, then the lag check on what differs ───────────────────────────────

async function existsAndSig(side, f, ids) {
  if (!ids.length) return {};
  const sql = f.group
    ? `select coalesce(json_object_agg(k, s), '{}'::json) from (select ${f.col} k, ${f.sig} s from ${f.table} where ${f.col} = any(${arr(ids)}) group by ${f.col}) x`
    : `select coalesce(json_object_agg(${f.col}, ${f.sig}), '{}'::json) from ${f.table} where ${f.col} = any(${arr(ids)})`;
  return side.query(sql);
}

async function run() {
  const plan = JSON.parse(fs.readFileSync(arg('plan'), 'utf8'));
  const outPath = arg('out');
  const done = new Set(fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).qid) : []);
  const out = fs.createWriteStream(outPath, { flags: 'a' });
  const only = arg('only');
  const ours = new Psql();
  const sb = new Supa(); await sb.open();
  const lag = await ours.query(`select json_agg(json_build_object('sub', subname, 'since_last_report_s', extract(epoch from now() - latest_end_time), 'since_last_msg_s', extract(epoch from now() - last_msg_receipt_time))) from pg_stat_subscription`);
  out.write(JSON.stringify({ qid: `_lag_start_${Date.now()}`, lag, at: new Date().toISOString() }) + '\n');
  console.error('lag at start', JSON.stringify(lag));
  let n = 0;
  for (const c of plan.calls) {
    if (done.has(c.qid) || (only && !only.split(',').includes(c.fn))) continue;
    const f = FN[c.fn];
    const opt = { role: f.role || 'anon', timeout: f.timeout || '3s' };
    const sql = callSql(c);
    const o = await ours.call(sql, opt);
    const s = await sb.call(sql, opt);
    const rec = { qid: c.qid, fn: c.fn, probe: c.probe, k: c.k, filtered: c.filtered ?? null, scope: c.scope ?? null, at: new Date().toISOString(),
      ours: { state: o.state, err: o.err, ms: Math.round(o.ms), rows: o.json }, sb: { state: s.state, err: s.err, ms: Math.round(s.ms), rows: s.json } };
    // lag / changed-row check on every id in either top-k that the other side's top-k does not hold
    if (o.json && s.json) {
      const ok = new Set(o.json.slice(0, c.k).map((r) => r[0])); const sk = new Set(s.json.slice(0, c.k).map((r) => r[0]));
      const diff = [...new Set([...ok, ...sk])].filter((x) => !(ok.has(x) && sk.has(x)));
      if (diff.length) {
        const [so, ss] = [await existsAndSig(ours, f, diff), await existsAndSig(sb, f, diff)];
        rec.diff = diff.map((id) => ({ id, ours: so[id] ? 1 : 0, sb: ss[id] ? 1 : 0, same_row: so[id] && ss[id] ? so[id] === ss[id] : null }));
      }
    }
    out.write(JSON.stringify(rec) + '\n');
    if (++n % 25 === 0) console.error(`${n} calls (${c.qid})`);
  }
  const lagEnd = await ours.query(`select json_agg(json_build_object('sub', subname, 'since_last_report_s', extract(epoch from now() - latest_end_time))) from pg_stat_subscription`);
  out.write(JSON.stringify({ qid: `_lag_end_${Date.now()}`, lag: lagEnd, at: new Date().toISOString() }) + '\n');
  ours.end(); await sb.end(); out.end();
  console.error(`run: ${n} calls`);
}

// ── truth (pass B): exact, ours only, a session of its own (no cached plan from an indexed run) ─────────

async function truth() {
  const plan = JSON.parse(fs.readFileSync(arg('plan'), 'utf8'));
  const outPath = arg('out');
  const done = new Set(fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).qid) : []);
  const out = fs.createWriteStream(outPath, { flags: 'a' });
  const only = arg('only');
  const ours = new Psql('set enable_indexscan = off;');
  let n = 0;
  for (const c of plan.calls) {
    const f = FN[c.fn];
    if (f.kind !== 'vector' || done.has(c.qid) || (only && !only.split(',').includes(c.fn))) continue;
    const t = await ours.call(truthSql(c), { role: f.role || 'anon', timeout: '0', settings: 'set local enable_indexscan = off;' });
    out.write(JSON.stringify({ qid: c.qid, fn: c.fn, truth: { state: t.state, err: t.err, ms: Math.round(t.ms), rows: t.json } }) + '\n');
    if (++n % 10 === 0) console.error(`truth ${n} (${c.qid}, ${Math.round(t.ms)} ms)`);
  }
  ours.end(); out.end();
  console.error(`truth: ${n} calls`);
}

// ── sweep (diagnosis): ours only, the indexed call again at several widths of one index GUC ───────────
// --guc=hnsw.ef_search (default) or ivfflat.probes, --ef=<values>. `SET LOCAL` inside the read-only
// transaction, so nothing persists on the box. Answers "would a wider walk close the gap?" without touching
// the index or a role setting. A function that sets the GUC itself (match_semantic_untranslated sets
// ef_search 400 in its body) overrides the sweep: its rows show no change by construction.

async function sweep() {
  const plan = JSON.parse(fs.readFileSync(arg('plan'), 'utf8'));
  const outPath = arg('out');
  const efs = arg('ef', '40,100,200').split(',').map(Number);
  const guc = arg('guc', 'hnsw.ef_search');
  if (!/^(hnsw\.ef_search|ivfflat\.probes)$/.test(guc)) throw new Error(`--guc must be hnsw.ef_search or ivfflat.probes`);
  const only = arg('only');
  const done = new Set(fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8').split('\n').filter(Boolean).map((l) => { const r = JSON.parse(l); return `${r.qid}@${r.guc || 'hnsw.ef_search'}@${r.ef}`; }) : []);
  const out = fs.createWriteStream(outPath, { flags: 'a' });
  const ours = new Psql();
  let n = 0;
  for (const c of plan.calls) {
    const f = FN[c.fn];
    if (f.kind !== 'vector' || (only && !only.split(',').includes(c.fn))) continue;
    for (const ef of efs) {
      if (done.has(`${c.qid}@${guc}@${ef}`)) continue;
      const o = await ours.call(callSql(c), { role: f.role || 'anon', timeout: f.timeout || '3s', settings: `set local ${guc} = ${Math.trunc(ef)};` });
      out.write(JSON.stringify({ qid: c.qid, fn: c.fn, guc, ef, k: c.k, ours: { state: o.state, ms: Math.round(o.ms), rows: o.json } }) + '\n');
      if (++n % 25 === 0) console.error(`sweep ${n} (${c.qid} ef ${ef})`);
    }
  }
  ours.end(); out.end();
  console.error(`sweep: ${n} calls`);
}

/** sweepsum <sweep.jsonl> <truth.jsonl>: mean recall@10 against the exact top 10, per function and ef_search. */
function sweepsum() {
  const [sw, tr] = rest.filter((x) => !x.startsWith('--'));
  const truths = new Map();
  for (const l of fs.readFileSync(tr, 'utf8').split('\n').filter(Boolean)) { const r = JSON.parse(l); if (r.truth?.state === '00000') truths.set(r.qid, r.truth.rows); }
  const agg = {};
  for (const l of fs.readFileSync(sw, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(l); const t = truths.get(r.qid);
    const a = ((agg[`${r.fn}|${r.guc || 'hnsw.ef_search'}`] ||= {})[r.ef] ||= { n: 0, rec: [], to: 0, ms: [] });
    a.n++;
    if (r.ours.state === '57014') { a.to++; continue; }
    if (r.ours.state !== '00000' || !t) continue;
    a.ms.push(r.ours.ms);
    const ti = new Set(t.slice(0, r.k).map((x) => x[0]));
    a.rec.push(ti.size ? (r.ours.rows || []).slice(0, r.k).filter((x) => ti.has(x[0])).length / ti.size : 1);
  }
  console.log('| function | setting | value | n | recall@10 ours | timeouts | p50 ms |');
  console.log('|---|---|---|---|---|---|---|');
  for (const [key, byEf] of Object.entries(agg)) for (const [ef, a] of Object.entries(byEf).sort((x, y) => x[0] - y[0])) {
    const [fn, g] = key.split('|');
    const m = a.rec.length ? (a.rec.reduce((x, y) => x + y, 0) / a.rec.length).toFixed(3) : '—';
    const s = [...a.ms].sort((x, y) => x - y);
    console.log(`| \`${fn}\` | ${g} | ${ef} | ${a.n} | ${m} | ${a.to} | ${s.length ? s[Math.ceil(s.length / 2) - 1] : '—'} |`);
  }
}

// ── summary ────────────────────────────────────────────────────────────────────────────────────────────

const EPS = 1e-9;
function classify(r, t) {
  // why the two top-k lists differ, in the issue's words
  const k = r.k;
  const o = r.ours.rows.slice(0, k); const s = r.sb.rows.slice(0, k);
  const lagIds = new Set((r.diff || []).filter((d) => d.ours !== d.sb || d.same_row === false).map((d) => d.id));
  if (lagIds.size) return 'copy lag';
  const oi = o.map((x) => x[0]); const si = s.map((x) => x[0]);
  const sameSet = oi.length === si.length && oi.every((x) => si.includes(x));
  const score = (rows) => new Map(rows.map((x) => [x[0], Number(x[1])]));
  if (sameSet) {
    const so = score(o); const ss = score(s);
    const tied = oi.every((id, i) => id === si[i] || Math.abs(so.get(id) - ss.get(si[i])) < EPS);
    return tied ? 'tie order' : 'sort order';
  }
  // different sets: a tie at the cut-off, or the index walk
  const cutO = Number(o[o.length - 1]?.[1]); const cutS = Number(s[s.length - 1]?.[1]);
  const extra = [...o.filter((x) => !si.includes(x[0])), ...s.filter((x) => !oi.includes(x[0]))];
  if (extra.every((x) => Math.abs(Number(x[1]) - cutO) < EPS || Math.abs(Number(x[1]) - cutS) < EPS) && Math.abs(cutO - cutS) < EPS) return 'tie at the cut-off';
  if (FN[r.fn].kind === 'vector') {
    if (t) {
      const ti = new Set(t.slice(0, k).map((x) => x[0]));
      const ro = oi.filter((x) => ti.has(x)).length; const rs = si.filter((x) => ti.has(x)).length;
      return ro < rs ? 'index walk (ours missed true rows)' : ro > rs ? 'index walk (Supabase missed true rows)' : 'index walk (both miss, differently)';
    }
    return 'index walk';
  }
  return 'unexplained';
}

function summary() {
  const files = rest.filter((x) => !x.startsWith('--'));
  const calls = new Map(); const truths = new Map(); const lags = [];
  for (const f of files) for (const line of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line);
    if (r.qid.startsWith('_lag')) { lags.push(r); continue; }
    if (r.truth) truths.set(r.qid, r.truth); else calls.set(r.qid, r);
  }
  const byFn = {};
  const worst = [];
  for (const r of calls.values()) {
    const f = FN[r.fn]; const k = r.k;
    const b = (byFn[r.fn] ||= { n: 0, both: 0, identical: 0, overlap: [], recO: [], recS: [], toO: 0, toS: 0, errO: 0, errS: 0, empty: 0, lagged: 0, causes: {}, worseO: 0, truthN: 0, truthErr: 0, ms: { o: [], s: [] } });
    b.n++;
    const to = (x) => x.state === '57014';
    if (to(r.ours)) b.toO++; else if (r.ours.state !== '00000') b.errO++;
    if (to(r.sb)) b.toS++; else if (r.sb.state !== '00000') b.errS++;
    if (r.ours.state === '00000') b.ms.o.push(r.ours.ms);
    if (r.sb.state === '00000') b.ms.s.push(r.sb.ms);
    const tr = truths.get(r.qid);
    if (tr && tr.state !== '00000') b.truthErr++;
    const lagIds = new Set((r.diff || []).filter((d) => d.ours !== d.sb || d.same_row === false).map((d) => d.id));
    if (lagIds.size) b.lagged++;
    const strip = (rows) => (rows || []).filter((x) => !lagIds.has(x[0]));
    const truth = tr?.state === '00000' ? strip(tr.rows).slice(0, k) : null;
    const recall = (rows) => {
      if (!truth) return null;
      const ti = new Set(truth.map((x) => x[0]));
      if (ti.size === 0) return rows.length === 0 ? 1 : 1; // nothing true above the threshold: nothing to miss
      return rows.slice(0, k).filter((x) => ti.has(x[0])).length / ti.size;
    };
    // recall is paired: only calls both sides answered (a timeout is counted in its own column, not as recall 0)
    if (truth && r.ours.state === '00000' && r.sb.state === '00000') {
      b.truthN++;
      b.recO.push(recall(strip(r.ours.rows)));
      b.recS.push(recall(strip(r.sb.rows)));
    }
    if (r.ours.state !== '00000' || r.sb.state !== '00000') {
      const cause = `timeout or error (${to(r.ours) ? 'ours timed out' : r.ours.state !== '00000' ? `ours ${r.ours.state}` : 'ours ok'}, ${to(r.sb) ? 'Supabase timed out' : r.sb.state !== '00000' ? `Supabase ${r.sb.state}` : 'Supabase ok'})`;
      b.causes[cause] = (b.causes[cause] || 0) + 1;
      worst.push({ qid: r.qid, fn: r.fn, cause, gap: 1, ro: null, rs: null, probe: r.probe, filtered: r.filtered, ms_ours: r.ours.ms, ms_sb: r.sb.ms });
      continue;
    }
    b.both++;
    const o = strip(r.ours.rows).slice(0, k).map((x) => x[0]); const s = strip(r.sb.rows).slice(0, k).map((x) => x[0]);
    if (!o.length && !s.length) b.empty++;
    const same = o.length === s.length && o.every((x, i) => x === s[i]);
    if (same) b.identical++;
    const ov = Math.max(o.length, s.length) ? o.filter((x) => s.includes(x)).length / Math.max(o.length, s.length) : 1;
    b.overlap.push(ov);
    if (!same) {
      const cause = classify(r, truth);
      b.causes[cause] = (b.causes[cause] || 0) + 1;
      const ro = truth ? recall(strip(r.ours.rows)) : null; const rs = truth ? recall(strip(r.sb.rows)) : null;
      if (ro != null && rs != null && (rs - ro) * Math.min(k, 10) >= 3 - EPS) b.worseO++;
      worst.push({ qid: r.qid, fn: r.fn, cause, gap: 1 - ov, overlap: ov, ro, rs, probe: r.probe, filtered: r.filtered });
    }
  }
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const p = (a, q) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.ceil(q * s.length) - 1)]; };
  const f2 = (x) => (x == null ? '—' : x.toFixed(3));
  const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : '—');
  const rows = [];
  for (const [fn, b] of Object.entries(byFn).sort((x, y) => (FN[x[0]].kind + x[0]).localeCompare(FN[y[0]].kind + y[0]))) {
    const f = FN[fn];
    const mo = mean(b.recO); const ms = mean(b.recS);
    let verdict;
    // An error that is not a timeout (a missing type, a permission) is a broken call, not a pass: on 2026-11-27 every
    // call on our side failed with 42704 and the lines below printed PASS, because no answered call means no recall
    // gap (#1176).
    if (b.both === 0 || b.errO > b.errS || b.truthErr > 0) verdict = `FAIL (no comparison: errors ours ${b.errO}, Supabase ${b.errS}, truth ${b.truthErr})`;
    else if (f.kind === 'keyword') {
      const unexplained = b.causes.unexplained || 0;
      verdict = b.identical / b.both >= 0.98 - EPS && unexplained === 0 && b.toO <= b.toS ? 'PASS' : unexplained === 0 && b.toO <= b.toS ? 'PASS (differences are ties or lag)' : 'FAIL';
    } else {
      verdict = (b.truthN === 0 || (mo >= ms - 0.02 - EPS)) && b.worseO <= 0.05 * b.truthN && b.toO <= b.toS ? 'PASS' : 'FAIL';
    }
    rows.push({ fn, area: f.area, kind: f.kind, n: b.n, both_answered: b.both, identical: pct(b.identical, b.both), overlap: f2(mean(b.overlap)), recall_ours: f2(mo), recall_sb: f2(ms), worse3: b.worseO, timeouts_ours: b.toO, timeouts_sb: b.toS, errors_ours: b.errO, errors_sb: b.errS, empty_both: b.empty, lag_affected: b.lagged, truth_n: b.truthN, truth_err: b.truthErr, p50_ms_ours: Math.round(p(b.ms.o, 0.5) ?? 0), p50_ms_sb: Math.round(p(b.ms.s, 0.5) ?? 0), causes: b.causes, verdict });
  }
  worst.sort((a, b) => (b.rs ?? 0) - (b.ro ?? 0) - ((a.rs ?? 0) - (a.ro ?? 0)) || b.gap - a.gap);
  const res = { lags, functions: rows, worst: worst.slice(0, 40), calls: calls.size, truths: truths.size };
  if (rest.includes('--md')) {
    console.log('| function | what | n (both answered) | identical top 10 | mean overlap | recall@10 ours | recall@10 Supabase | ours ≥3 worse | timeouts ours / Supabase | p50 ms ours / Supabase (wall, from main) | verdict |');
    console.log('|---|---|---|---|---|---|---|---|---|---|---|');
    for (const r of rows) console.log(`| \`${r.fn}\` | ${r.area} | ${r.n} (${r.both_answered}) | ${r.identical} | ${r.overlap} | ${r.recall_ours} | ${r.recall_sb} | ${r.kind === 'vector' ? r.worse3 : '—'} | ${r.timeouts_ours} / ${r.timeouts_sb} | ${r.p50_ms_ours} / ${r.p50_ms_sb} | ${r.verdict} |`);
  }
  console.log(JSON.stringify(res, null, 1));
}

const fn = { sample, run, truth, summary, sweep, sweepsum }[cmd];
if (!fn) { console.error('usage: search-parity.mjs sample|run|truth|summary|sweep|sweepsum'); process.exit(2); }
await fn();
