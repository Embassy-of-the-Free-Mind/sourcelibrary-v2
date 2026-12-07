---
stage: ocr
measure: [judged_vs_reference, agreement]
languages: [la, de, fr, en, it, grc, ar]
scripts: [Latn, Grek, Arab]
canons: []
n_books: 178
n_pages: 195
verdict: "No: neither no-key method gives a handwriting cell an error rate we may quote. Both missed their preregistered bars on the keys we hold. A (two judges, Hui-Walter) on 140 CHURRO-DS reads put the share of acceptable handwritten reads at 0.24 where gold says 0.00 (Opus-written) and 0.24 against 0.10 (Gemini-written), and made the Gemini judge a perfect rejecter (Sp 1.00 against 0.79 and 0.85): it errs toward making hard pages look good. B (disagreement among five readers) on 55 expert-keyed manuscript pages came in below the keyed CER on all 20 reader-by-stratum cells, by 3 to 7 points pooled (Opus 8.3% against 11.6%, Flash-Lite 12.8% against 19.6%), and scrambled the readers' order (Kendall tau 0.20). Neither was applied to a keyless cell."
status: rejected
decision: "Not applied. No figure on /quality/handwriting changes; keyless cells keep reporting each judge's accept rate per judge, never as a rate of the pages. Exploratory, not preregistered: B came out below the key in every one of the 20 cells, so it may work as a FLOOR ('at least x%'), which needs its own preregistered test on a second keyed set before any use. Keys remain the only way to a quotable handwriting rate (#1734)."
feeds: "judge"
supersedes: []
superseded_by: null
issue: [1770, 1761]
router_evidence: "none — re-analysis of stored verdicts and reads; no new verdict; no router cell fed"
defect_rates: "none — no new judging; the stored verdicts' defect rates are in the records they come from (#642, #6544)"
---
## 2026-12-03 · Error rates without an answer key: both estimators fail against the keys we hold (#1770)

Part of #1770 (parent #1761). Job `nokey-estimators-1770`. Preregistration: `2026-12-03-nokey-estimators-prereg-1770.md`, pushed at `cbd01c768` before any estimate was computed. No new reads, no new judging, no paid API, no Mongo write.

PRIOR ART: as the preregistration (the 642 rows, #623's cleaned labels, #6544's scorer and reads restored from the cold store). Code: `scripts/eval/nokey-1770/` (`latent.py` the latent-class model, `method_a.py`, `method_b.py`); numbers only in `scripts/eval/nokey-1770/results/` (`method-a-gold.json`, `method-b-gold.json`). No CHURRO or Set A text is committed.

**The answer, for whoever owns the router or `/quality/handwriting`:** a handwriting cell with no answer key cannot be given a quotable error rate by either method. Where we could check them, both were wrong in the flattering direction: A made hard pages look more acceptable than they are, and B made readers look about a third better than they are (more for readers of the same family). The keyed sets are the only source of a rate.

### Method A: two judges, no gold (Hui & Walter 1980)

Data: the 140 real reads of the CHURRO-DS frame (#7263, #642), 140 documents, Opus judge and Gemini 3.8 Flash-medium judge on every item; truth = order-free CER ≤ 1% against the gold. Bootstrap over documents, 2,000, computed 2026-12-03. EM tested first on simulated data with known parameters (recovered to ±0.01).

**P1, the preregistered fit** (per writer family; populations print and handwriting; Se = P(accept | acceptable), Sp = P(reject | not)):

| writer family (n acceptable / not) | | Opus Se | Opus Sp | Gemini Se | Gemini Sp | share acceptable, print | share acceptable, handwriting |
|---|---|---|---|---|---|---|---|
| Opus-written, 70 (36 / 34) | no-key estimate | 1.00 | 0.31 | 0.70 | **1.00** | 1.00 | **0.24** (0.05–0.46) |
| | gold | 1.00 | 0.21 | 0.72 | 0.79 | 0.90 | **0.00** |
| Gemini-written, 70 (31 / 39) | no-key estimate | 1.00 | 0.75 | 0.69 | **1.00** | 0.77 | **0.24** (0.06–0.48) |
| | gold | 0.97 | 0.59 | 0.65 | 0.85 | 0.70 | **0.10** |

Bar (all errors ≤ 0.10, judge order kept): **fails in both families.** The order of the judges is kept; the sizes are not. Misses beyond 0.10: Gemini Sp +0.21 and +0.15, Opus Sp +0.10 (just over) and +0.16, handwriting share acceptable +0.24 and +0.14. The model has 6 parameters on 6 degrees of freedom here, so it fits the tables exactly (G² 0) and cannot show its own failure. Parameters at 1.00 are boundary solutions; their bootstrap intervals collapse to [1.00, 1.00] and say nothing.

Why it fails: the judges' errors are not independent given the truth. Among the bad reads, the gold covariance of the two judges' accepts is +0.073 (#642: every bad read Gemini passed, Opus passed too). The independence model can only explain the pages both judges accept as acceptable pages, so it moves bad reads into the acceptable class. That is the direction that hurts: it raises the acceptable share exactly where pages are hardest.

**Secondary fits (reported, not part of the verdict):**
- **P2** (four populations, one Se/Sp a judge, 140 reads): Opus Sp +0.13, Gemini Sp +0.18, Opus-written handwriting share +0.29; G² 8.2 on 4 df. Fails.
- **S1** (P2 + the 70 untouched human transcriptions): it puts the transcriptions at 0.71 (print) and 0.31 (handwriting) acceptable, against 1.00 by definition. Fails worst: the Gemini judge rejects most transcriptions (#642), and a model with one Sp/Se per judge reads that as bad pages.
- **S2, free dependence within each class** (10 parameters, 12 df): all four judge parameters within 0.035 of gold, but the shares acceptable miss by up to +0.11 (Opus-written print +0.10, handwriting +0.11) with intervals of 0.00–0.81. Close on the judges, useless on the pages, and still over the bar.
- **S2 grid** (covariance fixed at 0, ¼, ½, ¾ of its maximum): uninformative. The fit sits at the boundary Gemini Sp = 1, where the maximum covariance is 0, so every grid point returns the independence fit.
- **Against #623's cleaned truth** (bad reads re-labelled with reference faults removed, Opus adjudicating; 7 and 15 labels change): still fails (Gemini Sp +0.15 Opus-written; handwriting share −0.16 Gemini-written).

### Method B: disagreement among readers (three-cornered hat)

Data: Set A of #6544, the October reads of five readers (Flash-Lite, 3.8 Flash low, 3.8 Flash high, 3.1 Pro, Opus) on expert-keyed manuscript pages, restored from the cold store. Of the 76 scored pages, **55 in 38 works** carry a counted read from all five (21 pages lost to at least one refusal, filter cut, restart or duplicate: Flash low 9, Flash high 7, Flash-Lite 4, Pro 3, Opus 1). Gold = #6544's letter CER, pooled over pages. The keyless distance normalises by the median read length, which ran 0.0–4.6% longer than the reference. Bootstrap over works, 2,000, computed 2026-12-03.

Pooled over the 55 pages (estimate [95% CI], gold, keyed CER):

| reader | no-key estimate | keyed CER | estimate ÷ keyed |
|---|---|---|---|
| Flash-Lite | 12.8% [8.5, 17.0] | 19.6% | 0.66 |
| 3.8 Flash low | 6.9% [3.6, 11.2] | 13.6% | 0.51 |
| 3.8 Flash high | 6.5% [3.8, 9.3] | 12.6% | 0.52 |
| 3.1 Pro | 7.4% [4.6, 10.5] | 12.7% | 0.58 |
| Opus | 8.3% [4.5, 12.4] | 11.6% | 0.71 |

Keyed order: Opus best, Flash-Lite worst. No-key order: Flash high best, Opus fourth. Kendall τ 0.20 (bar 0.8).

By stratum (estimate ÷ keyed CER; pages / works):

| stratum | pages / works | Flash-Lite | Flash low | Flash high | Pro | Opus | τ |
|---|---|---|---|---|---|---|---|
| Bentham English | 13 / 13 | 0.30 | 0.29 | 0.28 | 0.53 | 0.52 | 0.20 |
| CREMMA Latin | 8 / 5 | 0.68 | 0.57 | 0.57 | 0.57 | 0.65 | 0.80 |
| HTRomance French | 17 / 11 | 0.63 | 0.40 | 0.41 | 0.39 | 0.51 | 1.00 |
| RASAM Arabic | 17 / 9 | 0.70 | 0.52 | 0.56 | 0.65 | 0.85 | 0.40 |

Bar (every reader within max(2 points, 25%) pooled, τ ≥ 0.8, and every reader close in 3 of 4 strata): **fails on every part.** Pooled closeness 0 of 5 readers; strata passing 0 of 4 (one reader-stratum cell of 20 was close: Opus on RASAM). The estimate was below the keyed CER in all 20 reader-by-stratum cells. Every bootstrap interval of (estimate − keyed) lies below zero.

The five-reader system fits its ten distances almost exactly (residual sum of squares 6×10⁻⁵ pooled), and the ten three-reader solutions agree within a point. So the test of independence that an overdetermined system offers **passes while the estimate is wrong**. The shared error is invisible to it: a misreading that every reader makes, or a reference convention that none follows, adds to every keyed CER and to no disagreement. Readers of one family share the most (the two 3.8 Flash tiers come out at about half their keyed CER, Opus, the one non-Gemini reader, at 0.71), so the bias depends on the panel and reorders the readers.

### What this changes

- **`/quality/handwriting`: nothing.** Neither method passed, so no figure there changes. The keyless cells (Persian, Hebrew, Japanese manuscripts) keep their per-judge accept rates, labelled as that judge's, not as a rate of the pages.
- **Router: no proposal.** Nothing here can decide a cell.
- **Not applied, as preregistered:** A to Persian (#851), Hebrew (#8632) and Japanese (#845); B to Set B of #6544 and to the Persian reads.

### Exploratory (not preregistered; decides nothing)

- **B as a floor.** The estimate was under the keyed CER in 20 of 20 cells, at 0.28 to 0.85 of it. As a lower bound ("this reader misreads at least x% of letters") it held everywhere it could be checked. One keyed set is not enough to rely on that. A preregistered test on a second keyed set (#1734's typed references, or CHURRO handwriting with three readers) would settle it.
- **A with dependence** (S2) recovered the judges' Se and Sp to within 0.035, which suggests that with more populations and a dependence term the judges' error rates, though not the pages', might be estimable. That would need a design with many more populations than the cells we hold.

### Limits

- Method A was checked with the Gemini judge at Flash **medium**; the keyless cells were judged by Flash **low**. A failure on the gold set is enough to stop it; a pass would not have transferred automatically.
- Method B's gold check used 55 of 76 pages: the hardest pages, where some reader refused or was cut off, are under-represented. CREMMA has 8 pages in 5 works.
- Set A's panel is four Gemini readers and one Claude. Fable's reads (#92) were not available (TAKEN in the preregistration); a panel of more families might share less, but the Bentham stratum, where every reader shares about 4 points of keyed error, shows the floor that no panel removes.
- Gold is itself imperfect: CHURRO's references carry errors (#623, #1052) and Set A's references their own conventions. Both methods were judged against the published keys, as preregistered.
