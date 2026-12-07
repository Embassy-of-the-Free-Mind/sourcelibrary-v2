---
stage: ocr
measure: [judged_vs_reference, agreement]
languages: [la, de, fr, en, it, grc, ar, fa, he, ja]
scripts: [Latn, Grek, Arab, Hebr, Jpan]
canons: []
n_books: 0
n_pages: 0
verdict: "Preregistration only, no estimate computed: two ways to put an error rate on handwritten pages with no answer key (A: two judges' verdicts and no gold, Hui-Walter latent class; B: three or more readers' disagreements, the three-cornered hat), each checked first on a set we hold a key for, with a pass bar fixed here. A method that misses its bar is reported as failed and not applied."
status: undecided
decision: null
feeds: "judge"
supersedes: []
superseded_by: null
issue: [1770, 1761]
router_evidence: "none — re-analysis of stored verdicts and reads; no new verdict, no router cell fed"
defect_rates: "none — preregistration; nothing judged"
---
## 2026-12-03 · Error rates without an answer key: two estimators, checked against the keys we hold (#1770, prereg)

Part of #1770 (parent #1761). Job `nokey-estimators-1770`. Committed and pushed before any estimate is computed.
No new reads, no new judging, no Gemini API, no write to Mongo.

PRIOR ART:
- `scripts/eval/judge-second-642/results/rows.jsonl` (#642, on #7263's CHURRO-DS frame): 210 items, both judges' verdicts (Opus, Gemini 3.8 Flash medium) and the gold truth per item. The gold sensitivity and specificity of each judge are already published there; this is the key Method A is checked against. #623's cleaned labels (`scripts/eval/judge-misses-by-kind-623/results/pages.jsonl`) are the secondary truth, as in #642's exploratory section.
- `scripts/eval/route-judge-6740/results/{persian-cell-851,persian-cell2-851,persian-makhzan-851,hebrew-mss-cell-8632,cjk-gpu-opus-845}/` (`key.json`, `verdicts-{opus,gemini}.jsonl[.gz]`, `packet.json.gz`): the keyless cells holding both judges on the same items. The Gemini second judge there is 3.8 Flash **low**, not the medium tier of the CHURRO check.
- `scripts/eval/mss-thinking-6544/score.py` (`fold`, `reads`, `text_of`, `lev` via `replicate-6547/textmetrics.py`): the October Set A / Set B scorer, imported unchanged. The October reads (Flash-Lite, 3.8 Flash low, 3.8 Flash high, 3.1 Pro, Opus) were restored read-only from the cold store (`cold/main/…mss-thinking-6544-2026-11-15.tar.zst`, sha256 `499ec372…`) into `$JOB_SCRATCH`.
- `scripts/eval/lib/agreement-stats.mjs`, `paired-stats.mjs`, `metrics.mjs` read: they give κ, α, Wilson and paired bootstraps; none fits a latent-class model or solves the pairwise-disagreement system. `.claude/docs/eval-design.md` §2 (agreement can screen, not decide) and §6, `router-optimization-paper.md` "Statistical methods" (PPI plug-in, which needs a calibration set): no-key estimation is absent. `git grep -i -E 'hui.walter|latent class|three.cornered|dawid'` on main finds nothing.
- Literature, checked on the web 2026-12-03: Hui & Walter, *Biometrics* 36(1):167–171, 1980 (doi:10.2307/2530508); Dawid & Skene, *Applied Statistics* 28(1):20–28, 1979 (doi:10.2307/2346806); Gray & Allan, "A method for estimating the frequency stability of an individual oscillator", NBS, Proc. 28th Annual Symposium on Frequency Control, 1974 (tf.nist.gov/general/pdf/57.pdf); Platanios, Blum & Mitchell, "Estimating accuracy from unlabeled data", UAI 2014 (auai.org/uai2014/proceedings/individuals/313.pdf).

### What each method needs, and what would break it (stated before any fit)
- **A.** Two judges, two or more populations with different true acceptable rates, judges' sensitivity and specificity the same in every population, and judges erring independently given the truth. #642 already shows the second fails on CHURRO: every bad read the Gemini judge passed, Opus passed too (13 against 7.7 expected). So a large bias in A is the expected outcome; the check measures how large.
- **B.** If readers' errors fall in different places, d(A,B) ≈ e(A) + e(B). Shared misreads (the same hard glyph) make d smaller than the sum, so B is expected to **underestimate**; Levenshtein is also sub-additive by construction (d ≤ e_A + e_B). The check measures by how much.

### Method A, check against gold (CHURRO-DS, 210 items, 140 documents)
- **Truth:** a read is acceptable when its order-free CER against the CHURRO gold is ≤ 1% (`bad: false` in the 642 rows). Positive test = judge accepts. Se = P(accept | acceptable), Sp = P(reject | not acceptable). "Prevalence" = share acceptable.
- **Fit P1 (primary, per writer family as #1770 asks):** the 140 real reads, one fit for Opus-written (70) and one for Gemini-Flash-low-written (70). Populations: print, handwriting. 2 judges × 2 populations: 6 parameters, 6 degrees of freedom (just identified). Maximum likelihood by EM, 50 random starts, the solution kept where both judges have Se + Sp > 1 (the label-switch rule). Boundary values are allowed and reported as such.
- **Fit P2 (secondary):** the same 140 reads, four populations (writer × print/handwriting), one Se/Sp per judge across all: 8 parameters, 12 df; G² goodness of fit reported.
- **Fit S1:** P2 plus the 70 untouched human transcriptions as a fifth and sixth population (print, handwriting).
- **Fit S2, dependence:** P2 with a conditional covariance between the judges among acceptable and among not-acceptable items (10 parameters, 12 df), and a fixed grid of covariances (0, 0.25, 0.5, 0.75 of the maximum) to show how the estimates move.
- **Intervals:** bootstrap over documents (2,000, seed 1770; one page per document in this frame, transcription and read of a page resampled together).
- **Gold figures compared:** each judge's Se and Sp, and each population's prevalence, computed from the gold on exactly the items of that fit.
- **Bar (A passes only if all hold in P1, for both writer families):**
  1. every judge's Se and Sp within **±0.10** of its gold value (point estimates);
  2. every population's prevalence within **±0.10** of gold;
  3. the order of the judges kept: Opus Se − Gemini Se and Gemini Sp − Opus Sp have the gold's signs.
- P2, S1, S2 and the #623 cleaned truth are reported beside it and do not change the verdict.

### Method B, check against gold (Set A of #6544: expert-keyed manuscript pages)
- **Pages:** October's 76 scored Set A pages (78 minus the two H318 spreads); a page is used only if all five readers have a read that `score.py reads()` counts (failed reads are counted, not scored, as in #6544). n is reported. #1770 says 75 because #92 dropped one page whose copy was truncated on *its* box; the October reads saw the full file, so it stays.
- **Readers:** Flash-Lite (production prompt), 3.8 Flash low, 3.8 Flash high, 3.1 Pro, Opus: five independent fresh reads. Fable's reads (#92) are not in the cold store or on this box, so Fable is out (TAKEN, below).
- **Text:** `text_of` then `fold`, spaces removed: letters only, exactly the `cd` of `score.py`.
- **Gold error:** e(r) = Σ_pages lev(read, reference) / Σ_pages len(reference), pooled per stratum and over the set.
- **Keyless distance:** d(r,s) = Σ_pages lev(read_r, read_s) / Σ_pages L_p, where L_p is the median folded length of the five reads of page p (no reference used anywhere).
- **Estimator (primary):** non-negative least squares of d(r,s) = e_r + e_s over all 10 pairs. Reported beside it: the exact three-reader formula e_A = (d_AB + d_AC − d_BC)/2 for each of the 10 triads (spread), and the fit's residuals (with ≥ 4 readers the system is overdetermined, so a large residual is a test of independence).
- **Intervals:** bootstrap over works (the source manuscript), 2,000, seed 1770.
- **Bar (B passes only if both hold):**
  1. **Pooled over Set A:** each reader's estimate within **max(2 points, 25% of the gold value)** of its gold CER, and Kendall τ between estimated and gold reader order **≥ 0.8** (at most one of 10 pairs swapped);
  2. **By stratum** (Bentham English, CREMMA Latin, HTRomance French, RASAM Arabic): bar 1's closeness rule met for all five readers in **at least 3 of the 4** strata.

### What follows
- **A passes:** fit P1's model on the keyless cells, per writer family, populations = route × cell within the family: Persian tests 1–3 (Opus-written: opus-read, strips, two-read, makhzan>opus; Gemini-written: agy; print and manuscript), Hebrew manuscripts (#8632: Opus-written opus-read and 3flash>opus-correct, the only items the Gemini judge saw), Japanese/Korean (#845: Opus-corrected routes in jms, jpr, kor). Report the handwriting cells (Persian manuscript, Hebrew manuscript, Japanese manuscript): each judge's Se/Sp and each route's acceptable rate, with intervals. Controls (wrong page, planted, repeats) are left out of the fit. Caveat carried on every figure: the gold check used Gemini Flash **medium**; these cells used Flash **low**.
- **A fails:** not applied. The record says how far off it was and in which direction; no judge figure on `/quality/handwriting` changes.
- **B passes:** apply to (i) Set B of #6544, our own 40 manuscript pages with the same five reads, by language, bootstrap over books; (ii) Persian #851, the three reads from three families (agy Flash-low, Opus, MAKHZAN GPU), with Opus-strips reported apart (same family as Opus, not an independent read). Corrections of a shared draft (two-read, makhzan>opus, every `>` route) are left out. Figures are labelled as estimated from agreement, not measured against a key.
- **B fails:** not applied; the record gives the size and direction of the bias by stratum.
- Either way: router changes are proposed, not made; a comment on #1761 says which `/quality/handwriting` figures change (none, if neither passes).

TAKEN: Fable dropped from Method B — why: #92's reads (`/data/scratch/sl/jobs/fable-ocr-mss-92`) are neither on this box nor in the cold-store listings; five readers already over-determine the system (#1770).
TAKEN: Set A at October's 76 pages, not #92's 75 — why: the truncated image was a fault of #92's box copy; the October reads saw the full file (#1770).
