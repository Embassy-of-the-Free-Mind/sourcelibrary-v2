---
stage: metadata
measure: judged
languages: [la]
scripts: [Latn]
canons: []
n_books: 1200
n_pages: 240
verdict: "Of 1,200 Latin works we do not hold (seed 1779, by century of first printing; 1,398 USTC edition numbers, every one answered), 38.0% (95% CI 35.3–40.8%) have a scan link on their USTC record, 24.9% (22.6–27.4%) an open link that answers and is not a scan we already hold, and 4.7% (3.6–6.0%) a link our importers take today that is not held by any check. 55 hidden catalogue-only books were imported; 22 of 30 drawn title pages show the USTC record's year and place or printer (73%, CI 56–86%), none shows a different work, one is a different volume."
status: informational
decision: "Imported books carry their USTC number at ustc_scope 'unverified' (a title-page read is not the page-text imprint check #1807 asks for). The adapters that would add the most not-held Latin: HAB Wolfenbüttel, SLUB Dresden, ULB Halle, ThULB Jena. Asking USTC for a bulk export of its scan links is put to Derek on #1779."
feeds: [figure]
supersedes: []
superseded_by: null
issue: [1779, 1659, 1712]
---
<!-- PRIOR ART: scripts/catalog-coverage/harvest-ustc-holdings.mjs (v2#321: the harvester this pilot extended, PR #1786);
2026-12-03 USTC stored-id precision write-up (#1685: how often a stored ustc_id names our edition — a different question:
this one asks how often USTC links a scan we do not have). Tools: scripts/catalog-coverage/ustc-link-sort.mjs (PR #1800), ustc-link-import (this PR). -->

## 2026-12-04 · How many Latin works we lack have a scan behind their USTC record? (#1779)

**What it means for a reader.** USTC's edition pages point at a digitised copy for about four Latin works in ten that
we do not hold. Most of those copies sit in German libraries we have no importer for. With today's importers, about
one not-held Latin work in twenty can be added as a hidden record, ready for OCR and translation, with no new code.

### Frame and draw
- Not-held list: phase-11 work graph (job latin-works-match-1659), Latin works with no book of ours: **257,536** (the
  brief expected 257,539; 3 newspapers left out). 1,200 works drawn, seed 1779, in proportion to century of first
  printing; up to two USTC edition numbers each, earliest first: **1,398 numbers**.
- Harvested 2026-12-03/04 by `harvest-ustc-holdings.mjs`, one request per 10 s (robots Crawl-delay). Every number
  answered: 509 with a link, 889 with none, 0 not found, 0 refused.

### Link rates (Wilson 95%)
| level | any link | open & answers | importable today | importable & not held |
|---|---|---|---|---|
| editions (n=1,398) | 36.4% [33.9–39.0] | 29.3% [27.0–31.8] | 11.9% [10.3–13.8] | — |
| works (n=1,200) | 38.0% [35.3–40.8] | 29.3% [26.7–31.9] | 12.8% [11.0–14.8] | 7.9% [6.5–9.6] |

After dropping works with a held sibling link and the 12 read by eye as held or not Latin: **56 of 1,200 = 4.7%
[3.6–6.0] → about 12,000 [9,300–15,500] of the 257,536 not-held works** importable today. Open and not held, any
library: 24.9% [22.6–27.4] → 64,169 [58,080–70,671].

By century (works: any / open / importable & not held): 1400s n=31 55% / 35% / 19%; 1500s n=320 35% / 25% / 17%;
1600s n=843 39% / 31% / **4%** (VD17 links go to HAB, Halle, SLUB, Jena: no importer).

### Providers (links / works)
Importable today: BSB 156/110, SBB 27/26, ÖNB 24/21, Göttingen 8/8, e-rara 7/7. Needs an adapter (works where it is the
only open, not-held link): HAB 44, SLUB 35, Halle 34, Jena 21, Weimar 13, Erlangen 11, Rostock 9, other BSZ 7,
vd17.gbv.de 6, Polish libraries 5. Paywalled (EEBO/ProQuest) 82/61. Google Books 43/42. Other 4.

Against `import_candidates` (open links): 306 new, 83 already imported, 51 skipped, 45 discovered.

### "Not held" was wrong for 6.7% [5.4–8.2] of works
80 of 1,200 works link a scan we already hold (same digital object). Read by eye (ten): the book's `language` is not
Latin (German or Unknown) in 5–6; three hidden books from the 2026-10-26 wave have no `work_id`; two have a local
`work_id` from an English display title that does not meet the USTC work (one names the wrong part of the Summa).

### Import and the 30-book check
55 hidden, catalogue-only books (no pages, no images), sweep `ustc-scan-links-1779`, `acquisition_campaign` the
same; one planned work failed (ÖNB manifest 404). One is a duplicate of a hidden book we hold (USTC 698974, Peucer
1596). Title pages of 30, seeded, read by Opus against the USTC record:

| verdict | k/30 |
|---|---|
| same edition (year and place or printer agree, nothing differs) | 22 |
| same work, edition not pinned (no imprint printed, incunable without colophon in 8 leaves, smudged year) | 5 |
| different volume of the same edition (Tomus tertius for primus) | 1 |
| can't tell (title page after leaf 8, or incunable opening text only) | 2 |
| wrong book | 0 |

3 of 30 scans are a bound volume (Sammelband) of several pamphlets that opens at the right title page: the book holds
more than the USTC record names.

Tool note: the SBB image server answers HTTP 429 to sized IIIF requests (`/full/1000,/`) and 200 to `/full/full/`.
Our stored SBB page URLs already use `full/full`.

Not done: the October scan queue (`scan-queue-latin.jsonl.gz`, v2#7751 part C) was not on this box, so the overlap
with it is not measured.
