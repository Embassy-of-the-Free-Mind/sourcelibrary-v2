---
stage: metadata
measure: [judged, agreement]
languages: [sa]
scripts: [Deva]
canons: []
n_books: 0
n_pages: 32
verdict: "Go for a 1,000-work Sanskrit sample from Aufrecht's Catalogus Catalogorum, on two conditions. First, the frame is read from page images by Opus, because the Internet Archive OCR has no titles: Aufrecht printed the headwords in Devanagari, and the English OCR dropped or garbled them. Second, the census has no date window, because 1% of works carry a date. Opus counted 1,438 entries on 32 random register pages. That puts the frame at about 41,500 work headwords: 26,800 in Part I, 10,100 in Part II and 4,600 in Part III (each ±20-35%), plus about 11,000 person entries. The overlap between Parts I and II-III is not measured. In Part I, 40% of work entries name an author, 1% carry a date, and 7% are commentaries with their own headword; commentaries listed under a root text add about 10-13 more per page in Parts II-III. Both search models found the English for 20 of 20 famous works. On 20 random register works they called 2 and 3 translated: one is the Aṣṭādhyāyī under another name, one is an informal web translation, and one is unverified. Both flagged most obscure titles as shared by several works."
status: informational
feeds: none
decision: "No write to any store. Recommendation on #1304: go, as a page-cluster sample (200 random register pages read whole by Opus, 5 works drawn per page), with a 100-work pilot first that measures how many Part II-III titles repeat Part I. Expected cost: about 2,450 subscription calls and no paid API. The agy pools stand at 0-9% of their week, so run it after the weekly reset."
superseded_by: null
issue: [1304]
---
## 2026-11-28 · Can Aufrecht's Catalogus Catalogorum be the frame for a Sanskrit translation census? (#1304, part 2)
<!-- PRIOR ART: scripts/analysis/siku-zongmu-frame.py and scripts/analysis/eval-data/siku-census-784/ (the Chinese frame this mirrors; it was parsed from a clean wikitext transcription, which Aufrecht does not have); scripts/analysis/gap-validation-cli-adjudicate.mjs (the two search engines, reused in instrument-check.mjs). -->

Scoping only, for Paper C's question of whether the translation gap holds beyond Europe. Nothing was written to any store. Models ran on subscriptions only: Opus subagents read the page images, agy Gemini 3.8 Flash (low) ran on the `.agy-milo` pool, and Sonnet ran through `claude -p`. The page images are the Internet Archive's own, not our library's.

**Sources.** Every item fetched with HTTP 200:
- `b30094124_0001` (Wellcome) is Part I (1891): 820 leaves, register on leaves 16-784 (769 pages).
- `b30094124_0002` is labelled "Vol. 2, 1891" but holds Part II (1896, leaves 10-245) and Part III (1903, leaves 258-416).
- The DLI copies `in.ernet.dli.2015.56538` (Parts II and III) and `in.ernet.dli.2015.382489` (Part III) are second scans of the same pages.

### 1. The OCR does not carry the titles

Aufrecht printed every headword in **Devanagari** and the description in Roman type ([leaf 100 of Part I](https://archive.org/details/b30094124_0001/page/n100)). The IA text layer is English OCR, so it drops the headwords or turns them into Latin garbage ("di'rM^rTT vedanta. Radh 5."). The OCR alone cannot give a single work title. Titles survive in Roman only where Aufrecht cites them: cross-references ("See Vedāntakalpataru"), the lists of works under an author, and commentaries named "on X". The diacritics in the Roman text are damaged as well (Ś → "Q" or "(,!", ṇ → "n").

**Line-geometry parser** (`scripts/analysis/sanskrit-census-1304/cc-entries.py`). Without titles, the parser can only count entries from where each OCR line starts: the hanging indent, em-dash lines at the margin, and gaps where a whole headword line was dropped. Against Opus's blind count of the same pages:

| | pages | Opus | parser | parser / Opus | pages within ±10% |
|---|---:|---:|---:|---:|---:|
| Part I | 20 | 920 | 1,095 | 1.19 | 6 / 20 (median absolute error 13%) |
| Parts II-III | 12 | 518 | 736 | 1.42 | — |

The parser overcounts. It cannot tell a commentary or variant listed under a headword (indented "C: by X") from a new headword. Part III prints the commentary sign as "C." and so defeats its sign rule. Columns whose Devanagari headwords the OCR read as Latin garbage can pull its indent estimate onto the margin. The two scans of Part III agree with each other: 10,140 and 10,099 entries, median page difference 4. That is consistency, not accuracy. **The parser is not fit to build a frame.** The frame has to come from a vision read of the page images.

### 2. Parse test and frame size (Opus, blind)

The draws were seeded: 20 random register pages of Part I (seed 1304: leaves 21, 70, 287, 300, 318, 330, 335, 382, 422, 482, 491, 617, 630, 644, 649, 712, 738, 741, 745, 754), and 6 pages each of Parts II and III (seed 13042). Opus read each page blind to the parser and listed every entry: work (W) or person (A), commentary, author named, dated. Every entry is in `scripts/analysis/eval-data/sanskrit-census-1304/opus-count-{A,B,C}.jsonl`.

| | register pages | entries / page (sd) | entries | works (W) | persons (A) | commentaries listed under a headword |
|---|---:|---:|---:|---:|---:|---:|
| Part I (1891) | 769 | 46.0 (13.9) | 35,400 (30,700-40,100) | 26,800 (21,400-32,100) | 8,600 (4,900-12,400) | not counted |
| Part II (1896) | 236 | 47.5 (12.0) | 11,200 (8,900-13,500) | 10,100 (7,700-12,600) | 1,100 | 3,000 (1,300-4,700) |
| Part III (1903) | 159 | 38.8 (11.7) | 6,200 (4,700-7,700) | 4,600 (2,900-6,200) | 1,600 | 1,600 (700-2,400) |
| **All** | 1,164 | | **52,800** | **41,500** | **11,300** | |

The 95% intervals are page-level normal intervals. Parts II and III rest on 6 pages each and are rough. **The total is an upper bound on distinct works.** Parts II and III are supplements that re-register many Part I titles with new manuscript references, and that overlap is not measured here: without titles it cannot be. Measure it in the pilot. Person entries frequently repeat: on leaves 318, 382, 617, 738 and 396 one name (Nṛsiṃha, Balabhadra, Veṅkaṭeśa, Sītārāma, Śrīpati) heads 10-30 consecutive entries, each with one work.

### 3. What a work entry says (1,127 W entries from the same pages)

| | Part I (n = 696) | Parts II-III (n = 431) |
|---|---:|---:|
| names an author | 40% (36-44) | 39% |
| gives a date (year, century, date of composition) | 1% (0-2) | 1% |
| is a commentary with its own headword | 7% (5-9) | 4% |
| em-dash entry: same title, another work | 9% (all parts) | |
| a section of a larger work ("from the Skandapurāṇa") | 7% (all parts) | |
| known only as quoted ("Quoted in …") | 2% (all parts) | |
| a cross-reference only ("See …") | 2.5% (all parts) | |

The 100-entry draw the brief asked for (seed 1304 from the Part I works) gives 39 with an author, 1 dated and 8 commentaries, in line with the full set. **Datable** is not the same as dated: an author entry often places the person ("contemporary of Maṅkha", "patron of …", "pupil of Ratnaśekhara (died 1461)"), so some authors can be dated from the literature. Still, at 1% dated, a 1400-1700 composition window like the European frames' cannot be drawn from Aufrecht. The census can report the translated share of works registered in Sanskrit manuscript catalogues by 1903, with period tagged afterwards where the searches find it. This is a comparability point for #1303.

Commentaries are more numerous than the 7% suggests. Under a root text, Aufrecht lists its commentaries as indented "C: by X" lines: about 10-13 per page in Parts II-III, one for every three or four headword works. Leaf 330 (the Pañcapādikā and its commentaries) is a typical cluster.

**How to define a work unit** (as the Siku census did):
- A work is one (title, author) in the register.
- An em-dash entry ("— by X") is a separate work: same title, different author.
- A commentary is a separate work from its root, whether it has its own headword or sits as an indented "C:" line. Its root is recorded as a field.
- A section entry ("from the X-purāṇa") is a work, tagged `section`, so it can be dropped in a sensitivity run.
- Person entries are not units; they only attach authors.
- "See X" cross-references are not units.
- A work registered in more than one Part is one work (dedupe on IAST title and author).

### 4. Instruments (40 cards: a feasibility read, not an estimate)

There were 20 famous works and 20 work entries drawn at random from the pages above (seed 13041). For the random draws, Opus read the Devanagari headwords from the images and gave IAST (18 high confidence, 2 medium; `obscure20-titles.jsonl`). The cards carried the IAST title, the author and Aufrecht's description, shuffled, with the stratum hidden. Script: `instrument-check.mjs`.

| | agy Gemini 3.8 Flash low | Sonnet (`claude -p`) | Potter (archived 2013 edition) |
|---|---|---|---|
| famous: English found | 20 / 20 | 20 / 20 (one card retried after an empty reply) | 5 / 5 of the famous works in his scope (philosophy); the other 15 are out of scope |
| famous: German or French named | 20 / 20 | 20 / 20 | all 5 |
| random 20: called translated | 3 | 2 | 0 (2 listed, both without a translation) |
| random 20: title flagged ambiguous | 13 | 14 | — |
| median time per card | 31 s, 3-5 searches | 13 s | — |

The three random-draw positives:
- **Śabdānuśāsana:** Aufrecht's entry reads "or Ashṭādhyāyī by Pāṇini", so this is Vasu's 1891 English translation. It is right, but the work is famous under another name.
- **Apāmārjanastotra** (from the Viṣṇudharmottara): an informal web translation by P. R. Ramachander on Hindupedia. Neither engine found a print edition. The census needs a rule on whether an online-only translation counts.
- **Veṅkaṭeśamaṅgala:** agy only. It matched the title to a modern devotional hymn edition and could not tie it to Oppert's manuscript. Sonnet said untranslated. Unverified, and probably a title collision.

One of Potter's two listings is also a different work under the same title. Aufrecht's Bhāvadīpikā is by Vijayadhvaja; Potter's are by others. **Title collision is the main measurement risk.** Sanskrit titles repeat, and a card without Aufrecht's author and description invites the wrong work. Every card in a census must carry them, and a positive needs an author-matched source.

**Potter's online Bibliography of Indian Philosophies is offline.** The faculty.washington.edu pages were gone by 2023 (INDOLOGY list, December 2023). The Wayback Machine holds the 2013 edition (`ckeyt/txt1-4.htm`, `txtdu.htm`, `txtadu.htm`): 6,817 text records. `potter-lookup.py` matches titles deterministically and sorts recorded translations into English, partial and other-language. Potter covers philosophical works only, and most of the register (ritual prayoga and paddhati, purāṇa sections, stotras, kāvya, medicine) is outside his scope. He is a recall check for the darśana stratum, not a general instrument.

### 5. Recommendation and cost

**Go**, as a page-cluster sample. Do not try to enumerate the whole frame.
1. **Frame by pages.** The 1,164 register pages are the sampling frame (Part I 769, II 236, III 159). Draw 200 at random, stratified by Part in proportion to pages. Opus reads each page whole: IAST headword, W/A, author, commentary and its root, section tag, and the indented "C:" sub-items. That is about 200 calls; a 10-page read here took about 120K subagent tokens.
2. **Draw 5 works per page**, giving 1,000 works. Clustering is light at 5 of about 45 per page. Each draw's weight is that page's work count divided by 5.
3. **Pilot the first 100.** For each Part II-III draw, find the same title in Part I. The register is alphabetical, so this is one page lookup by running head. Measure the repeat rate and set the dedup weight.
4. **Searches.** Run agy and Sonnet on each card: 2,000 calls. The Potter lookup on darśana works is free. Opus verifies every positive and every disagreement, which is about 250 calls if the 10-15% positive rate seen here holds.
5. **Total:** about 2,450 subscription calls and no paid API. The agy pools stood at 0% (default), 7% and 9% of their week on 2026-11-28, so start after the weekly reset.

**Risks:**
- **Titles.** Reading Devanagari headwords from 1890s print is reliable for Opus (18 of 20 high confidence) but is the one irreplaceable step. A second reader on 10% of pages would measure it.
- **Diacritics.** The Roman descriptions in the OCR are damaged. Use the image read, not the OCR, for authors' names.
- **Manuscript-only entries.** Nearly every entry rests on one or two manuscript-catalogue references. Some titles are misreadings, fragments or local names of known works, which is Aufrecht's own warning in the Part II preface ("mere lists of names are of little value"). Expect a share of draws that cannot be identified; record them as such, not as untranslated.
- **No date window.** Not comparable to the 1400-1700 European frames without a period tag, which the searches give only for identified works.
- **German and French.** Both engines named one for all 20 famous controls, so record them as the European frames do. None turned up among the 20 random draws except the Aṣṭādhyāyī.
- **Online-only translations.** Decide before the run whether a web translation (Hindupedia, GRETIL, devotional sites) counts as "published".

Files: `scripts/analysis/sanskrit-census-1304/` (`cc-entries.py`, `instrument-check.mjs`, `potter-lookup.py`) and `scripts/analysis/eval-data/sanskrit-census-1304/`: Opus counts, parser page counts for all four scans, cards, verdicts, Potter rows, and `estimates.txt`.
