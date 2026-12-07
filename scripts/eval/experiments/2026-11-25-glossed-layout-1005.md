---
stage: ocr
measure: judged
languages: [la]
scripts: [Latn]
canons: []
n_books: 20
n_pages: 20
verdict: "On 20 glossed Latin leaves (1476-1520s, one per book, chosen by eye), a blind Opus judge accepted Opus with the candidate glossed prompt on 19/20 (wrong text on 4/20 pages, 2.4 severity-weighted defects per 1,000 words). Opus with the live prompt scored 17/20 (10/20, 3.6). agy 3.8 Flash-low scored 7/20 with the live prompt (18/20, 14.5) and 6/20 with the candidate (17/20, 19.1). The stored reads scored 2/20 (18/20, 15.6). Main text dropped (part or none): stored 6/20, agy live 0/20, agy candidate 2/20, Opus 0/20 both prompts. The candidate's tag and zones came out right on 20/20 for both readers. Two stored reads were another leaf's text (e-rara one-row text offset): contained."
status: informational
decision: "No route flipped and no live prompt changed. The candidate prompt is committed as a file for the next test. The evidence points the sub-cell 'Latin print to 1520, glossed' at Opus with the candidate prompt: by the hard floor's letter all three agy and live-Opus arms are blocked (1 invented page in 20 each), and E has none. It is not a bound cell, so nothing in rules.json changed (#1005). Two pages contained (books held, English withheld) under the e-rara repair #484."
feeds: [route, prompt]
supersedes: []
superseded_by: null
issue: [1005, 1004]
router_evidence: "none — a 20-leaf pilot drawn by eye from a title list (glossed leaves only), not a random draw of a router cell; rules.json has no glossed sub-cell to attach rows to, and the brief forbids editing router files"
defect_rates: "none — a pilot with simple-ratio rates (misleads + 3 x wrong_text per 1,000 words, scripts/eval/glossed-layout-1005/tables.mjs), not defect-rate.py's gamma-Poisson score; accept/wrong-text k/n in scripts/eval/route-judge-6740/results/glossed-layout-1005/paired-score.json"
---
PRIOR ART: 2026-11-22-talmud-print-zoned-736 (the recipe copied here: a zoned Opus read of a page whose main text is
framed by commentaries, judged per zone, 20/20 against 0/20 for the production read, on Hebrew print). #1004 (one
Speculum judiciale leaf, 69dbc9ca p5, where every reader lost or garbled the main text and expanded abbreviations into
names). Neither tests Latin glossed print across books, or tests agy against Opus with a glossed prompt.

## 2026-11-25 · Glossed early books: does a layout tag and a zoned read fix them, and which reader should take them (#1005)

**Why.** On a glossed leaf (Decretals, Digest, Gratian, a Bible with the Gloss), the main text is set in larger type
and framed by a commentary in smaller type. On #1004 the readers dropped the main text, ran the gloss into it, and
expanded abbreviations into names the page does not print. A reader citing a decretal needs the decretal.

**Leaves (20, 20 books).** The seed was 544 visible books dated 1600 or earlier whose titles match the #1005
pattern (`cum glossa`, `Decret*`, `Digest*`, `Institut*`, `Biblia … glossa`, `cum commento`, …). 140 Latin print books
dated 1450-1520 were drawn, shuffled with seed 1005. I opened leaves by eye on contact sheets: **86 books opened, 28
glossed, 58 not glossed** (about 8 of the 58 set text and commentary one after the other, not framed, e.g. *Secreta
mulierum cum commento*, *Textus sacramentorum*). One confirmed leaf per book was kept, 1476-1520s, all Latin print.
Book 69dbc9ca p5 was excluded (already used on #1004). In 18 of the 24 glossed BSB/e-rara law books only the first ~40
pages are OCR'd, so leaves were picked inside that range. Page ids, images and stored models:
`scripts/eval/glossed-layout-1005/leaves.json` (20 test + 3 dev). The image-set gate (v3#466) flags 4 test books (one
leaf off; images there match the stored text); B and C read them with `--no-image-set-gate`.

**Arms.**
| arm | reader | prompt |
|---|---|---|
| A | stored read as served (13 agy gemini-3.8-flash-low, 6 gemini-3.1-flash-lite, 1 gemini-3-flash) | as stored |
| B | agy gemini-3.8-flash-low (`cli-ocr.mjs read`) | live Standard OCR 19.3 |
| C | agy gemini-3.8-flash-low | candidate |
| D | Opus 5.5 via `claude -p` (`claude-ocr.mjs`, one page a call) | live |
| E | Opus 5.5 via `claude -p` (`claude-ocr.mjs --prompt-file`) | candidate |

The candidate (`scripts/eval/glossed-layout-1005/candidate-ocr-prompt.md`, md5 88c4987c169026ba2b73c6e268c02448) is the
live prompt plus four things: a `<layout>glossed</layout>` tag, the main text first and untagged with both columns, the
commentary inside `<commentary>` (`<margin>` stays for true marginal notes), and one abbreviation rule: never expand an
abbreviation into a personal name or a number the page does not print in full. It was tried on 3 dev leaves outside
the 20 and then frozen. Dev v1: agy copied a main-text column into `<commentary>` (O4), so a line was added: "main text
written ONCE; a note gives only its lemma". Dev v2: duplication gone. On the Postilla leaf agy gave a Gemini
recitation block instead of text; the Opus dev reads were clean.

**Judge.** Opus 5.5 against the page image, one leaf per call, blind and shuffled
(`scripts/eval/glossed-layout-1005/judge-glossed.mjs`). There were 110 calls: 100 items, 5 wrong-page controls (one per
arm) and 5 same-arm repeats. paired-arm-judge `check` passed R1-R5 before and after judging. There were no pairwise
calls, so the both-orders rule did not arise. Files: `scripts/eval/route-judge-6740/results/glossed-layout-1005/`.

### Results

| arm | accept | by-book 95% | wrong-text pages | main text all / part / none | commentary all / part / none | zones right | invented words (pages) | wrong numbers (pages) | misleads | wrong text | sev. per 1k words | list $ / page |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A stored | 2/20 | 0-0.25 | 18/20 | 14 / 3 / 3 | 13 / 5 / 2 | — | 2,161 (19)¹ | 49 (15) | 71 | 76 | 15.6 | 0 (paid) |
| B agy, live | 7/20 | 0.15-0.55 | 18/20 | 20 / 0 / 0 | 17 / 3 / 0 | — | 293 (19) | 41 (11) | 54 | 87 | 14.5 | 0.035 |
| C agy, candidate | 6/20 | 0.10-0.50 | 17/20 | 18 / 2 / 0 | 17 / 2 / 1² | 20/20 | 318 (19) | 60 (12) | 66 | 101 | 19.1 | 0.022 |
| D Opus, live | 17/20 | 0.70-1.00 | 10/20 | 20 / 0 / 0 | 20 / 0 / 0 | — | 56 (13) | 20 (10) | 28 | 18 | 3.6 | 0.178 |
| E Opus, candidate | **19/20** | 0.85-1.00 | **4/20** | 20 / 0 / 0 | 20 / 0 / 0 | 20/20 | **27 (10)** | **12 (8)** | 24 | 10 | **2.4** | 0.176 |

Severity-weighted = (misleads + 3 × wrong text) / words × 1,000, the routing rule's weight. About 1,100 words a page.
"Invented" is the judge's count of words not on the page. Most are garbled misreadings (O6), not fluent invention.
Cost is the list-price equivalent: Opus is `list_cost_usd` from claude-ocr's call log; agy is token usage priced at
gemini-3.8-flash list, with cache reads at the input rate as an upper bound. Both run on subscriptions, so the marginal
cost is $0. ¹ 1,800 of A's 2,161 come from the two wrong-leaf pages below (900 each); the other 18 pages total 361.
² The Novellae leaf in C was metadata only (cli-chatter: "refusal or summary"). The lane would not have written it.
It was judged as is.

- **Hard-floor classes** (O1, O2, I1, I2, I6, T14; `rules.json` `hard_floor`): A 4/20 pages (3 O1, 3 I1), B 1/20, C 1/20,
  D 1/20 (a word completed past the page's last line), **E 0/20**. At `rate` 0.02, `p` 0.9, `min_pages` 1, one page in 20
  is enough to block a route.
- **Paired against B** (paired-arm.mjs): E better on 17/20, worse 0, accept +12/−0. D better 15/20, worse 0. C better
  2/20, worse 4/20. A worse 12/20.
- **Controls:** all 5 wrong-page controls rejected (fidelity 1). **Noise floor:** the 5 repeats flipped accept 0/5. On a
  repeat the invented counts moved by at most 2.

### Three leaves

1. **[Decretalium compilatio cum glossa, 1499, p24](https://sourcelibrary.org/book/69b648e218b87551bfc591dd/page/69b648e218b87551bfc591f5)**
   is the main text dropped. The stored agy read kept the Gloss and lost the decretal *Mandamus quatenus* … *Nos
   attendentes quod laicis*, both chapter rubrics (*Capitulum x*, *xi*) and four of the numbers (xxij.q.ij. read
   as xj; iiij canons as uij). A fresh agy read with the live prompt (B) has the main text and is accepted, and so are
   D and E. E's one slip is *dilectus.j.* read as *ij*.
2. **[Decretales cum glossa, 1482, p300](https://sourcelibrary.org/book/69b631d81c1c21a37380b2b9/page/69b631d81c1c21a37380b3e5)**
   is where the candidate prompt helped Opus. D (live) put *bone fidei* into the decretal where the page prints
   *honeste*, and twice expanded *de ꝯcess. pben.* into the wrong title (*de prescriptionibus*): rejected, 15 invented
   words. E (candidate) kept the printed forms: accepted, 4.
3. **[Institutiones cum glossa Accursii, 1476, p120](https://sourcelibrary.org/book/69b631401c1c21a373805f27/page/69b631401c1c21a373805f9f)**
   is another leaf's text. The image opens *b Simili mō … c Consanguinitatis* and *masculini generis siue fe. sint*,
   which is row 121's stored text. Row 120 holds the previous leaf (*b Suos esse … c Ceterum*). The same holds for
   [Novellae p70](https://sourcelibrary.org/book/69b631671c1c21a373807130/page/69b631681c1c21a373807176). In both books
   the images pass the image-set gate as aligned (5/5 against e-rara), so the TEXT sits one row behind. Neither book is
   in #483's 169. Contained under `containment-on-finding.md`: both books held (`text-shift-erara-5803`, release
   when #484 repairs them), and the English withheld on the two confirmed pages (`withhold-stale-translations.mjs
   --by-eye-pages`). The rest of each book is probably shifted too (187 and 212 pages carry English) and was not
   checked: that belongs to #484.

### Answers

**(1) Does the tag and zoned read stop the main text being dropped?** Not on its own. Today's live prompt already
does that. Main-text drops are a property of the stored reads (6/20 part or none: 2 wrong-leaf, 4 real drops on older
Flash-Lite and flash-low reads). A fresh agy read with the live prompt dropped none (0/20), and the candidate prompt on
agy dropped part of it on 2/20. On agy the candidate was worse overall: wrong text 5.2 against 4.0 per 1,000 words,
and 60 against 41 wrong numbers. The commentary zone did what it was meant to do: 20/20 zones right on both readers,
and no gloss inside the main text. On Opus the candidate was better on every count: accept 19 vs 17, wrong-text pages
4 vs 10, invented words 27 vs 56, wrong numbers 12 vs 20. The abbreviation rule is the likely cause (leaf 2), but with
n=20 the difference from D is within noise.

**(2) Which route for "Latin print to 1520, glossed or abbreviation load ≥ 100"?** The evidence says **Opus with the
candidate prompt (E)**. Under the routing rule, agy is the default and Opus runs only where every agy route fails the
hard floor. Here both agy arms do: one invented page each in 20, which the floor's letter blocks. Their misreading
load is also far over the bar (14.5 and 19.1 severity-weighted per 1,000 words against E's 2.4). E is the only arm
with no hard-floor page. Limits: only the "glossed" half of the cell was tested (no leaf was chosen for abbreviation
load ≥ 100 alone); the leaves were chosen by eye from a title list, not drawn at random from a bound cell; one judge
family. No glossed sub-cell exists in `rules.json`, and the brief forbids editing router files, so no evidence rows were
added there. The next step is a random draw from the cell once it is defined, scored by `defect-rate.py`. List cost is
about $0.18 a page for E against $0.02-0.04 for agy.

**(3) Can stored text plus the new tag find glossed books by query, and what would an image screen cost?** Not from
stored text. No stored page carries `<layout>glossed</layout>` (0/20; the live prompt has no such tag). The best
stored-text proxy found 8 of the 20 confirmed glossed leaves: `<meta>` mentioning gloss or commentary, or 5+ `<margin>`
blocks. Its precision was not measured. The tag itself is reliable on new reads (20/20 on both readers), so books
re-read with the candidate prompt would become findable by query. An image screen of the rest:
- title list: 544 books, 33% glossed by eye (28/86), so about 180 glossed books. At 2 leaves a book that is 1,088 leaf
  looks: 1,088 one-page calls, or ~136 calls at 8 leaves a contact sheet (the sheets used here; batch accuracy not
  tested against one leaf a call).
- the whole period: 3,441 visible Latin books dated ≤ 1520 (848K pages). At 2 leaves a book that is ~6,900 one-page
  calls, or ~860 sheet calls. A title names the gloss only when the cataloguer wrote it in, so the title list
  is a floor, not the population.

### Replicated?

No. One judge family (Opus), 20 leaves, no held-out draw. The noise floor is 0/5 flips on accept.

### Out of scope

The page text is unchanged: no candidate read was written (route `none`). No live prompt changed. No router file
changed. Re-reading the two contained pages is #484's job.
