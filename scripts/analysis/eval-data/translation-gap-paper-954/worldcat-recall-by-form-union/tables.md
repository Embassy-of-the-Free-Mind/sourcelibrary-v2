### WorldCat recall by form and language, and the blind-spot correction redone (#954, #1217)

Same 110 known translations (controls) and 1,200 works every instrument called untranslated as the pooled count in `../worldcat-api-wave2/tables.md`, frame languages only. Each control's known English translation is labelled S, a publication of its own, or C, printed inside another work (a compilation, collected works, a documents volume, a periodical, a study of the author); two controls have no citation and sit only in the pooled cells. Labeler A (the session) saw WorldCat's verdicts while labelling; labeler B (a Sonnet agent) labelled blind from the citations alone. They agreed on 106 of 110 (kappa 0.91); the final label is A's where they agree and an adjudicated one, with its reason, where they do not (`forms.json`).

**WorldCat's recall on known translations**

| cell | found | recall [95% Wilson] |
|---|---|---|
| all | 82 of 110 | 74.5% [65.7–81.8] |
| own publication (S) | 64 of 77 | 83.1% [73.2–89.9] |
| inside another work (C) | 16 of 31 | 51.6% [34.8–68.0] |
| Latin | 17 of 29 | 58.6% [40.7–74.5] |
| the five vernaculars | 65 of 81 | 80.2% [70.3–87.5] |
| Latin, S | 11 of 15 | 73.3% [48.0–89.1] |
| Latin, C | 6 of 14 | 42.9% [21.4–67.4] |
| vernaculars, S | 53 of 62 | 85.5% [74.7–92.2] |
| vernaculars, C | 10 of 17 | 58.8% [36.0–78.4] |

**The finds.** Of the 7 origin-N finds, 6 are C (IT533, FR915, FR096, FR060, IT688, SP019) and 1 is S (DU712). The controls are mostly S; the hidden translations are mostly C, the form WorldCat finds least often. Uncertain verdicts among the 1,200: 15.

**Corrected hidden rate** (share of the works every instrument called untranslated, weighted by the frame's language shares). Point: each find divided by its cell's recall. Interval: 2.5th–97.5th percentile of 200,000 draws from Jeffreys posteriors (per-language rate; form share among finds, pooled; each recall cell).

| recall used | point | median | 95% interval |
|---|---|---|---|
| A. pooled (as in v1.5) | 0.52% | 0.81% | 0.38%–1.58% |
| B. by language group (Latin / vernaculars) | 0.48% | 0.78% | 0.36%–1.67% |
| C. by form (S / C) | 0.72% | 1.09% | 0.49%–2.32% |
| D. by form and language group (paper uses) | 0.63% | 1.03% | 0.45%–2.36% |

Uncorrected, the origin-N rate weighted by the frame's language shares is 0.38%. For continuity, v1.5's closed form (weighted rate's Wilson upper on Kish's n_eff 828, over the pooled recall's Wilson lower) gives point 0.52% and bound 1.66%; the Monte Carlo on the same assumptions (row A) gives the bound 1.58%.

Sensitivities on D:

| | point | median | 95% interval |
|---|---|---|---|
| complete or substantial finds only | 0.35% | 0.72% | 0.27%–1.88% |
| every uncertain verdict a find, all taken as C | 2.69% | 3.12% | 1.76%–5.79% |
| labeler A's forms | 0.63% | 1.03% | 0.45%–2.36% |
| labeler B's forms (blind) | 0.70% | 1.10% | 0.48%–2.53% |

Unrounded, for headline-scenarios.py: by-form-and-language corrected point 0.6345%, upper bound 2.3568%.

What D still assumes: within a form and language group, WorldCat finds a hidden translation as often as a known one. The known C translations are the ones the web searches had found; a hidden C translation, by definition missed by them, may be harder still, so D is not a ceiling. The form share among hidden translations is estimated from 7 finds.
