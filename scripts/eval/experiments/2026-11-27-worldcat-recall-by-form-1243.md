---
stage: metadata
measure: [judged]
languages: [la, de, fr, it, nl, es]
scripts: [Latn]
canons: []
n_books: 1310
n_pages: null
verdict: "WorldCat's recall on known translations depends on their form: 63 of 77 (81.8% [71.8–88.8]) published on their own, 15 of 31 (48.4% [32.0–65.2]) printed inside another work, and 5 of 14 for Latin translations printed inside another work. Four of the five hidden origin-N finds are printed inside another work. Dividing each find by the recall of its own form and language group raises the blind-spot correction from point 0.37% / bound 1.43% (pooled recall) to point 0.43% / bound 2.23%. Form labels: two labelers, one blind to WorldCat's results, agreed on 106 of 110 (kappa 0.91); the blind labels give a bound of 2.32%."
status: informational
feeds: figure
decision: "No write to any store. Paper C v1.6: §4.5 hidden rows become 11,840 works (1.75%) and 23,853 (3.52%), from 11,380 (1.68%) and 18,524 (2.73%)."
superseded_by: null
issue: [954, 1217, 1243]
---
## 2026-11-27 · WorldCat recall by form and language; the blind-spot correction redone (#1243)
<!-- PRIOR ART: scripts/eval/experiments/2026-11-27-worldcat-blind-spot-wave2-1217.md and scripts/analysis/translation-gap-paper-954/worldcat-pooled-summary.mjs (the same 1,200 negatives and 110 controls; same counting rules; its correction pools the recall, which this note replaces in the paper and leaves in place as a record). -->

Part of Paper C (#954). Measurement only: nothing was written to any store. No new WorldCat fetch, no model judging: the verdicts are those of #954 and #1217. One Sonnet call (subscription) labelled the controls blind.

**Why.** The v1.5 correction divides the five hidden finds by WorldCat's recall over all 110 known translations (72.7%). But a catalogue describes a book by its own title, and four of the five finds are translations printed inside another book: the 1695 French tariff inside the English edition of the edict, the Munebrega relation inside *The Theater of Iaponia's Constancy*, one Savonarola sermon in a modern selection, Deshoulières poems in an anthology. If WorldCat finds that form less often, the pooled recall overstates its recall on what is hidden. Separately, v1.5 weighted the rate by language (Latin is 39% of the frame) but not the recall, and Latin's recall is the lowest.

**What ran.** For each of the 110 controls, the panels' citation of the known English translation (sample-785 `first_english`; for the 29 Latin controls the `prior` fields of the gap-validation verdict files) was labelled S, a publication of its own, or C, printed inside another work (compilation, collected works, documents volume, periodical, study of the author, polyglot, CD booklet); U where no citation was recorded (FR548, IT957). Labeler A (the session, Opus) saw WorldCat's verdicts while labelling; labeler B (a Sonnet agent) labelled from `controls-blind.json`, which holds the citations and no verdicts. They agreed on 106 of 110 (kappa 0.91). The four splits were adjudicated, with reasons in `forms.json`: G369, SP241 and SP284 C (the English is part of a book with another title), and G501 S (B doubts the citation is this work; the panel's two verdicts say it is). The five finds were labelled from `finds-origin.json`'s evidence.

`worldcat-recall-by-form.py` then divides each find by the recall of its own cell (form × Latin or vernacular), weights by the frame's language shares, and gets the interval from 200,000 draws over Jeffreys posteriors: each language's rate, the form share among finds (pooled, five finds), and each recall cell. Data: `scripts/analysis/eval-data/translation-gap-paper-954/worldcat-recall-by-form/` (`forms.json`, `controls-blind.json`, `summary.json`, `tables.md`).

**Result** (from `tables.md`).

| recall | found |
|---|---|
| all | 80 of 110, 72.7% [63.7–80.2] |
| own publication (S) | 63 of 77, 81.8% [71.8–88.8] |
| inside another work (C) | 15 of 31, 48.4% [32.0–65.2] |
| Latin, S / C | 11 of 15 / 5 of 14 |
| vernaculars, S / C | 52 of 62 / 10 of 17 |

| correction | point | 95% upper |
|---|---|---|
| A. pooled recall (v1.5; closed form gave 1.43%) | 0.37% | 1.42% |
| B. by language group | 0.34% | 1.55% |
| C. by form | 0.52% | 2.10% |
| D. by form and language group (paper v1.6) | 0.43% | 2.23% |

The form matters more than the language: the finds are in vernaculars, whose recall is higher than Latin's, so B alone lowers the point; Latin's low recall raises only the bound, through its zero finds. Sensitivities on D: blind labels 2.32%; complete or substantial finds only 1.85%; every uncertain verdict counted as a find printed inside another work 5.52%.

**Limits.** D assumes that within a form and language group WorldCat finds a hidden translation as often as a known one. The known C translations are those the web searches had found, so hidden ones may be harder still: D is not a ceiling. The form share among hidden translations rests on five finds. Labeler A was not blind. The Monte Carlo medians (0.84% for D) sit well above the plug-in points because the Jeffreys prior gives each zero-find language half a pseudo-find; the paper reports the plug-in point and the 97.5th percentile.

**What carries over.** A recall measured on known positives is only the recall for hidden positives of the same kind. Where the hidden ones differ in a way that bears on how the instrument finds things (here, catalogued under another title), stratify the recall by that and weight each find by its own stratum.
