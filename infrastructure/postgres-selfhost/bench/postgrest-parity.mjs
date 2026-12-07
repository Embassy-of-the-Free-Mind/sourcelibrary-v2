#!/usr/bin/env node
/**
 * Does the app's supabase-js code work unchanged against PostgREST on our own box? (v3 #632, question 4)
 * Runs the call shapes the app makes (src/lib/books-catalog.ts, semantic-search.ts, tenant-search-scope.ts,
 * api/ngrams, api/catalogs/works) through @supabase/supabase-js twice: against hosted Supabase with the
 * app's anon key, and against the box's PostgREST with a JWT for the same role. It compares the outcome
 * (error or not, row count, columns, and overlap of row ids; the copy is a backup some days old, so a few
 * rows may differ). One write through the service role, on the box only: insert and delete a row in
 * cron_runs. Nothing is written to Supabase.
 *
 * PRIOR ART: src/lib/supabase-health.ts probes Supabase only; none compares two PostgREST endpoints.
 *
 *   LOCAL_PGRST_URL=http://127.0.0.1:13010 LOCAL_JWT_SECRET=… \
 *     node --env-file=<env> postgrest-parity.mjs --queries=queries.json > parity.json
 * supabase-js calls <url>/rest/v1/…; PostgREST serves at /, so a small proxy here strips the prefix
 * (in production that is one line of the reverse proxy).
 *
 * Through the front (v3 #967, front/test/run.sh): with PARITY_FRONT_URL set, the reference is PostgREST behind
 * this strip-only proxy and the candidate is the front (front/Caddyfile), both with the same caller keys
 * (PARITY_ANON_KEY / PARITY_SERVICE_KEY, minted by front/keys.py: the front's PostgREST refuses a key without
 * a caller). Nothing is sent to Supabase in that mode; the shapes are the same, against front/test/fixture.sql.
 *   PARITY_FRONT_URL=http://127.0.0.1:<front> LOCAL_PGRST_URL=http://127.0.0.1:<pgrst> \
 *     PARITY_ANON_KEY=… PARITY_SERVICE_KEY=… node postgrest-parity.mjs --queries=queries.json
 */
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const arg = (k, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : d;
};
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function jwt(role, secret) {
  const h = b64({ alg: 'HS256', typ: 'JWT' });
  const p = b64({ role, iss: 'sl-rehearsal', iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
  const s = crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

function startProxy(target) {
  const t = new URL(target);
  const srv = http.createServer((req, res) => {
    const path = req.url.replace(/^\/rest\/v1/, '') || '/';
    const up = http.request({ host: t.hostname, port: t.port, path, method: req.method, headers: { ...req.headers, host: t.host } }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    up.on('error', (e) => { res.writeHead(502); res.end(String(e)); });
    req.pipe(up);
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}

const READABLE = 'translation_rung.in.(readable,complete),and(english_original.is.true,translation_rung.in.(transcribed,translating))';
const COLS = 'id, slug, title, display_title, author, year, language, pages_count, thumbnail, collections, translation_rung';

function shapes(q) {
  const v = q.v768[0];
  const big = q.v3072[0];
  const slug = q.colls[0];
  return [
    ['browse: collection grid, count estimated', (s) => s.from('books_catalog').select(COLS, { count: 'estimated' }).eq('visible', true).gt('pages_count', 0).contains('collections', [slug]).order('title').range(0, 47)],
    ['browse: readable-in-English grid, count planned', (s) => s.from('books_catalog').select(COLS, { count: 'planned' }).eq('visible', true).gt('pages_count', 0).or(READABLE).eq('language', 'Latin').order('year', { ascending: true, nullsFirst: false }).range(48, 95)],
    ['count: exact, head', (s) => s.from('books_catalog').select('id', { count: 'exact', head: true }).eq('visible', true).gt('pages_count', 0).contains('collections', [slug])],
    ['search: ilike or', (s) => s.from('books_catalog').select(COLS).eq('visible', true).or('title.ilike.%alchem%,display_title.ilike.%alchem%,author.ilike.%alchem%').order('id').limit(48)],
    ['filter: in() providers', (s) => s.from('books_catalog').select('id, image_source_provider').in('image_source_provider', ['internet_archive', 'bsb', 'gallica']).eq('visible', true).order('id').limit(100)],
    ['ngram_series: eq + in (anon policy)', (s) => s.from('ngram_series').select('corpus, ngram, counts, total_count, book_count, books_by_year').eq('corpus', 'all').in('ngram', ['lapis', 'mercurius', 'sulphur'])],
    ['index_catalogs (anon policy)', (s) => s.from('index_catalogs').select('id, collection_slug').order('id').limit(50)],
    ['page_concepts (anon policy), single', (s) => s.from('page_concepts').select('page_id, book_id').order('page_id').limit(5)],
    ['rpc match_books_semantic', (s) => s.rpc('match_books_semantic', { query_embedding: v, match_threshold: 0.3, match_count: 20, filter_language: null, filter_year_min: null, filter_year_max: null })],
    ['rpc match_pages_in_books', (s) => s.rpc('match_pages_in_books', { query_embedding: v, book_ids: q.bookSets[0], match_threshold: 0.3, match_count: 10 })],
    ['rpc match_semantic (array filters)', (s) => s.rpc('match_semantic', { query_embedding: v, match_threshold: 0.3, match_count: 15, filter_tenant_id: null, filter_language: null, filter_year_min: null, filter_year_max: null, filter_languages: ['German'], filter_exclude_languages: null })],
    ['rpc match_gallery_text (omitted arg)', (s) => s.rpc('match_gallery_text', { query_embedding: v, match_threshold: 0.3, match_count: 20 })],
    ['rpc match_artworks_semantic (halfvec)', (s) => s.rpc('match_artworks_semantic', { query_embedding: big, match_threshold: 0.3, match_count: 20, filter_genre: null, filter_period: null, filter_culture: null, filter_collection: null })],
    ['rpc with abortSignal', (s) => s.rpc('match_books_semantic', { query_embedding: v, match_threshold: 0.3, match_count: 5 }).abortSignal(AbortSignal.timeout(20000))],
  ];
}

const idOf = (r) => r.id ?? r.page_id ?? r.book_id ?? r.ngram ?? JSON.stringify(r).slice(0, 60);

async function main() {
  const q = JSON.parse(fs.readFileSync(arg('queries', 'queries.json'), 'utf8'));
  const front = process.env.PARITY_FRONT_URL;
  const secret = process.env.LOCAL_JWT_SECRET;
  // PARITY_REFERENCE=supabase with PARITY_FRONT_URL: the reference is hosted Supabase (SUPABASE_URL/SUPABASE_ANON_KEY),
  // the candidate the front of the real box (v3 #976); no strip proxy, LOCAL_PGRST_URL not needed.
  const vsSupabase = Boolean(front) && process.env.PARITY_REFERENCE === 'supabase';
  // PARITY_WRITE_TABLE: where the two write checks go (default cron_runs). On a box that is a subscriber, point it at
  // a scratch table with columns (id, cron, timestamp, status): a row written into a replicated table there can
  // collide with the publisher's next insert.
  const writeTable = process.env.PARITY_WRITE_TABLE || 'cron_runs';
  if ((!process.env.LOCAL_PGRST_URL && !vsSupabase) || (!secret && !front)) throw new Error('LOCAL_PGRST_URL and LOCAL_JWT_SECRET (or PARITY_FRONT_URL and keys) are required');
  const anonKey = process.env.PARITY_ANON_KEY || jwt('anon', secret);
  const serviceKey = process.env.PARITY_SERVICE_KEY || jwt('service_role', secret);
  const proxy = vsSupabase ? null : await startProxy(process.env.LOCAL_PGRST_URL);
  const proxyUrl = proxy ? `http://127.0.0.1:${proxy.address().port}` : null;
  const localUrl = front || proxyUrl;
  const remote = front && !vsSupabase ? createClient(proxyUrl, anonKey, { auth: { persistSession: false } })
    : createClient(process.env.SUPABASE_URL, process.env.SUPABASE_ANON_KEY, { auth: { persistSession: false } });
  const local = createClient(localUrl, anonKey, { auth: { persistSession: false } });
  const localAdmin = createClient(localUrl, serviceKey, { auth: { persistSession: false } });
  const results = [];
  for (const [name, f] of shapes(q)) {
    const one = async (cl) => {
      const t0 = performance.now();
      const { data, error, count, status } = await f(cl);
      return { status, error: error ? `${error.code ?? ''} ${error.message}`.slice(0, 160) : null, n: Array.isArray(data) ? data.length : data ? 1 : 0, count: count ?? null,
        cols: Array.isArray(data) && data[0] ? Object.keys(data[0]).sort().join(',') : null, ids: Array.isArray(data) ? data.map(idOf) : [], ms: Math.round(performance.now() - t0) };
    };
    const [r, l] = [await one(remote), await one(local)];
    const overlap = r.ids.length ? l.ids.filter((x) => r.ids.includes(x)).length / Math.max(r.ids.length, l.ids.length) : null;
    const same = !r.error === !l.error && r.cols === l.cols;
    results.push({ name, same_shape: same, id_overlap: overlap == null ? null : Math.round(overlap * 100) / 100,
      supabase: { ...r, ids: undefined }, local: { ...l, ids: undefined } });
  }
  // the one write: service role on the box only
  const marker = `parity-${Date.now()}`;
  const ins = await localAdmin.from(writeTable).insert({ cron: marker, timestamp: new Date().toISOString(), status: 'parity-test' }).select('id');
  const del = ins.data?.[0] ? await localAdmin.from(writeTable).delete().eq('id', ins.data[0].id) : null;
  const anonIns = await local.from(writeTable).insert({ cron: marker, timestamp: new Date().toISOString(), status: 'parity-test' });
  results.push({ name: 'write: service_role insert + delete (box only)', same_shape: !ins.error && !del?.error, local: { insert: ins.error?.message ?? 'ok', delete: del?.error?.message ?? (del ? 'ok' : 'skipped') } });
  results.push({ name: 'write: anon insert refused (box only)', same_shape: Boolean(anonIns.error), local: { insert: anonIns.error ? `refused: ${anonIns.error.code}` : 'ACCEPTED' } });
  proxy?.close();
  console.log(JSON.stringify(results, null, 1));
}

await main();
