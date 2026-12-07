---
stage: pipeline
measure: [accuracy, agreement]
languages: []
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "Our Postgres answers 12 of 14 search functions as well as Supabase or better; CLIP gallery search and the original-text page lane recall less on our rebuilt indexes at the current settings, and ivfflat.probes 4 and ef_search 1000 close both gaps."
status: undecided
decision: "Before the switch date: give match_clip_text ivfflat.probes 4 and match_semantic_untranslated ef_search 1000 in their bodies on both sides, then re-run those two functions (#1147)"
feeds: surface
supersedes: []
superseded_by: null
issue: [1147, 943]
---
PRIOR ART: `infrastructure/postgres-selfhost/bench/bench.mjs` measured latency and `bench/postgrest-parity.mjs` call shapes, with no exact ranking; `scripts/audit/scoped-page-recall.mjs` measures one side only. None compares the two sides' rankings against an exact ranking.

## 2026-11-26 · Does our Postgres (sl-pg-1) give the same search answers as Supabase?

**Design.** 480 calls drawn from 465 real searches in Mongo `search_queries` (last 14 days, sourcelibrary.org plus
the BPH host), spread over all 14 search functions the site calls, including the three BPH-scoped ones (2,358-book
shelf). Each call ran on Supabase and on sl-pg-1 with the same arguments, under the site's role and statement limit
(anon 3 s; the original-text lane under service_role, 4 s), one at a time, all in `BEGIN READ ONLY`. No paid embedding
call was made. Query vectors were not stored, so the vector functions used **stored row vectors as probes**, drawn
from our side: half were a row's own vector and half were `l2_normalize` of the mean of two rows from different books.
In-book probes came from a page of that book. The two keyword functions used the real query strings (no `es` searches
are logged, so `search_page_texts` ran English strings against `lang 'es'`). Truth = the same call on our side with
`enable_indexscan = off` (an exact scan). Copy lag was 5–27 s during the run, and every differing id was checked on both
sides for presence and embedding md5: none was lag. Pass lines were posted before the run (#1147).

**Result** (recall@10 is paired: only calls both sides answered; timeouts are counted separately).

| function | n (both answered) | identical top 10 | mean overlap | recall ours | recall Supabase | ours ≥3 worse | timeouts ours / Supabase | verdict |
|---|---|---|---|---|---|---|---|---|
| `match_site_pages_by_name` | 40 (40) | 100% | 1.000 | — | — | — | 0 / 0 | PASS |
| `search_page_texts` | 40 (40) | 97.5% | 0.995 | — | — | — | 0 / 0 | PASS (1 tie at the cut-off) |
| `match_artworks_semantic` | 20 (20) | 95.0% | 0.995 | 0.870 | 0.875 | 0 | 0 / 0 | PASS |
| `match_books_semantic` | 50 (50) | 78.0% | 0.920 | 0.878 | 0.848 | 1 | 0 / 0 | PASS |
| `match_books_semantic_in_books` | 30 (30) | 100% | 1.000 | 1.000 | 1.000 | 0 | 0 / 0 | PASS |
| `match_clip_text` | 20 (20) | 35.0% | 0.695 | **0.750** | 0.890 | **6** | 0 / 0 | **FAIL** |
| `match_gallery_text` | 30 (18) | 83.3% | 1.000 | 1.000 | 1.000 | 0 | 0 / 12 | PASS |
| `match_gallery_text_in_books` | 20 (19) | 100% | 1.000 | 1.000 | 1.000 | 0 | 0 / 1 | PASS |
| `match_page_texts` | 20 (20) | 70.0% | 0.880 | 0.760 | 0.780 | 1 | 0 / 0 | PASS |
| `match_pages_in_books` | 30 (30) | 96.7% | 1.000 | 1.000 | 1.000 | 0 | 0 / 0 | PASS |
| `match_pages_in_scope` | 40 (10) | 80.0% | 0.990 | 0.960 | 0.970 | 0 | 0 / 30 | PASS |
| `match_semantic` | 80 (64) | 62.5% | 0.834 | 0.781 | 0.764 | 3 | 12 / 16 | PASS |
| `match_semantic_untranslated` | 30 (26) | 73.1% | 0.865 | **0.854** | 0.935 | **3** | 0 / 4 | **FAIL** |
| `match_site_pages` | 30 (30) | 96.7% | 1.000 | 1.000 | 1.000 | 0 | 0 / 0 | PASS |

Where two top-10 lists held the same rows in a different order ("sort order", 5 calls), the scores for the same id
differed by at most 3e-7: float rounding of near-equal scores, not a ranking difference. The 12 `match_semantic`
timeouts on our side were language-filtered searches that Supabase also timed out on.

**Causes of the two failures** (diagnosed on our side with `SET LOCAL` in read-only transactions; nothing was changed):
- `match_clip_text`: `clip_embeddings` has an **IVFFlat** index (`lists = 32`), not HNSW, and runs at the default
  `ivfflat.probes = 1`. Our copy rebuilt the index, so its 32 centroids differ from Supabase's older ones, and with a
  single probe the answer depends on which list the query lands in. Our recall at probes 1/2/4/8 was
  0.750/0.885/0.990/1.000, with a p50 of 104/135/209/386 ms on our side (Supabase's p50 at probes 1 is 1,211 ms).
- `match_semantic_untranslated`: same index definition (HNSW, m 16, ef_construction 64), and the function sets
  `ef_search = 400` itself. Our parallel-built partial graph walks into the wrong cluster more often at 400. The function's
  inner query on our side reached a recall of 0.853 at `ef_search` 400 and 0.940 at 1000 (30 probes), with a p50 of
  10 ms and 23 ms. `iterative_scan` made no difference.
- `ef_search` 100 and 200 also raised recall on `match_books_semantic` (0.878 → 0.910 → 0.930), `match_page_texts`
  (0.760 → 0.845) and `match_artworks_semantic` (0.870 → 0.935). Neither of those is needed to pass.

**Replicated?** No. One run of a sample drawn once. The ef/probes sweep repeated the indexed call at its current
setting and got the same recall (0.750 and 0.853), so our side's answers are stable from one run to the next.

**Artifact.** `infrastructure/postgres-selfhost/bench/search-parity.mjs` (`sample | run | truth | summary | sweep | sweepsum`).
Outputs (ids, scores, error codes; no query text) are in the job scratch `pg-same-answers-1147/` (`calls.jsonl`,
`truth.jsonl`, `sweep.jsonl`).
