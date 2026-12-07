---
stage: metadata
measure: [judged, agreement]
languages: [de, fr, it, es, nl]
scripts: [Latn]
canons: []
n_books: 5000
n_pages: null
verdict: "Of works first printed 1400–1700 in German, French, Italian, Spanish and Dutch (phase-11 frames, 548,878 works with a USTC edition), about 8,600 [6,500–11,400] were composed in that vernacular and have a published English translation (capture-adjusted, n=1,000 per language). French 3,548 [2,281–4,815], German 2,115 [668–4,453], Italian 1,195 [633–1,757], Spanish 929 [479–1,444], Dutch 820 [373–1,458]. With the vernacular editions of other works that exist in English (N+V) the five languages hold about 22,400 [19,100–26,100]. Adding Latin (paper §5.10), the six-language count of works composed in the language and Englished is about 18,000 [14,200–22,500] of 815,471, 2.2%. 2026-11-23."
status: informational
decision: "No write. Replaces the 2026-11-02 combined vernacular N range (2,300–13,900) with 8,600 [6,500–11,400], and the six-language range (~17,900–39,300) with ~18,000 [14,200–22,500] for N, ~42,500 [36,900–48,900] for N+V. German N moves from 0.60% (Gemini only, 2026-11-03) to 0.80% raw / 0.95% adjusted now that Sonnet read every work."
feeds: [figure]
superseded_by: null
---

## 2026-11-23 · How many vernacular works first printed 1400–1700 have ever been published in English? Five languages, n=1,000 each (#783)
<!-- PRIOR ART: scripts/eval/experiments/2026-11-03-german-translation-share-n1000.md (the German n=1,000 recipe this extends to fr/it/es/nl, same frame, seed and prompt; here a second instrument reads every work and Opus checks every positive) and 2026-10-30-translation-share-by-language.md (the n=300 October run, whose 300 works per language are the first 300 here); scripts/analysis/translation-share-estimate.mjs (October's estimator, replaced by translation-share-two-instrument.mjs because both reads now cover every work). -->

**Question.** October measured the English-translation share of five vernaculars on n=300 each; German was extended to 1,000 on 3 November. The intervals for N (composed in the language, published in English) were still too wide to add up across languages: the combined vernacular N was 2,300–13,900. This run takes French, Italian, Spanish and Dutch to n=1,000, gives every work in all five languages a second, independent read, and has Opus check every positive and every disagreement against the cited source. It is a measurement only. Nothing was written to Mongo, Supabase, `translation_catalogs` or any store a job reads.

**Frames and draw.** Phase-11 work graphs (`work-graph-<lang>.jsonl`, #7751), works with at least one USTC edition first printed 1400–1700. A *newspaper issue* is a work all of whose editions lack an sn.

| | frame | of which newspaper issues | issues in the draw |
|---|---|---|---|
| German | 221,931 | 69,646 | 314 |
| French | 124,168 | 17,599 | 149 |
| Italian | 68,819 | 1 | 0 |
| Spanish | 59,582 | 5 | 0 |
| Dutch | 74,378 | 20,958 | 278 |

Draw: `translation-share-sample.mjs --lang <lang> --n 1000 --seed 7751`. For fr/it/es/nl it was asserted that works 001–300 are October's works with October's blind cards (0 mismatches); German was asserted the same way on 3 November.

**Instruments.**
- **Gemini on every work:** `gap-validation-cli-adjudicate.mjs --lang <lang> --engine agy` (Gemini 3.8 Flash-low with grounded search). October's and 3 November's verdicts were kept. The new ones ran on the agy pools.
- **Sonnet blind second read:** `--model sonnet`. It covers every non-issue work, plus a seeded 50 newspaper issues per language (seed 783; `<lang>-issue-subsample.json`). Issues the earlier runs had already read with Sonnet were kept (fr 104, de 71, nl 15). Issues are read for capture only on that subsample, and the capture adjustment is stratified by issue/non-issue and weighted to the frame (inbox note 2026-11-23 13:53Z: issues gave 0 of 24 German positives).
- **Opus check:** `--model opus --verify A,B`. It covers every work either read calls translated, every work where the two disagree, every work where either is unsure or calls it a container, and (added in this run) every issue that only Gemini read when Gemini flags it. Opus is shown both verdicts and must open the cited pages. It decides the verdict and tags the origin: **N** composed in the language; **V** the edition translates a third-language work that exists in English; **E** translated from English; **X** the claim does not hold. It also dates the first English translation and gives its source. One rule per newspaper title: every issue of a title gets that title's tag (inbox 14:11Z; e.g. *Gazette de Londres* is E).
- **Translation type** (`--type`, Opus) for every confirmed positive (inbox 14:15Z (2)).
- **Recall test** (`--recall`, inbox 14:15Z (1)): per language a seeded 100 (seed 783) non-issue works that both instruments read as untranslated, re-searched on an enriched card. The card carries every edition title, the USTC subject class, the places of printing, and explicit steps to search the uniform title, Latin and vernacular author forms, and the Latin/vernacular title. Built by `translation-share-recall-cards.mjs`. Read by agy (French also by Sonnet); every flag is checked by Opus.

**Binary rule:** translated vs not found. Unsure and container verdicts leave the denominator. Completion: de 999, fr 1,000, it 1,000, es 998, nl 1,000. Three Sonnet reads (de 1, es 2) still failed after two re-runs and are left out. Well-posed n: de 998, fr 990, it 979, es 994, nl 995.

**Estimator.** `translation-share-two-instrument.mjs`. Shares use Wilson 95% intervals and are multiplied by the frame. The *capture-adjusted* figure is a two-sample capture–recapture estimate (Chapman: N̂ = (G+1)(S+1)/(both+1) − 1, with G and S the confirmed positives each instrument found). It is computed per stratum (newspaper issues and the rest) and per origin class, scales the observed positives by N̂/observed, and weights the strata to the frame. The interval is a bootstrap over works within strata.

### Result

**Per language** (raw share [Wilson 95%] × frame; then capture-adjusted works):

| | N | N+V | any English |
|---|---|---|---|
| German | 8/998, 0.80% [0.41–1.57] → 1,779; **adj 2,115 [668–4,453]** | 26, 2.61% → 5,782; adj 6,251 [3,933–9,029] | 29, 2.91% → 6,449; adj 7,330 [4,635–10,875] |
| French | 28/990, 2.83% [1.96–4.06] → 3,512; **adj 3,548 [2,281–4,815]** | 57, 5.76% → 7,149; adj 7,296 [5,521–9,111] | 94, 9.49% → 11,790; adj 10,627 [8,449–12,998] |
| Italian | 17/979, 1.74% [1.09–2.76] → 1,195; **adj 1,195 [633–1,757]** | 42, 4.29% → 2,952; adj 3,061 [2,155–4,002] | 42, 4.29% → 2,952; adj 3,061 [2,193–3,983] |
| Spanish | 16/994, 1.61% [0.99–2.60] → 959; **adj 929 [479–1,444]** | 36, 3.62% → 2,158; adj 2,006 [1,347–2,697] | 38, 3.82% → 2,278; adj 2,138 [1,481–2,855] |
| Dutch | 10/995, 1.01% [0.55–1.84] → 748; **adj 820 [373–1,458]** | 49, 4.92% → 3,663; adj 3,750 [2,757–4,883] | 72, 7.24% → 5,382; adj 6,416 [4,892–8,389] |

Origins of the confirmed positives (N/V/E, then X = claims rejected by Opus): de 8/18/3, X 2; fr 28/29/37, X 14; it 17/25/0, X 20; es 16/20/2, X 9; nl 10/39/23, X 12.

**Newspaper issues.** In German, Italian and Spanish no issue is a positive. In French, 33 of the 149 drawn issues are E: translated English newsbooks such as the *Gazette de Londres*, 9 of them tagged by the one-rule-per-title step. Without issues, French any-English is 61/841 (7.25%) and its N and N+V are unchanged. No Dutch issue is a positive; Dutch any-English without issues is 72/717 (10.04%). Because every N positive in every language is a non-issue work, N shares excluding issues are the N counts over the non-issue n: de 1.17%, fr 3.33%, nl 1.39% (it, es unchanged). The work totals are the same either way.

**By century of first printing** (N / N+V / any, of n drawn in that century):

| | 1400s | 1500s | 1600s | 1700 |
|---|---|---|---|---|
| German | 0/0/0 of 8 | 7/16/16 of 141 | 1/9/12 of 840 | 0/1/1 of 9 |
| French | 1/4/4 of 9 | 7/21/21 of 170 | 20/32/69 of 806 | 0/0/0 of 5 |
| Italian | 1/1/1 of 12 | 10/23/23 of 349 | 6/18/18 of 614 | 0/0/0 of 4 |
| Spanish | 0/2/2 of 9 | 8/16/16 of 107 | 8/18/20 of 850 | 0/0/0 of 28 |
| Dutch | 0/0/0 of 3 | 3/15/17 of 120 | 7/33/54 of 859 | 0/1/1 of 13 |

The 1500s carry the translations in every language: N shares are 2.5–7.5% in the 1500s and 0.1–2.5% in the 1600s. The 1600s are most of every frame and most of the printing, much of it occasional print.

**Two instruments.** Capture (any English: Gemini found / Sonnet found / both → estimated total, union sensitivity):

| | G | S | both | N̂ | sens G | sens S | union |
|---|---|---|---|---|---|---|---|
| German | 20 | 20 | 12 | 32.9 | 0.61 | 0.61 | 0.88 |
| French | 68 | 53 | 37 | 97.1 | 0.70 | 0.55 | 0.97 |
| Italian | 33 | 37 | 28 | 43.6 | 0.76 | 0.85 | 0.96 |
| Spanish | 29 | 32 | 26 | 35.7 | 0.81 | 0.90 | 1.07 |
| Dutch | 48 | 47 | 26 | 86.1 | 0.56 | 0.55 | 0.84 |
| pooled | 198 | 189 | 129 | 289.8 | 0.68 | 0.65 | 0.95 |

For N pooled: Gemini 48, Sonnet 73, both 43 of 79 observed (N̂ 81.4). Sonnet's N sensitivity is 0.90 and Gemini's 0.59, so a single Gemini read, the 3 November German recipe, missed about four in ten N works. Capture–recapture assumes the two instruments miss independently. They do not, quite: both find famous works and both miss obscure ones. So the union sensitivity is an upper bound, and the recall test below measures what both missed.

**Recall test** (100 both-negative non-issue works per language, enriched card): a seeded 100 per language from the works both instruments read as untranslated (German 654, French 771, Italian 932, Spanish 950, Dutch 638 such works), re-searched by agy Flash with an enriched card (uniform/short title, Latin and vernacular author forms, the Latin title where the work also circulated in Latin, USTC subject); French also got a Sonnet read. Every flag went to Opus with the cited source open.

| | flagged | confirmed | origin | any-English share, raw → corrected | N share |
|---|---|---|---|---|---|
| German | 1 | 0/100 [0–3.7] | — | 2.91% → 2.91% | 0.80%, unchanged |
| French | 0 | 0/100 [0–3.7] | — | 9.49% → 9.49% | 2.83%, unchanged |
| Italian | 1 | 1/100 [0.2–5.5] | IT565: E, English 1649 | 4.29% → 5.24% | 1.74%, unchanged |
| Spanish | 1 | 0/100 [0–3.7] | — (Opus rejected the flag) | 3.82% → 3.82% | 1.61%, unchanged |
| Dutch | 2 | 2/100 [0.6–7.0] | DU512: V, 1657; DU865: E, 1652 | 7.24% → 8.52% | 1.01%, unchanged |
| Pooled | 5 | 3/500 [0.2–1.75] | 1 V, 2 E | | 0/500 N [0–0.76] |

The correction is (finds/100) × both-negative works / sample, added to the raw share. No N translation was missed in 500 both-negative works, so the N figures above stand and the capture–recapture N̂ (which assumes the two instruments miss independently) is not contradicted. The three misses were all 17th-century English versions catalogued under an English title with no link to the vernacular one (two E, one V). That is a shared blind spot, not an independent one, so for the any-English row the capture–recapture adjustment understates the misses in Italian and Dutch by about one percentage point. Read the any-English rows as lower bounds; the N rows are not affected.

**Translation type** (fullest English of each confirmed positive; Opus): the Opus type pass labelled every confirmed positive (275/275) by its fullest English version, and every N positive by whether its earliest English is contemporary (before 1800).

| | positives | complete pre-1900 | complete modern | abridged / adaptation | partial | N positives | N: earliest English before 1800 |
|---|---|---|---|---|---|---|---|
| German | 29 | 11 | 16 | 2 | 0 | 8 | 3 |
| French | 94 | 61 | 28 | 4 | 1 | 28 | 25 |
| Italian | 42 | 17 | 23 | 1 | 1 | 17 | 9 |
| Spanish | 38 | 17 | 18 | 1 | 2 | 16 | 10 |
| Dutch | 72 | 45 | 24 | 0 | 3 | 10 | 7 |
| All five | 275 | 151 (55%) | 109 (40%) | 8 (3%) | 7 (3%) | 79 | 54 (68%) |

Fullest English among N positives: German 7 complete modern, 1 abridged; French 18 complete pre-1900, 7 modern, 3 abridged; Italian 8 pre-1900, 8 modern, 1 partial; Spanish 6 pre-1900, 8 modern, 1 abridged, 1 partial; Dutch 8 pre-1900, 2 modern. The seven partials are the first part of a multi-part work (IT430 Parthenopoeia, DU374 Zárate's Peru), a selection (FR673 Fenton's Tragicall Discourses), a section of a larger English work (SP926 Gómara, in a modern translation; SP665), or translated mottoes or excerpts (DU243, DU905); Opus tagged the location of all seven as "other" rather than anthology, article, appendix or thesis. Abridgements are mostly 16th–17th-century English adaptations (Grimeston, Stocker, Purchas). Two thirds of N translations into English were made while the work was current; German is the exception: 5 of its 8 reached English only after 1800, mostly in modern scholarly translations.

**Pace.** Confirmed N positives, pooled over the five languages, by the decade of their first English translation, each weighted to its frame (pool ÷ well-posed n; raw, not capture-adjusted; 79 positives ≈ 8,190 works, all dated):

| first English | positives | ≈ works | per year |
|---|---|---|---|
| 1500s | 21 | 1,995 | |
| 1600s | 28 | 2,989 | before 1700: 16.6 [11.9–21.9] |
| 1700s | 3 | 375 | 1700–1899: 5.0 [1.8–8.9] |
| 1800s | 6 | 622 | |
| 1900–49 | 5 | 462 | 1900–1979: 8.6 [1.5–17.6] |
| 1950–99 | 3 | 362 | |
| 2000– | 13 | 1,382 | 1980–2025: 31.8 [14.5–52.4] |

Six in ten of the vernacular works that are in English were Englished before 1700, mostly in the 1570s–1680s. The modern pace (since 1980) is about 32 works a year across the five languages, the highest of any period; 8 of the 13 since 2000 date from the 2010s.

### Combined six-language table

Vernacular rows are the capture-adjusted totals above, summed with the per-language half-widths added in quadrature. Latin is the paper's §5.10 corrected work count (266,593 works printed 1400–1700). Latin "Renaissance-composed" is the closest Latin match to N; Latin "all print" (which includes printed ancient and medieval works) is the closest match to N+V. Vernacular E (an English original) has no Latin counterpart and is left out.

| | frame | N (composed in the language) | N+V (the work exists in English) |
|---|---|---|---|
| German | 221,931 | 2,115 [668–4,453] | 6,251 [3,933–9,029] |
| French | 124,168 | 3,548 [2,281–4,815] | 7,296 [5,521–9,111] |
| Italian | 68,819 | 1,195 [633–1,757] | 3,061 [2,155–4,002] |
| Spanish | 59,582 | 929 [479–1,444] | 2,006 [1,347–2,697] |
| Dutch | 74,378 | 820 [373–1,458] | 3,750 [2,757–4,883] |
| **five vernaculars** | 548,878 | **8,607 [6,505–11,446]** (1.6%) | **22,364 [19,083–26,060]** (4.1%) |
| Latin (§5.10) | 266,593 | 9,348 [6,197–12,941] | 20,176 [15,636–25,374] |
| **six languages** | 815,471 | **17,955 [14,167–22,534]** (2.2%) | **42,540 [36,939–48,918]** (5.2%) |

Read: of about 815,000 distinct works printed 1400–1700 in these six languages, about 18,000 were composed in their language and have ever been published in English, about one in 45. Latin and the five vernaculars contribute roughly equal halves.

### Caveats

- **Frames are work graphs, not title counts.** Each frame is the #7751 phase-11 work graph, which splits a work across clusters when its title wording varies (paper §5.10 measured this for Latin). Counts are of works as the graph groups them. No vernacular split correction has been measured; Latin's is applied.
- **Composition date is not checked.** Vernacular N means composed in the language; it does not mean composed 1400–1700. A few N are medieval vernacular works first printed after 1400.
- **Opus is the final judge, read once.** The dispatching session spot-checked 8 Opus rows (all correct). No second Opus read was run.
- **Capture-recapture assumes independence,** which correlated misses break (see the recall test). The adjusted interval is not a guarantee of coverage.
- **Issue stratum:** issues outside the seeded 50 have a Gemini read only. Their flags were checked by Opus, but their misses are estimated from the 50.

### Artifacts

- Positives: `scripts/analysis/eval-data/translation-share-positives-783.jsonl`. One row per confirmed positive, with the verdicts of all three readers, the origin, the first English translation (year, title, source) and the type.
- Code: `scripts/analysis/translation-share-two-instrument.mjs` (estimator), `translation-share-recall-cards.mjs` (recall cards), `gap-validation-cli-adjudicate.mjs` (`--verify`, `--recall`, `--type`).
- Per-work verdicts (gitignored, regenerable): `scripts/output/translation-share/<lang>-{agy,sonnet}-verdicts.jsonl`, `<lang>-opus-{verify,type}.jsonl`, `<lang>-recall-*`. Job scratch `/mnt/HC_Volume_105839809/jobs/share-vernac-783/` is archived to R2.
