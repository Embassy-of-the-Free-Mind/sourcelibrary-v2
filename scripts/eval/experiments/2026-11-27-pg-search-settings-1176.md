---
stage: pipeline
measure: [accuracy, agreement]
languages: []
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "With ivfflat.probes 4 in match_clip_text and hnsw.ef_search 1000 in match_semantic_untranslated, on our Postgres only, both functions now pass #1147's lines: recall@10 0.990 vs Supabase's 0.890 for CLIP gallery search, 0.948 vs 0.909 for the original-text lane, and no timeouts on our side."
status: adopted
decision: "Keep the two bodies on our Postgres; leave Supabase's as they are until the switch (#1176)"
feeds: surface
landed: [scripts/migration/pg-search-settings-1176.sql]
supersedes: []
superseded_by: null
issue: [1176, 1147, 943]
---
PRIOR ART: `2026-11-26-pg-search-parity-1147.md` (the first run: 12 of 14 functions passed, and it measured these two
settings by `SET LOCAL` sweep). This file is the re-run of those two functions after the settings went into the bodies.

## 2026-11-27 · Do the two failing search functions pass once the setting is in their body?

**Change.** `scripts/migration/pg-search-settings-1176.sql`, applied on `sl-pg-1` at 08:05:31Z as the owner of
`public` (`front/owner-psql.sh`, login `sl_pipeline` acting as `sl_owner`, not the superuser). Each body is the
`pg_get_functiondef` of that morning with one line changed: `match_clip_text` sets `ivfflat.probes` 4 before its
query, and `match_semantic_untranslated` sets `hnsw.ef_search` 1000 instead of 400. Read back from `pg_proc` on
`sl-pg-1` and on the replica `sl-pg-2`: same md5 on both, owner `sl_owner`, grants unchanged. Supabase was not
changed (decision on #1176), so its numbers below are at probes 1 and ef_search 400.

**Design.** The same plan as #1147: the 20 `match_clip_text` and 30 `match_semantic_untranslated` calls, half row
probes and half two-row blends, under the site's role and limit (anon 3 s; service_role 4 s), `BEGIN READ ONLY`, one at
a time against Supabase. Truth was re-run on our side with `enable_indexscan = off`, because a day of new rows had
arrived. Copy lag was under 1 s at the start and at the end of the run (08:08–08:10Z), and no differing id was lag.
Pass lines: the ones posted on #1147 before the first run.

**Result.**

| function | n (both answered) | identical top 10 | mean overlap | recall ours | recall Supabase | ours ≥3 of 10 worse | timeouts ours / Supabase | p50 ms ours / Supabase (wall, from main) | verdict |
|---|---|---|---|---|---|---|---|---|---|
| `match_clip_text` | 20 (20) | 60.0% | 0.885 | **0.990** | 0.890 | 0 | 0 / 0 | 297 / 1,126 | **PASS** |
| `match_semantic_untranslated` | 30 (23) | 56.5% | 0.891 | **0.948** | 0.909 | 1 (4.3%) | 0 / 7 | 200 / 2,319 | **PASS** |

On 26 November the same two rows read 0.750 / 0.890 (6 calls ≥3 worse) and 0.854 / 0.935 (3 calls ≥3 worse). The
CLIP figure equals the probes-4 point of #1147's sweep (0.990). The original-text lane's figure (0.948) is a little
above the sweep's 0.940 at 1000. Supabase's recall on that lane is lower than yesterday (0.909 vs 0.935) over a
different paired set, because it timed out on 7 calls instead of 4 and those calls drop out of the pairing. The one
call where ours recalls 3 or more of the true 10 fewer than Supabase (`match_semantic_untranslated#22`, row probe:
0.2 vs 0.6) keeps that lane under the 5% line, but only just: 1 of 23 calls.

**A harness fault found on the way.** The first re-run returned SQLSTATE 42704 for every call on our side, and
`summary` printed PASS for both functions. Since #1166 (26 Nov, 16:10Z) the superuser's `search_path` is
`pg_catalog`, so the harness's `'[…]'::vector` probe literal no longer resolved. With no answered call there was no
recall gap, so the verdict code passed the function. `search-parity.mjs` now sets `search_path = public` in each call
(what PostgREST gives the site), names the `ERROR:` line, and fails a function that has errors on our side or in the
truth pass, or that has no answered calls.

**Not measured.** Latency under concurrent load (the p50s are single calls from main over ssh). Raising `ef_search` on
the three functions that already pass (separate choice, #1147). Anything on Supabase.
