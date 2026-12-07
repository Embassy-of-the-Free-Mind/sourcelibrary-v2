# Database audit, pass 1: the baseline before the switch (2026-11-21)

Issue: v3#704. Measured 2026-11-21 by job `db-audit-704`, three days before MongoDB moves from Atlas to our own
set (#346, Tuesday 2026-11-24). Every number here was read; nothing was built, dropped, written or reconfigured.
Re-run with the scripts in `scripts/audit/db/` (one per section; each writes JSON plus a table).

**Where the numbers come from.** Heavy reads ran on our own set's hidden member `sl-db-1` (serves no reader) and
on the Postgres rehearsal copy (restored 2026-11-20 from the 2026-11-18 dump). Atlas and Supabase were asked only
for metadata: `$collStats` sizes, `$currentOp` of our own user, `pg_stat_*`, `cron.*`.

**What could not be measured, and why.**
- **Atlas index usage counters and Atlas's slow-query history.** The one Atlas credential on the boxes is the app
  user (`readWriteAnyDatabase`): `$indexStats`, `$queryStats`, the profiler and `serverStatus` all answer
  `Unauthorized`. To keep that history before Tuesday, Derek opens, in the Atlas UI for the cluster:
  *Performance Advisor* (export the index suggestions and the slow-query shapes), *Query Insights → Query
  Profiler* (last 7 days, export), and *Data Explorer → each of `pages`, `books`, `entities`, `page_revisions` →
  Indexes tab* (the "Usage" column). No new key is needed; it is a screen read. Instead of the profiler, section
  3 uses a 75-minute `$currentOp` sample of Atlas, which sees long operations only.
- **"Fields nobody reads."** `field-sprawl.mjs` measures which fields are *present*, not which are *read*. Reads
  per field need `$queryStats` on real traffic: that is pass 2 (`8-pass2-querystats.mjs`).
- **The vector service on l7a.** Not measured in this pass.
- **Personal-data tables in Postgres** were left out of the rehearsal copy; they are sized from Supabase's
  catalogue only (no rows read).

## 1. What is in there, and what it weighs

**MongoDB `bookstore`** (sl-db-1, zstd): 217 collections, 111.5 M documents, **209 GB of data, 45 GB on disk
plus 10.7 GB of indexes**. The same data takes 77.8 GB + 12.0 GB on Atlas (snappy). Script:
`1-contents-mongo.mjs`.

| collection | docs | data GB | on disk GB | index GB | new in 30 d | expiry |
|---|---|---|---|---|---|---|
| pages | 36.2 M | 107.9 | 24.5 | 3.6 | 7.0 M | — |
| page_revisions | 9.4 M | 26.0 | 6.5 | 0.96 | 6.3 M | — |
| page_annotations | 4.0 M | 13.5 | 3.5 | 0.54 | 4.0 M (all) | — |
| chapter_texts | 82 K | 6.5 | 2.0 | 0 | 0 | — |
| books | 599 K | 4.8 | 1.2 | 0.67 | 444 K | — |
| analytics_events | 11.0 M | 2.9 | 0.54 | 0.89 | 2.3 M | none |
| api_usage | 9.1 M | 3.8 | 0.33 | 0.84 | 2.0 M | none |
| import_candidates | 3.8 M | 4.9 | 0.51 | 0.44 | 289 K | — |
| sweep_log | 5.8 M | 2.3 | 0.19 | 0.15 | 4.5 M | none |
| audit_log | 3.5 M | 1.2 | 0.28 | 0.16 | 608 K | none |
| analytics_pageviews | 3.1 M | 1.1 | 0.19 | 0.30 | 1.0 M | none |

Four collections hold 87 % of the bytes: `pages`, `page_revisions`, `page_annotations`, `chapter_texts`.

**Logs with no expiry** (9 TTL indexes exist, none on these): `sweep_log` (220 K rows a day), `analytics_events`,
`api_usage`, `application_errors` (32 K a day), `audit_log`, `analytics_pageviews`, `bot_reads`, `search_queries`,
`mcp_clients`, `mcp_tool_calls`. Together about 5 GB on disk today, growing ~70 MB a day.

**Page text stored more than once** (raw bytes, exact scans on sl-db-1):

| copy | GB | who reads it |
|---|---|---|
| `pages.ocr.data` | 27.9 | the reader, search, every lane — source of truth |
| `pages.translation.data` | 19.7 | the reader, search — source of truth |
| `pages.translation.text` | 9.7 | the reader (notes-stripped layer, #5942/#7965) — rebuildable from `translation.data` |
| `page_revisions` text | ~19 | revert, provenance — history |
| Postgres `page_translations` (TOAST) | 44.0 | semantic search (embeddings beside it) |
| Postgres `pages` (TOAST) | 27.3 | the Postgres side of #632; not on the reader path today |
| mongot `pages_search` (Lucene) | 65.9 per member, ×3 | keyword search |
| `chapter_texts` | 6.5 | chapter view / exports |

**Field sprawl** (`1b-field-sprawl.mjs`, sample 3,000): `books` has 379 top-level fields, 23 on ≥ 99 % of rows,
122 on under 1 %. `pages` has 104 fields, 7 core, 45 under 1 %.

**Postgres (Supabase): 228 GB** (rehearsal copy 151 GB, which omits the two HNSW indexes and has no bloat).
`page_translations` 107 GB (heap 8, TOAST 44, indexes 55: HNSW 39.6 + 13.9 GB), `ngram_series` 50 GB, `pages`
43.7 GB, `clip_embeddings` 5.7, `ustc_editions` 2.5, `gallery_text_embeddings` 2.2, `books_catalog` 1.9. Dead
tuples 11 % on `page_translations`, 15–16 % on `ustc_editions` and `pages_images`. Script: `1-6-postgres.mjs`.

## 2. Indexes

- MongoDB: **568 indexes, 10.7 GB**, against a WiredTiger cache of 12.9 GB on a 32 GB box (83 % of cache; 10.3 GB
  of data was in cache at the read). The indexes readers need fit; there is little room for a large new one.
- **Prefix-redundant**: 8 indexes, 0.12 GB (largest `books.edition_key_1`, 78 MB, a prefix of a compound).
- Manifest (`ensure-indexes.mjs`): 229 declared, **7 declared but missing on the live set**, 23 live but undeclared.
- Usage counters: not readable on Atlas (see above). On our own set they restart at the switch and count real
  traffic from Tuesday: read them in pass 2 with `2-indexes-mongo.mjs`.
- Postgres: **123 indexes never scanned** (not unique/primary), 0.29 GB (largest `idx_pages_script_type_ocr`
  162 MB). Statistics have never been reset, so "never" means since the database was created. Two duplicate GIN
  pairs on `books_catalog` (`idx_bc_categories` = `idx_books_catalog_categories_gin`; `idx_bc_collections` =
  `idx_books_catalog_collections_gin`). Index cache hit 73 % (heap 98.9 %); `shared_buffers` 2 GB.
- The 12 scheduled jobs inside Postgres (`pg_cron`, last 7 days, no failures):

| job | schedule | avg s | max s |
|---|---|---|---|
| sl-refresh-dashboard-usage | hourly :17 | 2.7 | 24.5 |
| sl-refresh-pipeline-velocity | every 5 min | 1.0 | 14.5 |
| sl-cleanup-pageviews / -events / -loading | daily 03:00 | ≤ 0.8 | 1.7 |
| sl-refresh-explore-stats | daily 04:00 | 3.7 | 6.4 |
| sl-refresh-entity-type-dist | daily 04:00 | 3.1 | 5.8 |
| sl-refresh-entity-heatmap | daily 04:05 | **46.0** | 76.1 |
| sl-refresh-top-entities | daily 04:10 | 22.1 | 39 |
| coverage_stats_mv_refresh | hourly :23 | 7.6 | 41.6 |
| refresh-sl-progress | hourly :13 | 3.7 | 34.5 |
| gemini_usage_archive_move | monthly, 1st 03:30 | — | — |

## 3. Queries

**MongoDB (Atlas, `$currentOp` sample every few seconds, 75 min, 17:46–19:01 UTC, 3 members, ops ≥ 50 ms):**
4,025 long operations, 11,660 s, 209 shapes. Script: `3-queries-atlas-sample.mjs`. Scripts and the pipeline own
most of the time (a single `pages` scan with `$group` ran 1,974 s; `books` by created_at/provider 29 ops,
2,000 s; archiver campaign queries 1,144 s). The reader-path shapes:

| shape | ops | total s | max s | call site | time limit |
|---|---|---|---|---|---|
| books by `author` case-insensitive anchored regex, sort published | 178 | 768 | 25.4 | `src/app/artwork/artist/[slug]/page.tsx` via `src/lib/artist-match.ts` | none |
| entities by `name` case-insensitive regex, sort book_count | 23 | 221 | 29.4 | `src/app/encyclopedia/[name]/layout.tsx`, `src/app/api/entities/[id]/route.ts` | none |
| books aggregate language `$in` + live filter, `$unwind`/`$group` | 127 | 589 | 8 | not pinned (`src/lib/localized.ts` builds the `$in`) | — |
| gallery_images sorted by gallery_quality, skip/offset | 1,145 | 1,002 | — | `src/app/gallery/page.tsx`, `src/lib/home-data.ts` | — |

The `env` field on the sampled ops says `vercel` for everything, including scripts (they load the production env
file): attribute by shape and call site, not by that field.

**Round trips per page** (v2#8384, measured from sl-web-1): reader page 11 (max 14) Mongo round trips; book landing
22 (max 27); `/read` 17; `/overview` 4. One serial trip costs ~23 ms from Helsinki and ~4.4 ms from Germany; Vercel
runs in fra1. Merging trips saves ~4–5 ms each from Vercel; the book landing's p50 of 921 ms is not round-trip-bound.

**Web caller** (`src/lib/mongodb.ts`): pool 3 (Lambda 1), server selection 30 s, socket 30 s, no client-wide time
limit; reads go to secondaries (`getReadDb`). 503 call sites in `src/` set `maxTimeMS`; the three above do not.

**Postgres** (`pg_stat_statements` diff over 1.21 h, 17:47–18:59 UTC): **7,268 DB-seconds per hour, about two
cores busy all the time.** One shape is **64 %** of it: the `books_catalog` list through anonymous PostgREST
(`src/lib/books-catalog.ts`, `src/lib/catalog/query.ts`), `WHERE visible AND pages_count > 0 AND language = …`
`ORDER BY human_read_count DESC NULLS LAST, read_count DESC NULLS LAST, title, id` with an offset and an exact
count, 2,000–3,000 calls an hour per variant, 354–558 ms mean. EXPLAIN on the rehearsal copy (Latin, offset 96):
the planner walks `idx_bc_human_read_count`, which is `DESC` = `NULLS FIRST` and cannot serve `NULLS LAST`,
filters 57,885 rows and sorts: 3,635 ms cold. One partial index in the query's own order would serve it directly.
Since 2026-04-20 the same shape is 54 % of all DB time. A bulk `UPDATE … unnest` on `page_translations` is
another 733 DB-s/h (a maintenance job, 98 s per call).

## 4. Writes

From the follower's journal on sl-db-1 (every Atlas write event, 71 hours, 2026-11-18 → 11-21; `4-writes.mjs`):
**mean 119 K write events an hour, peak 225 K.**

| collection | events/h | distinct docs/h | note |
|---|---|---|---|
| analytics_agent_requests | 27,914 | 18 | counters: 1,500 updates per document per hour |
| pages | 26,464 | 24,962 | OCR/translation writes |
| entities | 18,958 | 5,038 | index rebuilds, 3.8 updates per doc |
| bot_reads | 10,044 | 1,475 | counters |
| analytics_events | 5,113 | 5,113 | inserts |
| api_usage | 4,935 | 4,935 | inserts |
| sweep_log | 3,039 | 3,039 | inserts |
| page_revisions | 2,928 | 2,928 | inserts |
| analytics_traffic_class | 2,561 | 3 | counters |

Counters on a handful of hot documents (`analytics_agent_requests`, `analytics_traffic_class`, `bot_reads`,
`api_keys`) are 35 % of all write events.

**Whole-document rewrites.** Only `ops_reports` is written by replace (88 an hour). But our oplog looks inflated
today because the follower applies every Atlas change to our set as a whole-document replace: `entities` alone is
24 GB of the 28.6 GB written a day (243,800 updates, ~99 KB each). Oplog window 38.7–39.9 h on a 43 GB cap
(alarm under 24 h). After the switch the real writers send `$set`, and the window should grow: re-measure in pass 2.

## 5. Reliability

**Backups (MongoDB).** PBM daily 01:00 UTC (34.6 GB, 63 min; PBM cannot restore onto 9.0, so the backup of record
is the fallback) and `mongodump` daily 22:30 UTC (40.2 GB, 56 min), to an object-storage bucket in Amsterdam.
**Restore test runs Wed and Sun 03:30**; last pass 2026-11-18, 2 h 13 min, 216 collections equal; next Sunday
2026-11-22. Point-in-time drill 2026-11-17, 2 h 43 min. The test alarms when it fails (`restore-test-failed`).
**Postgres:** proven only as a 2.4 GB subset plus the full rehearsal restore of 2026-11-20 (#632).

**Disks** (`5-6-reliability-search.mjs`):

| box | disk | used | growth | days to 80 % |
|---|---|---|---|---|
| sl-db-1/2/3 | 322 GB each | 43–46 % (mongod ~67 GB + mongot ~69 GB) | ~0.4 GB/day each | 275–298 |
| **sl-web-1** | 322 GB | **81 % now** (rehearsal Postgres 168 GB + pgBackRest 74 GB) | — | already past |
| sl-pg-1 | 362 GB | Postgres 115 GB, loading | full copy ~205 GB = 57 % before WAL and backups | — |

Top growers on the db members: `page_revisions` 56 MB/day, `page_annotations` 38, `analytics_events` 19,
`api_usage` 15, `entities` 15, `sweep_log` 13, `analytics_pageviews` 10.

**Single points of failure.**
- **Backups run only on sl-db-1.** If it is down, nothing is backed up; `backup-old` pages after 26 h.
- The listener in front of the set; Postgres as one box (sl-pg-1) after #632; Supabase until then.
- sl-web-1 carries a database copy and its backups on a box that serves the web (#8384).

**Failover.** Drill 2026-11-17: `stepDown` in 8 ms, no client errors; an unplanned election takes ~10–12 s, inside
the web caller's 30 s server-selection window. Under real traffic: pass 2.

**Alarms** (to ntfy, `infrastructure/mongo-selfhost/alarms/`): mongod down, member down, member behind > 5 min,
follower errors, disk > 75 %, oplog window < 24 h, backup older than 26 h, restore test failed, mongot down, search
index not ready. **No alarm for:** slow queries or query time, connections near the limit, cache pressure, disk on
the web boxes (sl-web-1 is at 81 % with nothing watching it), anything about Postgres on our boxes (#632), and
listener certificate expiry (not checked in this pass).

**Access.** On Atlas every caller shares one app user with `readWriteAnyDatabase`. On our set each caller has its
own user (web, pipeline, Lambda, CI, laptop, probe, monitor). The web user has `readWrite` on all of `bookstore`;
it writes only a few dozen collections (analytics, presence, feedback, accounts, corrections) and does not need to
write `pages` or `books`.

## 6. Search

- **mongot** on each of the three members: `pages_search` (fields translation, ocr, book_id, id, page_number)
  **65.9 GB per member, ~198 GB across three**; `books_search` 3.3 GB; `entities_search` 0.6; `gallery_search`
  0.45. All READY. mongot uses 3.0–3.6 GB of RAM beside mongod's 11–12 GB on a 32 GB box, so the 66 GB Lucene index
  is served mostly from the ~14 GB of page cache left. A `pages_search` rebuild takes ~40 min per member. Callers:
  `src/lib/atlas-search.ts` (`/api/search`, `/api/search/unified`, in-book search, the Librarian).
- **Postgres vectors:** `page_translations` HNSW 39.6 GB + the untranslated HNSW 13.9 GB, `clip_embeddings`
  5.7 GB, `gallery_text_embeddings` 2.2, `book_embeddings` 0.74, `artwork_embeddings` 0.45. 66 GB of RAM on sl-pg-1
  holds the two large HNSW (53.5 GB) only just.
- l7a vector service: not measured.

## If we started from scratch

Derek's question (2026-11-21): how would we organise this, and was MongoDB the right choice, judged against the
purpose — a Wikipedia-like community, also for AI, with social features. Answered from the measurements above.
This is a shape, not a migration proposal; a change of engine is his decision and out of scope.

**The shape the data already has.** One source of truth, and everything else rebuildable from it:
- *Source of truth (small, precious):* books (599 K rows, 1.2 GB), pages' text (OCR 27.9 + translation 19.7 GB
  raw), the edit history of that text, and the people (accounts, their shelves and notes). About 75 GB raw, revision history included.
- *Projections (rebuildable, large):* the keyword index (66 GB ×3), vectors (60 GB+), `translation.text` (9.7 GB),
  the Postgres copies of page text (71 GB of TOAST), `ngram_series` (50 GB), the entities index (1.5 M rows,
  rebuilt by the pipeline at 19 K writes an hour), `books_catalog`, `chapter_texts`, the materialised views.
  More than 350 GB — about five times the source.
- *Logs and counters (append-only, should expire):* analytics, api_usage, sweep_log, audit_log, bot_reads,
  application_errors: over 33 M rows and, with the hot counters, about half of all write events (58 K of
  119 K an hour), with no expiry.

From scratch we would keep **two stores**: one database that holds the source of truth and the people, with
every text change going through one ledger; and a store for logs and counters that expires by itself. Search,
vectors, ngrams and the catalogue would be declared projections with a rebuild command and a "built from version
N" stamp. Today we have the stores (MongoDB, Postgres, mongot) but the line between truth and projection is not
written down, so the same text sits in five places and nothing says which wins.

**What MongoDB cost us.** Text compresses well (209 GB of data is 45 GB on disk), but a document store gave the
schema no shape: `books` has 379 fields, 122 of them on under 1 % of rows. Case-insensitive lookups have no index
(the 25–29 s operations above). Search is a second engine beside it, three copies of 66 GB. Postgres grew alongside
for search, analytics and the catalogue, so page text is copied across stores (71 GB) and kept in step by jobs.

**What it bought.** A page is one document with its OCR, translation and state, read in one trip; the pipeline
could add fields without migrations while the corpus went from nothing to 36 M pages; replication, failover and a
tested restore (2 h 13 min) work today on boxes we run. Measured, the cost is in sprawl and copies, not in the
engine's speed: the reader path is 11–22 trips of ~4 ms.

**Change ledgers** (`7-ledgers-people.mjs`; author / reason / prior state in a sample of 400 rows each).
25 collections act as change ledgers. Only a few carry all three:
`page_revisions` 79 / 96 / 100 %, `publication_events` 100 / 100 / 100, `work_id_merges` 72 / 100 / 100,
`system_config_revisions` author + prior, no reason. `book_revisions` keeps the prior state only, with no author
and no reason; `book_metadata_changelog` and `sweep_log` a reason only; `audit_log` and `book_events` ~2 % carry
an author. `page_annotations` is data, not a ledger.
**Text writes in the last 30 days:** 1,829,395 pages had OCR written; **63.8 % have a `page_revisions` row** (63.5 %
with author and reason). By source: `ai` 98 %, `lightonocr` 100 %, `paddle` 17 %, `batch_api` 5 %, `ia_djvu` 0 %.
655,182 pages had a translation written; **94.3 % have a revision** (87.4 % with author and reason). A first write
keeps no row, so nothing records who wrote the text a page has never changed from.

**Can a person or an agent be told from the pipeline, and credited?** Not reliably. Of 9.40 M revision rows, none
carries an account id or an address. In the last 30 days 2.27 M rows carry a `by`/`writer` label and 4.02 M carry
none. The labels are free text: "agy gemini-3.8-flash-low" 880 K, `scripts/batch/cli-translate.mjs` 608 K,
`longs-pass-5924` 485 K, "claude claude-opus-5-5" 28.6 K. The author key itself moved (`edited_by` on old rows,
`by` + `writer` on new). Edits by people: 41 revision rows ever, plus 270 `page_corrections` and 245
`correction_events`. An agent is told from a script only by naming convention; **a person cannot be credited by id.**

**One public dump, with stable ids, versions and provenance?** Ids: yes (`books.id`, page `id`; but 16,343 books
have a re-minted `_id`, so the dump must key on `id`). Versions: partly (36 % of recent OCR writes have no revision,
and no page carries a version number). Provenance: per page for the engine (`ocr.source`, `ocr.model`), not for
the person or run. Missing: a version counter per page, a revision row for every write (the first one included),
one author key with a kind (person / agent / pipeline), and a declared public field list for `books` (379 fields
today, some internal).

**People data** (collections and counts only; no rows read): `users` 8,573 · `accounts` 4,507 · `admin_users` 21 ·
`memberships` 17 · `verification_tokens` 3,506 · `auth_events` 10,685 · `api_keys` 190 · `presence` 81 (expires) ·
`reading_history` 25,322 · `user_lists` 148 / `user_list_items` 1,028 · `bookshelves` 1 · `highlights` 3 ·
`annotations` 1 · `likes` 4,293 · `discussions` 4 · `feedback` 755 · `reader_messages` 4 · `embassy_threads` 6,877 /
`embassy_messages` 23,045 (Librarian) · `research_notebooks` 1,604 · `shared_findings` 4 · `pledges` 0 ·
`volunteers` 2,693 · `signup_interest` 857 · `beta_subscribers` 20 · `reader_terms_acceptances` 1,234 ·
`partner_terms_acceptances` 903 · `curator_sessions` 93 · `search_queries` 438,744 · `download_events` 8,576 ·
`mcp_clients` 259,872 / `mcp_tool_calls` 176,020 · `dataset_access_log` 4,935 · `analytics_events` 11.0 M /
`analytics_pageviews` 3.1 M · `not_found_reports` 72,935 · `broken_image_reports` 498,578 · `views` 35,584.
Postgres: `analytics_events` 3.5 M, `analytics_pageviews` 1.9 M, `api_keys`; Supabase `auth` is essentially unused.
**Separable from the corpus?** Yes at the collection level: in a 2,000-row sample of `books`, `pages`,
`page_annotations`, `book_revisions` and `gallery_images` no person key appears, so a dump built from corpus
collections cannot contain people data. **Exportable or erasable per person?** Not in one step: the key differs by
collection (`userId`, `user_id`, `visitor_id`, an address, `ip_hash`), and there is no single person id to follow.

## Ranked changes

The ranked list (at most fifteen rows, with who decides and whether each moves toward the shape above) is the
comment on v3#704 posted with this report. Rows that delete nothing have their own PR or issue; rows that drop an
index, a collection, a table or a copy of text are decisions for Derek.

## Pass 2 (one week after 2026-11-24)

On our own set, after a week of real traffic:
`node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/8-pass2-querystats.mjs` (every query
shape's executions and time since the member started, with or without a time limit) and
`scripts/audit/db/2-indexes-mongo.mjs --members sl-db-2,sl-db-3` (index use on the two serving members), plus
`4-writes.mjs --oplog` for the real oplog window. The slow-query log is already on at its default: operations over
100 ms are written to each member's `mongod.log` at profiler level 0, at no extra cost. **Do not raise the
profiler to level 1**: it writes one `system.profile` document per slow operation into a capped collection on the
member that serves readers, an extra write on the hot path. The failover drill under traffic is a `stepDown` of
the primary at a quiet hour with the web's error rate watched for two minutes.
