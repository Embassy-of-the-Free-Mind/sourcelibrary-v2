---
stage: metadata
measure: [judged]
languages: [la]
scripts: [Latn]
canons: []
n_books: null
n_pages: null
verdict: "Phase 11 puts a different work into the same Latin work for 29.5% [23.6–36.2] of same-work edition pairs (strict reading; 25.5% [20.0–32.0] if a collection or a commentary with the text counts as the same work). It misses 7.0% [3.4–13.7] of same-author pairs drawn at random and 17.2% [11.0–25.8] of same-author pairs that share a rare title word. Wrong merges are mostly University Publications: 38 of 54 such pairs were wrong (70%). Disputation series under one praeses account for 27 of the 59 wrong merges, and other ephemera for 15. Controls were 40/40 and a second Opus reader agreed on 39/40 (kappa 0.95)."
status: informational
feeds: figure
decision: "Not fit for counting Latin works as is wherever University Publications and other ephemera are in the count (Latin 1600s above all). Recommended change: catalogue–catalogue joins in ephemera classes need two-sided IDF cover of the full title of at least 0.8. Rebuilt in scratch, it cuts wrong merges to 15.9% [11.1–22.2] on the same judged pairs, breaks 3 right merges, adds no missed merges and raises works 307,184 → 329,879 (+7.4%), with gold works unchanged. Not landed in 11-work-graph.mjs; the diff is beside the scripts."
superseded_by: null
issue: [1803, 1796, 1659]
router_evidence: "none — a catalogue-identity measurement, no OCR or translation route"
---
## 2026-12-03 · How well does phase 11 group Latin USTC editions into works? (#1803)
PRIOR ART: `scripts/analysis/gap-validation-cluster-audit.mjs` (translation-gap-paper §5.10) judged the June `work_cluster_id` clusters one cluster at a time and found 1.9% over-merge. `scripts/analysis/work-split-audit.mjs` (#786) judged phase-11 *vernacular* works one work at a time and found 2.6–5.3% over-merge. Neither drew pairs of editions or touched the Latin graph. Phase 11's own `over_merge_sample` is unjudged.

**Why.** Every Latin "works" count (the census, and "one scan per work" in the acquisition queue) rests on how phase 11 groups editions. Derek doubted it (2026-12-03), and nobody had sampled it.

**Build measured.** This is #1659's final build `latin-works-match-1659/v/adjudicated/work-graph.jsonl`. It came from `scripts/translation-layer/11-work-graph.mjs` at commit 40e845db1 (current main), with STRIP_NAMES on, WG_EPITHETS off, `--reject` (747 rejected joins) and `--external`. It covers 499,604 editions in 307,184 works. A scratch rebuild gave the same USTC partition.

**Draw** (`scripts/eval/ustc-work-grouping-1803/draw-pairs.mjs`, seed 1803). Every arm is weighted by edition: draw a random edition first, then its partner. A much-printed author or work is therefore drawn in proportion to its number of editions.
- **merged**, 200 pairs. The frame is 254,179 editions in 61,847 multi-edition works. Each pair is an edition and a random other edition of the same phase-11 work. The rate describes **a random pair of editions that phase 11 puts in one work, weighted by edition**.
- **split_u**, 100 pairs. The frame is 26,091 `author_1` strings that span at least 2 works (344,956 editions). Each pair is an edition and a uniform same-author edition in a different work.
- **split_r**, 100 pairs. These are like split_u, but the partner shares a title word with IDF ≥ 6 (about df ≤ 1,240). This arm exists to find missed merges and over-represents them by design.
- **Controls**, 40 pairs. 20 are same-work pairs from the hand-checked gold works (5 each from Imitatio, Adagia, Consolatio and the Aeneid). 20 are pairs by different authors that share a rare word.
- The pairs were dealt into 22 packets of 20. Pair order and A/B order were shuffled. Judges never saw the arm or phase 11's answer.

**Judge.** 22 Opus subagents, using `judge-brief.md`. Each saw the full titles, author fields, imprint, place, printer, year, format and language. Verdicts were same_work, different_work or cannot_tell, plus a relation and one line of reason. All 440 came back.
- **Strict reading:** another edition, a translation, or a part or volume counts as the same work.
- **Lenient reading:** this also counts a commentary printed with the text, and a collection that contains the work.

**Judge check.**
- Controls came back 40/40 (19/20 same-work controls under strict, because one Imitatio control was judged a collection).
- A second Opus reader re-read 40 random pairs (seed 18032). It gave the same verdict on 40/40, and the same strict binary on 39/40 (kappa 0.95).

**Result** (`score-pairs.mjs`; Wilson 95%).

| arm | strict | lenient |
|---|---|---|
| wrong merges (merged, n=200) | **59/200 = 29.5% [23.6–36.2]** | 51/200 = 25.5% [20.0–32.0] |
| … reweighted to one pair per work (n_eff 131) | 25.8% [19.2–34.1] | 23.0% [16.5–30.8] |
| missed merges, uniform (split_u, n=100) | **7/100 = 7.0% [3.4–13.7]** | 11/100 = 11.0% [6.3–18.6] |
| missed merges, rare shared word (split_r, n=99) | 17/99 = 17.2% [11.0–25.8] | 25/99 = 25.3% [17.7–34.6] |

- Wrong merges by work size (strict): 2–5 editions 25.4% (29/114), 6–20 30% (15/50), 21–100 43% (13/30), 101+ 2/6.
- Wrong merges by USTC class of the drawn edition: University Publications 38/54 (70%), Religious 8/49, Classical 4/11, Jurisprudence 1/16, Educational 0/16. University Publications are 147,820 of the ~500K Latin editions (30%).
- The old `work_cluster_id` (surname plus six title words) on the same pairs: 74/200 = 37.0% wrong merges and 6% missed (split_u). Phase 11 is better on merges and about the same on misses.

**Error kinds** (hand-coded from the judges' reasons, `run/error-kinds.json`).
- **Wrong merges (59, strict):**
  - disputation series under one praeses: 27
  - other ephemera (rector, dean and funeral programmes, lecture catalogues, papal and notarial acts, synod decrees, occasional odes, sermons for set days): 15. Six of these are anonymous editions joined by the identical-first-six-words key; one such Utrecht "Ordo lectionum" work holds 728 editions.
  - different works by one author that share words (Lipenius *Bibliotheca realis* theologica/medica, Hunnius, Esparza, Tartagni): 8
  - a collection containing the work (strict only): 8
  - commentary vs text (Zumel on Aquinas): 1
- **Missed merges (36, lenient, both split arms):**
  - title variants (Verinus *Disticha*, Bonaventure *Meditationes*, Gesner *Thesaurus Euonymi*, Calepino, Cassiodorus, Boethius *Consolatio* with commentary): 17
  - a collection containing the work: 12
  - parts and volumes (Azor, Tedeschi, Jansenius *Augustinus*): 5
  - a translation (Aristotle *Ethics*): 1
  - Ausonius *Opera*: 1. "opera" is a stopword, so the title has no tokens and is never clustered.

**One change, measured** (`what-if.mjs`; the rule is in `p11-eph-rule.diff`). The rule: in the classes University Publications, Funeral Orations, Wedding Pamphlets, Ordinances and Edicts, Commemorative Events and News Books, two catalogue editions join only if their full titles share at least 0.8 of their IDF weight in both directions. SL books are not affected.
- **Pairwise test on the judged pairs:** it fixes 34 wrong merges and breaks 6 right ones.
- **Graph rebuilt with the rule (`WG_EPH_FULL=0.8`):**
  - works: 307,184 → 329,879 (+7.4%); 1600s works 214,868 → 236,287
  - held works: 49,645 → 50,217; readable works: 8,551 → 8,570
  - gold works unchanged (Imitatio 7, Adagia 6, Consolatio 9)
- **Re-scored against the rebuilt graph:**
  - wrong merges: strict **26/164 = 15.9% [11.1–22.2]**, lenient 11.0% [7.1–16.7]
  - 3 right merges broken (an epithalamion, a disputation reprint, Q148); no split-arm pair newly merged
  - the residual 26: collections 8, ephemera 8 (6 by the anonymous key, the next increment), other works 6, disputations 3, commentary 1
- **Other rules tried, pairwise only:**
  - an ordinal clash rule fixes 14 and breaks 5
  - turning the anonymous key off fixes 7 and breaks 16, so it was rejected
- **Caution:** a first variant also applied the rule to SL books, and wrongly cut held works to 38,633. The rule must be catalogue–catalogue only.

**What it means for counting.** These are pairwise rates weighted by edition, not a correction to the work count. Wrong merges make the count too low, and missed merges make it too high. The +7.4% from the rule is the size of the ephemera over-merge alone.
- **Literary and learned works** (Religious, Classical, Jurisprudence, Educational): wrong merges run at Religious 8/49 (16%), Jurisprudence 1/16 and Educational 0/16. Classical is 4/11, too few pairs to say. Missed merges run at about 7%. The grouping is usable for these works if the count is quoted with an interval.
- **University Publications and other ephemera:** phase 11 collapses distinct disputations and programmes into one "work". This deflates any Latin census that includes them, and the 1600s most. "One scan per work" could then mark a disputation as held when we hold a different one by the same praeses. That matters less for the queue, which rarely prioritises disputations, than for the census.

**Replicated?** No. Each arm has n = 100–200 from one draw; the second reader re-judged 40 pairs.

**Artifact.** R2 `cold/gex45/ustc-work-grouping-1803-2026-12-03.tar.zst` (sha256 69e08864…, 19.7 MB), next to `latin-priority-1659-2026-12-03.tar.zst`. It holds the draw (key.jsonl), the packets, the judge brief, every verdict from both reads, rates.json, error-kinds.json, the what-if results, and the rebuilt eph2 work graph.
