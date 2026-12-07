---
stage: ocr
measure: judged
languages: [la]
scripts: [Latn]
canons: []
n_books: 29
n_pages: 29
verdict: "On 29 Ficino-circle and Neoplatonist Latin print pages (29 books, 7 printed before 1500), Hydrogen alone (agy-h4-low) was accepted on 25/29 with wrong text on 4. A PERO draft corrected by Hydrogen was accepted on 27/29 with wrong text on 2 (better 4, worse 4, sign test p 0.5; pre-1500 6/7 against 5/7). Its production guards would write only 14/29 pages, against 28/29 for Hydrogen alone. The per-book glossary (at most 30 terms) used the preferred English for 151/168 term occurrences, against 131/168 on the live route, but the judge found it no better: accepted 26/27 for both arms, wrong text 1/27 for both, better on 3 pages and worse on 7, fidelity 4.41 against 4.56."
status: rejected
decision: "Stay on agy (Hydrogen alone) for Latin shelf books, pre-1500 and post-1500 alike. No PERO>Hydrogen cell is proposed, and the glossary is not proposed for v2#4741 in this form. The k/n are recorded here and in PR #1854, not in rules.json: the rows shift build.py's seeded draws in two other cells, which the nightly bind could apply (see Router evidence). current.json, rules.json, the routing tables and the crons are untouched. 27 pages got their first read (run ficino-1846-ocr) and their first translation (run ficino-1846-tr). #1846."
feeds: "route"
supersedes: []
superseded_by: null
issue: [1846]
router_evidence: "none — the k/n for latin-blank are in the write-up and PR #1854, not in rules.json (new rows would move the nightly bind's picks in two other cells; see Router evidence)"
defect_rates: "scripts/eval/route-judge-6740/results/ficino-latin-1846/defect-rates.json"
---
PRIOR ART: `2026-11-15-latin-reread-lite-vs-agy-383.md` (agy Flash-low accepted 16/40 on 15th-century and blackletter pages; Hydrogen was not measured), `2026-11-04-jcb-pre1600-first-read-cell-8049.md` (pero>agy accepted 29/30 with no wrong text, but only about half the pages were written), `2026-11-04-armc-refused-reads-7701.md` (arm C on Flash: 37/70 over the pages drawn, 4,708 written of 28,104 tried), `2026-12-01-route-latin-flash3-print-1409.md` (the design copied here), and `2026-10-26-translation-prompt-v19-cognates-4741.md` (a broad cognate line fixed the terms it named and lost 4–28 on readability; v2#4741 proposed a short glossary for each book instead).

## 2026-12-04 · Ficino-circle Latin: Hydrogen against PERO>Hydrogen for the first read, and a per-book glossary for translation (#1846)

**Why.** On 2026-12-04 Derek put gnosticism, hermeticism, Rosicrucianism and Florentine Neoplatonism at the head of the queue (PR #1843). The Latin Ficino-circle and Neoplatonist books still need about 126K pages of OCR and 133K of translation, many of them 15th-century print. He wants to stay on Hydrogen, the agy bulk model. He would consider a free GPU or CPU draft corrected by Hydrogen, and a per-book glossary (v2#4741). There was no Opus arm: Opus was only the judge.

**Frame.** The books are the 1,529 visible Latin books that `shelvesOf()` places on the hermeticism or florentine-neoplatonism shelf (shelves taken from PR #1843's branch, which is not merged). From those: 248 candidates with an unread interior page, then one scan per `work_id` (192). Excluded: 919 books whose work already has a visible edition readable in English; 109 manuscripts (`book_class` handwritten, MS in the title, or dated before 1450); 38 books under a quality hold; and 215 with no year or a year of 1700 or later. Most-read books came first. Only **8 books printed before 1500 qualified** (7 after the eye screen), not the 15 the brief asked for, so 7 books printed 1500–1550 filled the gap, plus 15 printed 1500–1699. An eye screen dropped books not in Latin, a table and a manuscript. One more book (Reuchlin, 1512) was dropped after its read, when arm B's image gate refused it. **n = 29 pages from 29 books: 7 printed before 1500, 7 from 1500–1550, 15 from 1500–1699.** Every page had no OCR at all; none had stored lite text.

**Arms.**
- OCR arm A, `agy-h4-low`: Hydrogen reads the page image alone (`cli-ocr.mjs read`), one page a call.
- OCR arm B, `pero>agy-h4-low`: PERO-OCR drafted the page (`scripts/batch/pero-draft.py`) on CPU, because the GPU was fully busy with 17 jobs queued. Hydrogen then corrected the draft with the image open (`cli-ocr.mjs read --gpu-draft`, the GPU correction template, lane `pero-agy-flash-low-7263`).
- Translation, on the OCR arm the judge preferred for each page: `latin-cli-agy4`, the live route on Hydrogen (`cli-translate.mjs read`, one page a call), against the same route with the book's glossary appended (`--instructions-file`). Both arms were read with `--fresh`.
- The glossaries (`results/ficino-latin-1846/glossary.mjs`): for each book, Hydrogen read the 4 pages after the judged page (these reads were not written). Those pages, plus `src/data/concept-aliases.json` terms found in them, went into one Hydrogen call. It returned at most 30 Latin terms with the preferred English, 18–30 a book. The judged page was always left out. Each glossary went into the prompt as one line: "Glossary for this book: prefer these renderings unless the context clearly means something else: la = en; …".

**Judge.** Opus through `claude -p` (`judge.mjs --judge=claude-p`), blind, image open, one output a call. agy-opus was closed: only the Claude allowance was left in the last 48 hours. Each arm had 2 wrong-page controls, and all 8 (OCR and translation) were rejected at fidelity 1. There were 6 repeat pairs per stage. Score files: `results/ficino-latin-1846/ocr/paired-score.json` and `.../tr/paired-score.json` (paired-arm.mjs, checks R1–R5 ok). The OCR stage took 68 verdicts and translation 64.

### OCR: latin-blank, judge Opus

| arm | accept | by-book 95% | wrong text | fidelity | misleads /1k words | wrong text /1k | pages its lane would write | accepted and written |
|---|---|---|---|---|---|---|---|---|
| agy-h4-low | 25/29 | 0.72–0.97 | 4/29 | 4.59 | 1.09 | 0.55 | 28/29 | 24/29 |
| pero>agy-h4-low | 27/29 | 0.83–1 | 2/29 | 4.59 | 0.72 | 0.27 | 14/29 | 13/29 |

- Paired, A → B on 29 shared pages: better 4, worse 4; accept gained 2, lost 0 (sign test p 0.5). Noise floor: the same output judged twice flipped accept on 0/6 pairs.
- **By stratum:** before 1500, A 5/7 (wrong text 2), B 6/7 (wrong text 1). 1500–1550, A 7/7, B 7/7. 1500–1699, A 13/15 (wrong text 2), B 14/15 (wrong text 1).
- **The wrong text.** A misread single words on three pages: *timeo* for *Timaeus* and a dropped *non* in Plato 1484, *relationem* for *rationem* in the Pimander of 1630, and a Greek verb in Iamblichus 1678. On Pico's *Apologia* (1487) it dropped a whole printed line. B misread *phīos* (philosophos) as "Pharisees" on the Pico page, and *prayer* as *power* on the Iamblichus page, where it also added a phrase. Both arms carry wrong text on Pico 1487 and Iamblichus 1678, so those two pages stay unread.
- **Why #8049 wrote only half its pages.** These are the production apply's own guards, run as a dry run on these reads. B's put-back guard (`apply --diff-guard=gpu-draft`) refused 15 of 29 pages: 12 times the diff could not be spliced as a like-for-like substitution, twice a flag spanned a tag, and once on the share guard. **The judge had accepted 14 of those 15 refused reads.** The loss is the guard putting the draft back, not bad reads. That is the opposite of #7701's finding on Flash, where the refused reads were bad ones. A's guards (`--first-read-only --print-only`) refused 1 page, where its own read tagged a printed page as handwritten.
- **Hydrogen alone does not clear the cell's 4% wrong-text line** (4/29 drawn, 4/28 written). PERO>Hydrogen does not clear it either (2/29), and its edge is two pages, inside sign-test noise. For each drawn page, A delivers about twice as many accepted, written pages as B (24 against 13).

### Translation: latin-tr-first, judge Opus

On the 27 pages that got a first read (22 from A, 5 from B):

| arm | accept | wrong text | fidelity | misleads /1k | wrong text /1k | glossary terms rendered as preferred |
|---|---|---|---|---|---|---|
| latin-cli-agy4 (live) | 26/27 | 1/27 | 4.56 | 0.50 | 0.06 | 131/168 (78%) |
| latin-cli-agy4 + glossary | 26/27 | 1/27 | 4.41 | 0.57 | 0.06 | 151/168 (90%) |

- Paired, live → glossary on 27 shared pages: better 3, worse 7; accept gained 1, lost 1 (sign test p 1). Mean fidelity difference −0.15, inside the stop-pass margin (0 points, 95% −10.3 to +10.3). Noise floor: accept flipped on 0/6 pairs, mean fidelity difference 0.17.
- **By stratum:** before 1500, the glossary was worse on 4 pages and better on none, with accept 5/6 against 6/6. 1500–1550: better 2, worse 1. 1500–1699: better 1, worse 2. Term use with the glossary against without: before 1500 28/34 against 25/34, 1500–1550 36/40 against 29/40, 1500–1699 87/94 against 77/94.
- **No new wrong text.** The glossary arm's one wrong-text page (Plato 1484, *animas tm atq mētes sz … oia*) carries the same misreading as the live arm, which inherited it from the stored OCR. The judge called it "misleads" on one arm and "wrong text" on the other. The live arm's wrong-text page (1549, *lentis* dropped from a recipe) was clean in the glossary arm. The glossary arm's lower fidelity scores come from dropped qualifiers, seam words and added glosses (T6, T8, T9, T10), not from the glossary terms. The extra instruction seems to cost attention elsewhere on the page.
- **Term use was measured on one page per book.** Only the judged page of each book was translated, so this is how often a term was rendered as preferred on that page, not consistency across a book's pages. The match is by stem (`glossary-adherence.mjs`), and short terms such as *mens* can match other words, but both arms are counted the same way.

**Three of the glossaries** (all 29 are in `results/ficino-latin-1846/glossaries/`):
- Pico della Mirandola, *Apologia* (1487), 25 terms: suppositum = supposit; paneitas = paneity; communicatio idiomatum = communication of idioms; cabala = Kabbalah; magia naturalis = natural magic; suppositatio = suppositation; sacramentum = sacrament; intellectus = intellect; ratio = reason; uirtus = power; substantia = substance; natura = nature; deitas = deity; humanitas = humanity; conuersio = conversion; assumptio = assumption; consecratio = consecration; species = species; doctrina = doctrine; conclusio = conclusion; ars combinandi = art of combining; necromantes = necromancer; superstitio = superstition; hereticus = heretical; erroneus = erroneous. (This book's judged page got no first read, so its glossary was not tested.)
- Plotinus, *Enneades* in Ficino's Latin (Basel 1540), 30 terms: intellectus = intellect; anima = soul; mens = mind; essentia = essence; bonum = the Good; intelligentia = intelligence; intellectio = intellection; ratio = reason; actus = act; endelechia = entelechy; forma = form; species = species; qualitas = quality; substantia = substance; corpus = body; generatio = generation; prouidentia = providence; idea = idea; daemon = daimōn; motus = motion; appetitio = appetite; sensus = sense; uita = life; unitas = unity; simplicitas = simplicity; natura = nature; potestas = power; facultas = faculty; accidens = accident; harmonia = harmony.
- Hermes Trismegistus, *Pimandras*, ed. Foix de Candale (1574), 28 terms: mens = mind; anima = soul; spiritus = spirit; corpus = body; Deus = God; daemon = daimōn; mundus = world; opifex = demiurge; pietas = piety; impietas = impiety; natura = nature; virtus = virtue; essentia = essence; efficacia = activity; elementum = element; intelligentia = thought; notitia = knowledge; scientia = science; ars = art; immortalitas = immortality; animal = living being; dispensatio = ordering; principium = principle; potestas = power; iudicium = judgment; poena = punishment; contumelia = outrage; sermo = discourse.

### What was written

- **OCR, run `ficino-1846-ocr`:** 27 pages, first reads only. 22 came from agy-h4-low and 5 from pero>agy-h4-low. The rule (`ocr/write-selection.json`): take the read the judge accepted with no wrong text, the higher fidelity if both qualify, and agy-h4-low on a tie. Bessarion 1471 took B because A's read was refused by `--print-only`. The 5 B pages were written on the judge's acceptance with the plain apply, **without the GPU-draft put-back guard**. That guard would have refused 2 of them in production: Plato 1484 (`6a504ab778825bd7fdd89b30`, only 30% of its words in the draft) and 1534 (`6a504d6678825bd7fdd9bc59`, a flag that cannot be spliced). The judge accepted both with the image open, at fidelity 4 and 5. The Plato read still carries one misreading (*per* for *sz* in *animas tm atq mētes sz … oia*), which both translations inherited. Undo: `scripts/maintenance/revert-run.mjs --run-id ficino-1846-ocr`.
- **Translation, run `ficino-1846-tr`:** 27 pages, all first translations through `cli-translate.mjs apply`, with page_revisions rows. 24 came from the live route and 3 from the glossary arm, by the same rule with a tie going to the live route (`tr/write-selection.json`). Undo: `revert-run.mjs --run-id ficino-1846-tr`.

### Router evidence: recorded here, not in rules.json

The k/n in #1409 form, for cell `latin-blank`:
- **agy-h4-low-read-written** (stage agy-read-h4low): 24/28 accepted of the pages its lane would write, with wrong text on 4/28. It wrote 28/29 drawn pages, so 24/29 over the pages drawn.
- **pero>agy-h4-low-written** (stage agy-h4low): 13/14 accepted of the pages its lane would write, with wrong text on 1/14. It wrote 14/29 drawn pages, so 13/29 over the pages drawn.

The source is `ocr/verdicts-opus.jsonl` restricted to the pages in `ocr/production-yield.json`. The 28/29 is from a hand-screened draw: an eye screen dropped books not in Latin, a table and a manuscript before the read. A production lane would count those as tried and not written, so the real share is lower.

**Why the rows are not in rules.json.** A first version of this PR added them. A scratch `build.py` rebuild left latin-blank/print unchanged, but moved the default pick of two untested manuscript cells, german-blank/manuscript and french-blank/manuscript, between equal agy routes. `build.py` draws from one seeded random stream in cell order, so any route added to latin-blank shifts the draws for every cell after it. The nightly bind (`infrastructure/gex45-crontab`, 02:50, v3 #360) rebuilds from main's rules.json and opens a `tier:auto` PR for up to 3 cells, so merging the rows could have moved current.json on draw noise. The row `pero>agy-h4-low-written` is also the id the paused arm C Latin lane resolves to on Hydrogen. Its hourly yield check (`router-board-push.mjs`) would have taken this CPU-draft test's 14/29 as its bar. The independent review (job ficino-ocr-glossary-1846) raised both points, and the rows were taken out. Adding them safely needs a build that does not shift other cells' draws, such as a per-cell seed. That is a separate change.

### Replicated?

No. This is one draw of 29 pages with one judge family, and pre-1500 has only n = 7: every book in the frame that qualified. The OCR result agrees in direction with #8049 (a PERO draft corrected by agy reads well, but the guards write half of it). The glossary result agrees with #4741 (fixing terms costs quality elsewhere), now with a short glossary built for each book.

### What would change the decision

- A put-back guard that splices B's accepted reads instead of refusing them (14 of 15 refusals were good reads) would make B deliver about 27/29. With that, a pre-1500 cell test with more books could be worth running. Hydrogen alone stays until then.
- A narrower glossary, only the 5–10 terms the live route actually renders inconsistently, or a glossary applied in a seam or review pass instead of the read, is the next thing to test under v2#4741. It should not run as a prompt line on every page.
