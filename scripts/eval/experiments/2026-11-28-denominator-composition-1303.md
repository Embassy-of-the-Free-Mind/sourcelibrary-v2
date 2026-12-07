---
stage: metadata
measure: [judged, agreement]
languages: [de, fr, it, es, nl, la]
scripts: [Latn]
canons: []
n_books: 8259
n_pages: null
verdict: "Translations into the language are 4-18% of each frame sample (Latin 4.2%, Dutch 17.9%) and ephemera 39-64% (Latin 39.2%, German 63.8%). Over originals the N shares barely move; over original non-ephemeral works every share roughly doubles, German's most: French over German falls from 3.4x to 2.8x and Dutch passes Latin inside both intervals. Final tags vs a blind Opus check: 0-6% wrong on translation, 2-10% on ephemera."
status: informational
feeds: figure
decision: "No write to any store. Paper C §4.4 gains a paragraph and table on denominator composition; the headline keeps the full denominator (PR #1307)."
superseded_by: null
issue: [1303, 954]
---
## 2026-11-28 · Are the six languages' N-share denominators comparable? Translations into each language and ephemera in each frame sample (#1303)

<!-- PRIOR ART: scripts/analysis/translation-gap-paper-954/combined-n.py (the headline this re-divides) and split-factor-783.py (the m/k works factor reused). -->

**Question.** Paper C divides each language's N (works composed in the language and published in English) by every
work printed in it. Two parts of a frame can never or rarely count as N: translations INTO the language, and ephemera.
How big is each part per language, and does the cross-language comparison move when they are left out?

**Data.** Every sampled work of the headline frames: the #783 vernacular n=1,000 per language (newspaper issues out,
as in the paper: 686 German, 851 French, 1,000 Italian, 1,000 Spanish, 722 Dutch) and the #832 Latin 2,000 (1,918
well-posed clusters). Replications that do not enter the headline: the June Latin 1,000 (T/G weighted) and the #832
vernacular supplement (1,000). Each work's USTC editions (title, imprint, type, format, pagination, signatures, classes,
languages) read from Supabase `ustc_editions` by the sample's USTC numbers (`census-dataset-882/`): 12,787 editions, all
found; format on 90% and pagination on 79% of the editions of non-newspaper works. N verdicts are the headline's:
`translation-share-positives-783.jsonl` origin N (#783) and the #832 Latin unit rule (`latin-share-reconcile.py --t832`);
none was re-judged.

**Method.** Two first passes with different wording and one JSON schema (translation_into yes/no/unclear + source
language; ephemeral yes/no + kind), 25 works a call; a Sonnet tie-break on the 694 works where the passes disagreed on
either tag; an Opus check of 50 works per language from the headline frames, blind to the other tags. The brief named
gemini-3.8-flash-low through agy for the first passes. On 2026-11-28 the agy pools were spent for the week (default
0.1% left, the other two 7–9% and needed by the OCR lanes until the 2026-12-03 reset), so both passes ran on Claude
Haiku through `claude -p` (subscription). The pipeline is otherwise as briefed; `denominator-tag.mjs --pass flash-a|b`
reruns it on Flash when the pools allow. No paid API, nothing written to production.

**Agreement and accuracy.** Pass A vs pass B agreed on translation_into for 90% (Dutch) to 97% (Spanish, Latin) of
works and on ephemeral for 91% (Spanish) to 97%. Against Opus, the final tags erred on translation_into for 0/47
Dutch, 2/47 French, 3/49 German, 1/49 Italian, 1/49 Spanish, 1/50 Latin (0–6%), and on ephemeral for 1/50, 3/50, 3/50,
2/50, 5/50, 2/50 (2–10%). Errors on translation_into lean to missing a translation (German: model 10% vs Opus 14% of
the 50). Recall on the 163 #783 positives of origin V or E, whose edition is itself a translation into the language:
141 tagged yes (87%). Translation shares below are therefore a little low.

**Composition** (headline frames; share of sampled works, Wilson 95%):

| Language | n | translations into | ephemeral | N share headline | over originals | over original non-ephemeral |
|---|---|---|---|---|---|---|
| german | 686 | 6.9% [5.2–9.0] | 63.8% [60.2–67.4] | 0.67% | 0.71% [0.18–1.71] | 1.65% [0.26–4.76] |
| french | 851 | 11.4% [9.4–13.7] | 44.1% [40.8–47.4] | 2.28% | 2.52% [1.54–3.63] | 4.59% [2.68–6.90] |
| italian | 1000 | 7.8% [6.3–9.6] | 41.2% [38.2–44.3] | 0.93% | 0.99% [0.45–1.64] | 1.94% [0.87–3.26] |
| spanish | 1000 | 5.0% [3.8–6.5] | 44.4% [41.3–47.5] | 0.56% | 0.58% [0.25–1.04] | 0.88% [0.33–1.74] |
| dutch | 722 | 17.9% [15.2–20.8] | 56.0% [52.3–59.5] | 1.26% | 1.48% [0.63–2.88] | 3.27% [1.19–6.82] |
| latin | 1918 | 4.2% [3.4–5.2] | 39.2% [37.0–41.4] | 1.59% | 1.64% [1.09–2.27] | 3.04% [1.98–4.20] |

The N share columns keep the headline numerator (combined-n.json; Latin from the same #832 sample) and shrink the
denominator by the m/k-weighted share of sampled works that are originals (i) or original and not ephemeral (ii).
Intervals: bootstrap 5,000 over the sampled works, times the headline's own count and split-factor draws for the
vernaculars (seed 1303). Unclear translation tags count as originals; counting them as translations raises the
translation share most in Dutch (to 23.7%) and French (14.5%).

Ephemera by kind: German mostly funeral sermons (166) and occasional verse (85); French, Italian and Dutch mostly
ordinances and edicts (167, 162, 189); Spanish mostly news and other occasional print and pamphlets under 8 leaves;
Latin mostly theses and disputations (310) and occasional verse (190). Translations into Latin are mostly from Greek
(40 of 80), into Dutch from English (36) and French (32), into the other vernaculars mostly from Latin.

**Replications.** The #832 vernacular supplement: translations into 6.7% German, 9.5% French, 6.4% Italian, 5.2%
Spanish, 14.0% Dutch; ephemeral 61%, 48%, 45%, 46%, 54%. June Latin (T/G weighted): translations 6.6%, ephemeral 37%.

**N positives that are tagged.** Seven of the 127 N positives were tagged translation into (FR010, FR083, FR352,
FR647, SP384, L0622, L0736). Read against the records and the #783 evidence, at least five are tagger errors on works
the verdict chain had settled (Rapin and Caussin wrote in French, Melanchthon's life of Luther is Latin, the *Historia
verdadera del rey don Rodrigo* only claims an Arabic original); FR352 is a French text made from a Latin version of a
French original, L0736 a Latin verse paraphrase of the Psalms. So (i) keeps every N positive. Twelve of the 127 are
tagged ephemeral (GE697, GE736, FR065, FR254, FR496, SP072, SP778, DU523, DU622, DU888, L0536, L0800: four-leaf Luther and
Karlstadt pamphlets, royal edicts, letters of the States General, a broadsheet poem, Pico's *Conclusiones*). Ephemera
do get translated, so (ii) removes them from the numerator too: it measures how much of the lasting book output is in
English, a different question from the headline.

**Conclusion.** Translations into a language are a small part of every frame (4–18%) and leaving them out barely moves
any share. Ephemera are large and unequal (39% Latin to 64% German). Over original non-ephemeral works every share
roughly doubles, German most: the French lead over German falls from 3.4 to 2.8 times (3.55 over originals only), and
Dutch moves just ahead of Latin, well inside both intervals. Spanish stays last and French first. The headline keeps the
full denominator; the paper now says how the comparison changes (§4.4).

Code: `scripts/analysis/translation-gap-paper-954/denominator-composition.py` (build, analyze),
`denominator-tag.mjs` (the passes). Outputs: `scripts/analysis/eval-data/translation-gap-paper-954/denominator-composition/`
(IDs, tags and counts only; titles stay on the box).
