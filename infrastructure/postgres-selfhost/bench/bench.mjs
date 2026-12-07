#!/usr/bin/env node
/**
 * Server-side latency of the search functions and the catalogue queries, the same calls on two databases
 * (v3 #632, stage 0, question 3). Each call runs as EXPLAIN (ANALYZE, FORMAT JSON) and the database's own
 * "Execution Time" + "Planning Time" is recorded, so the network between this box and either database
 * does not enter the number.
 *
 * PRIOR ART: scripts/workers/vector-search/latency-eval.mjs and match-latency-probe.mjs time the l7a
 * service over HTTP (client side, one service); infrastructure/mongo-selfhost has no Postgres bench.
 * Connections go through scripts/lib/pg-client.mjs (#508/#510: TLS always on).
 *
 *   node --env-file=<env> bench.mjs sample --out=queries.json          # query vectors + ids, from Supabase
 *   node --env-file=<env> bench.mjs run --target=supabase --queries=queries.json --out=supabase.jsonl
 *   LOCAL_PG_URL=postgres://… node bench.mjs run --target=local --queries=queries.json --out=local.jsonl
 *   node bench.mjs summary supabase.jsonl local.jsonl
 *
 * Query vectors are existing rows' embeddings (book_embeddings for the 768-dim tables, artwork_embeddings
 * for the 3072-dim one), so nothing is paid for. Read-only on both sides: every statement is a SELECT,
 * inside a READ ONLY transaction that is rolled back.
 */
import fs from 'node:fs';
import { newPgClient } from '../../../scripts/lib/pg-client.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const arg = (k, d) => {
  const a = rest.find((x) => x.startsWith(`--${k}=`));
  return a ? a.slice(k.length + 3) : d;
};

function client(target) {
  if (target === 'local') {
    if (!process.env.LOCAL_PG_URL) throw new Error('LOCAL_PG_URL unset');
    return newPgClient({ connectionString: process.env.LOCAL_PG_URL });
  }
  return newPgClient({ direct: true });
}

async function sample() {
  const c = client('supabase');
  await c.connect();
  await c.query('begin read only');
  await c.query("set local statement_timeout = '60s'");
  const n = Number(arg('n', 24));
  // tablesample keeps this to a few pages read; the vectors are only used as query points
  const v768 = (await c.query(`select embedding::text as e from book_embeddings tablesample system (2) where embedding is not null limit $1`, [n])).rows.map((r) => r.e);
  const v3072 = (await c.query(`select embedding::text as e from artwork_embeddings tablesample system (5) where embedding is not null limit $1`, [n])).rows.map((r) => r.e);
  const bookSets = [];
  const books = (await c.query(`select distinct book_id from page_translations tablesample system (0.05) limit $1`, [n * 3])).rows.map((r) => r.book_id);
  for (let i = 0; i + 3 <= books.length && bookSets.length < n; i += 3) bookSets.push(books.slice(i, i + 3));
  const colls = (await c.query(`select x as slug, count(*) n from books_catalog, unnest(collections) x where visible and pages_count > 0 group by x order by n desc limit 8`)).rows.map((r) => r.slug);
  const langs = (await c.query(`select language, count(*) n from books_catalog where visible and pages_count > 0 and language is not null group by 1 order by 2 desc limit 6`)).rows.map((r) => r.language);
  await c.query('rollback');
  await c.end();
  fs.writeFileSync(arg('out', 'queries.json'), JSON.stringify({ sampled_at: new Date().toISOString(), v768, v3072, bookSets, colls, langs }));
  console.log(`sampled ${v768.length} 768-d, ${v3072.length} 3072-d vectors, ${bookSets.length} book sets, collections ${colls.length}, languages ${langs.join(', ')}`);
}

/** The calls, as the app makes them (src/lib/semantic-search.ts, tenant-search-scope.ts, books-catalog.ts). */
function calls(q) {
  const out = [];
  const CAT_COLS = 'id, title, display_title, author, year, language, pages_count, thumbnail, collections';
  q.v768.forEach((v, i) => {
    out.push({ name: 'match_semantic', sql: `select * from match_semantic(query_embedding => $1::vector, match_threshold => 0.3, match_count => 15, filter_tenant_id => null, filter_language => null, filter_year_min => null, filter_year_max => null, filter_languages => null, filter_exclude_languages => null)`, params: [v] });
    out.push({ name: 'match_semantic+lang', sql: `select * from match_semantic(query_embedding => $1::vector, match_threshold => 0.3, match_count => 15, filter_tenant_id => null, filter_language => null, filter_year_min => null, filter_year_max => null, filter_languages => $2::text[], filter_exclude_languages => null)`, params: [v, [q.langs[1 + (i % 3)]]] });
    out.push({ name: 'match_pages_in_books', sql: `select * from match_pages_in_books($1::vector, $2::text[], 0.3, 10)`, params: [v, q.bookSets[i % q.bookSets.length]] });
    out.push({ name: 'match_books_semantic', sql: `select * from match_books_semantic(query_embedding => $1::vector, match_threshold => 0.3, match_count => 20, filter_language => null, filter_year_min => null, filter_year_max => null)`, params: [v] });
    out.push({ name: 'match_gallery_text', sql: `select * from match_gallery_text(query_embedding => $1::vector, match_threshold => 0.3, match_count => 20)`, params: [v] });
  });
  q.v3072.forEach((v) => {
    out.push({ name: 'match_artworks_semantic', sql: `select * from match_artworks_semantic(query_embedding => $1::halfvec, match_threshold => 0.3, match_count => 20, filter_genre => null, filter_period => null, filter_culture => null, filter_collection => null)`, params: [v] });
  });
  // books_catalog, in the shapes PostgREST generates for browseBooks / countBooks / the language pages
  q.colls.forEach((slug, i) => {
    out.push({ name: 'catalog_collection_grid', sql: `select ${CAT_COLS} from books_catalog where visible = true and pages_count > 0 and collections @> array[$1]::text[] order by title limit 48 offset 0`, params: [slug] });
    out.push({ name: 'catalog_collection_count', sql: `select count(*) from books_catalog where visible = true and pages_count > 0 and collections @> array[$1]::text[]`, params: [slug] });
    out.push({ name: 'catalog_language_grid', sql: `select ${CAT_COLS} from books_catalog where visible = true and pages_count > 0 and language = $1 order by year nulls last limit 48 offset 48`, params: [q.langs[i % q.langs.length]] });
    out.push({ name: 'catalog_title_search', sql: `select ${CAT_COLS} from books_catalog where visible = true and pages_count > 0 and (title ilike $1 or display_title ilike $1 or author ilike $1) limit 48`, params: [['%hermes%', '%alchem%', '%paracels%', '%kabbal%', '%rosicruc%', '%astrolog%', '%boehme%', '%agrippa%'][i % 8]] });
  });
  return out;
}

async function run() {
  const target = arg('target');
  const q = JSON.parse(fs.readFileSync(arg('queries', 'queries.json'), 'utf8'));
  const rounds = Number(arg('rounds', 2));
  const only = arg('only');
  const out = fs.createWriteStream(arg('out', `${target}.jsonl`), { flags: 'a' });
  const c = client(target);
  await c.connect();
  const list = calls(q).filter((x) => !only || only.split(',').includes(x.name));
  for (let r = 0; r < rounds; r++) {
    for (const call of list) {
      const t0 = performance.now();
      let rec;
      try {
        await c.query('begin read only');
        await c.query("set local statement_timeout = '30s'");
        const res = await c.query(`explain (analyze, format json) ${call.sql}`, call.params);
        const plan = res.rows[0]['QUERY PLAN'][0];
        rec = { target, round: r, name: call.name, exec_ms: plan['Execution Time'], plan_ms: plan['Planning Time'], rows: plan.Plan['Actual Rows'], wall_ms: performance.now() - t0 };
      } catch (e) {
        rec = { target, round: r, name: call.name, error: String(e.message).slice(0, 200), wall_ms: performance.now() - t0 };
      } finally {
        await c.query('rollback').catch(() => {});
      }
      out.write(JSON.stringify(rec) + '\n');
    }
    console.error(`${target}: round ${r + 1}/${rounds} done (${list.length} calls)`);
  }
  await c.end();
  out.end();
}

function pct(a, p) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
}

function summary() {
  const files = rest.filter((x) => !x.startsWith('--'));
  const by = {};
  for (const f of files) for (const line of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line);
    const k = `${r.name}\t${r.target}`;
    (by[k] ||= { ok: [], err: 0, empty: 0 });
    // a call that answers no rows is not a fast call: row-level security hides every row from a role with no
    // policy (the bench role on book_embeddings / artwork_embeddings, 2026-11-21), and 0.1 ms looks like a win
    if (r.error) by[k].err++; else if (r.rows === 0) by[k].empty++; else by[k].ok.push(r.exec_ms + (r.plan_ms || 0));
  }
  const names = [...new Set(Object.keys(by).map((k) => k.split('\t')[0]))];
  const targets = [...new Set(Object.keys(by).map((k) => k.split('\t')[1]))];
  const f = (x) => (x == null ? '—' : x < 10 ? x.toFixed(1) : Math.round(x));
  console.log(`| call | ${targets.map((t) => `${t} n · p50 · p90 · p95 (ms)`).join(' | ')} |`);
  console.log(`|---|${targets.map(() => '---').join('|')}|`);
  for (const n of names) {
    console.log(`| ${n} | ${targets.map((t) => { const b = by[`${n}\t${t}`]; return b ? `${b.ok.length}${b.err ? ` (+${b.err} err)` : ''}${b.empty ? ` (+${b.empty} EMPTY)` : ''} · ${f(pct(b.ok, 50))} · ${f(pct(b.ok, 90))} · ${f(pct(b.ok, 95))}` : '—'; }).join(' | ')} |`);
  }
}

const fn = { sample, run, summary }[cmd];
if (!fn) { console.error('usage: bench.mjs sample|run|summary'); process.exit(2); }
await fn();
