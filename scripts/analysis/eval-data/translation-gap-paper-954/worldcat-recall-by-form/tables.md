### WorldCat recall by form and language, and the blind-spot correction redone (#954, #1217)

Same 110 known translations (controls) and 1,200 works every instrument called untranslated as the pooled count in `../worldcat-api-wave2/tables.md`, frame languages only. Each control's known English translation is labelled S, a publication of its own, or C, printed inside another work (a compilation, collected works, a documents volume, a periodical, a study of the author); two controls have no citation and sit only in the pooled cells. Labeler A (the session) saw WorldCat's verdicts while labelling; labeler B (a Sonnet agent) labelled blind from the citations alone. They agreed on 106 of 110 (kappa 0.91); the final label is A's where they agree and an adjudicated one, with its reason, where they do not (`forms.json`).

**WorldCat's recall on known translations**

| cell | found | recall [95% Wilson] |
|---|---|---|
| all | 80 of 110 | 72.7% [63.7–80.2] |
| own publication (S) | 63 of 77 | 81.8% [71.8–88.8] |
| inside another work (C) | 15 of 31 | 48.4% [32.0–65.2] |
| Latin | 16 of 29 | 55.2% [37.5–71.6] |
| the five vernaculars | 64 of 81 | 79.0% [68.9–86.5] |
| Latin, S | 11 of 15 | 73.3% [48.0–89.1] |
| Latin, C | 5 of 14 | 35.7% [16.3–61.2] |
| vernaculars, S | 52 of 62 | 83.9% [72.8–91.0] |
| vernaculars, C | 10 of 17 | 58.8% [36.0–78.4] |

**The finds.** Of the 5 origin-N finds, 4 are C (IT533, FR096, FR060, SP019) and 1 is S (DU712). The controls are mostly S; the hidden translations are mostly C, the form WorldCat finds least often. Uncertain verdicts among the 1,200: 12.

**Corrected hidden rate** (share of the works every instrument called untranslated, weighted by the frame's language shares). Point: each find divided by its cell's recall. Interval: 2.5th–97.5th percentile of 200,000 draws from Jeffreys posteriors (per-language rate; form share among finds, pooled; each recall cell).

| recall used | point | median | 95% interval |
|---|---|---|---|
| A. pooled (as in v1.5) | 0.37% | 0.66% | 0.28%–1.42% |
| B. by language group (Latin / vernaculars) | 0.34% | 0.65% | 0.27%–1.55% |
| C. by form (S / C) | 0.52% | 0.90% | 0.36%–2.10% |
| D. by form and language group (paper uses) | 0.43% | 0.84% | 0.33%–2.23% |

Uncorrected, the origin-N rate weighted by the frame's language shares is 0.27%. For continuity, v1.5's closed form (weighted rate's Wilson upper on Kish's n_eff 828, over the pooled recall's Wilson lower) gives point 0.37% and bound 1.43%; the Monte Carlo on the same assumptions (row A) gives the bound 1.42%.

Sensitivities on D:

| | point | median | 95% interval |
|---|---|---|---|
| complete or substantial finds only | 0.23% | 0.61% | 0.20%–1.85% |
| every uncertain verdict a find, all taken as C | 2.26% | 2.69% | 1.41%–5.52% |
| labeler A's forms | 0.43% | 0.84% | 0.33%–2.23% |
| labeler B's forms (blind) | 0.48% | 0.89% | 0.34%–2.32% |

Unrounded, for headline-scenarios.py: by-form-and-language corrected point 0.4349%, upper bound 2.2315%.

What D still assumes: within a form and language group, WorldCat finds a hidden translation as often as a known one. The known C translations are the ones the web searches had found; a hidden C translation, by definition missed by them, may be harder still, so D is not a ceiling. The form share among hidden translations is estimated from 5 finds.
