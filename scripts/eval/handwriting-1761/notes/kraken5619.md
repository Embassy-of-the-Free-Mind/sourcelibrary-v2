# kraken5619 (2026-10-06-greek-manuscripts-full-kraken-fit-5619, #5619)
Returns [] (0 rows) against stated n_pages 2,600 (5 codices).
Files read: scripts/eval/results/greek-ms-align-5619/{full-fit-summaries.json,fit-summaries.json,kraken-scores.json,census-*.json}; the record; scripts/eval/greek-ms-fit-5619.mjs header context.
Why: the tracked directory holds only per-book aggregates (full-fit-summaries.json: 20 runs = 5 books x {Kraken,Flash} x {edition, wrong edition}, with counts like located 340/348). The record says the per-page Kraken reads and per-page fits are on hetzner:/mnt/HC_Volume_105839809/greek-ms-align-5619/{kraken-full,fit-*.json}, which are not in git. No page identity or per-page 'located' value is tracked.
kraken-scores.json has 10 pages (tags caag 103,198,259,311,335 and schneider 13,52,66,105,140) but only book tags, no book_id, and it belongs to the pilot #5635, not this run; I did not return them.
Headline checkable only at book level (not from rows): Grec 1841 Kraken 340/348 = 97.7% located (matches full-fit-summaries.json).
Pages from this run that do appear with identities: the 64 pages in #6731's greek-pages.json (drawn from #5619 fits) - covered by greek6731.
Follow-up if wanted: fetch the fit-*.json from the Hetzner volume (per-page located flag), then add a metric 'located'.
