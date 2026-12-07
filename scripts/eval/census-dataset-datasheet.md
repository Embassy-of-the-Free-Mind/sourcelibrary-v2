# Datasheet: Translation-gap census, per-work verdicts

{{CANARY}}

*Format follows Gebru et al., "Datasheets for Datasets" (CACM 2021). `scripts/eval/export-census-dataset.mjs` copies this file into every snapshot as `DATASHEET.md`. Per-snapshot counts, checksums, inputs and the git commit are in `manifest.json`. Figures below are from the 2026-11-25 snapshot.*

## Motivation

**Why was it created?** To answer a question that catalogues cannot: what share of the books printed in Latin, five European vernaculars and Chinese has ever been published in English? No catalogue answers it, because none records the absence of a translation. Our answer is an estimate drawn from random samples. Each sampled work was searched independently by several instruments, and each search left a verdict, its evidence and its reasoning. This dataset publishes every one of those verdicts so that each figure in the working paper (*Measuring the Latin Translation Gap*, Source Library, issue #782) can be rechecked work by work, and a reader who disagrees with a verdict can see what it rested on.

**Who created it?** Source Library (Embassy of the Free Mind), June–November 2026. The instruments are AI systems: Gemini with grounded web search, Claude agents (a general-purpose agent, Sonnet, and Opus for checking), and a catalogue matcher. The code is in the Source Library repository (AGPL-3.0).

**Funding.** Source Library / Embassy of the Free Mind. No external grant is tied to this dataset.

## Composition

**What is an instance?** One sampled *work*: a unit of the frame that the census drew from.

| sample | frame | unit | n |
|---|---|---|---|
| `latin_n1000` | USTC Latin work clusters first printed 1480–1620 (165,481) | a work cluster over USTC editions | 1,000 (300 pipeline-matched, 700 not) |
| `vernacular_<lang>_n1000` | phase-11 works with a USTC edition first printed 1400–1700: German 221,931, French 124,168, Italian 68,819, Spanish 59,582, Dutch 74,378 | a work in the #7751 work graph | 1,000 per language |
| `chinese_siku_n1000` | the 10,254 entries of the *Siku Quanshu Zongmu* | a Zongmu entry | 1,000 |
| `pace832_latin` | the same Latin window minus the 1,000 clusters of `latin_n1000` (164,481) | a work cluster over USTC editions | 2,000 |
| `pace832_<lang>` | the non-issue works of the five vernacular frames: German 152,285, French 106,569, Italian 68,818, Spanish 59,577, Dutch 53,420 | a work in the #7751 work graph | German 346, French 242, Italian 156, Spanish 135, Dutch 121 |

The 2026-11-25 snapshot holds 10,000 works: the 7,000 of the census samples and the 3,000 of the #832 pace supplement. In the census samples the final verdict is `translated` for 248 Latin, 29 German, 94 French, 42 Italian, 38 Spanish, 72 Dutch and 27 Chinese works. In the #832 samples it is `translated` for 164 Latin, 13 German, 11 French, 6 Italian, 2 Spanish and 10 Dutch works. The #832 note counts 183 Latin, 12 French and 3 Spanish positives, because it also counts the 19, 1 and 1 positives that Opus judged to be containers; the export calls a container `unsure`, as it does in every other sample. The 18 works with `pace_recent_832` = true (Latin 14, German 3, Italian 1) are the new recents the #832 pace estimate rests on.

**What does each instance contain?** See README.md, "Columns of works.csv". In short: the sample key, language, stratum and inclusion weight; USTC record numbers (or the Zongmu entry, with its Chinese title and author); every instrument's verdict; the Opus verdict; the final verdict; the origin tag (N/V/E/X); the composition language; the first English year; the translation type; the work-split counts; and the evidence URLs. `works.jsonl` adds each instrument's full read: prior cited, evidence strength, queries, sources, the pages opened, and the reasoning.

**Other files.** `catalogue-matches.jsonl` (#785: per work, the catalogue records the matcher judged to be the same work in English, as ids and links), `work-split.jsonl` (#786, #7778 and the #832 Latin audit: how many frame units are one work), `pace-enumeration.jsonl` (#787: 903 English translations enumerated from 17 publisher series and lists, with each one's frame link and first-English check), `offline-probe-831.jsonl` (#831: 270 works screened for translations hidden in theses and journal articles), `recall-tests.jsonl` (700 works both instruments called untranslated, searched again on a richer card), `samples.json`, and `estimates/` (every estimator output the paper quotes).

**Is it a sample?** Yes, by design. Each sample is a seeded random draw from its frame (seeds in `samples.json`). The Latin draw is stratified by whether the pipeline matcher had linked an English translation, and weights restore the frame. The vernacular and Chinese draws are simple random samples. The vernacular rows also carry a post-stratum (newspaper issue or not), which the #783 estimator weights to the frame. The #832 samples were drawn for the pace estimate: a simple random sample of the Latin window outside the June 1,000, and 1,000 non-issue vernacular works split across the five languages in proportion to frame size (seed 832). Their weight is pool / n of their own draw; the #832 estimator combines them with the earlier samples as described in `samples.json` and `estimates/pace/results-832.json`.

**Missing values.**
- Each instrument has a few failures. `final_verdict = missing` marks 1 German and 2 Spanish works on which a Sonnet read failed twice. The estimator leaves them out.
- 263 vernacular newspaper works (Dutch 183, German 46, French 34) have neither a USTC number nor a recoverable USTC record id: their editions carry no number, and the issue-to-record match by title and year was not unique. They are identified by key and phase-11 work index only.
- Latin: 6 of the 248 translated works have no first English year, and 14 have no translation type. The #831 Opus read covered the web positives, which overlap the paper's consensus positives but are not identical to them.
- `verdict_opus` is blank wherever both reads said not found (no check was needed). `verdict_claude` and `verdict_tiebreak` exist only for `latin_n1000`. In the #832 samples `verdict_sonnet` exists only for works agy flagged and for the seeded 10% probe of agy negatives (`instruments.sonnet_probe`), and `translation_type` is blank (no type read was run).
- #832: no work is missing a final verdict. USTC numbers were read on 2026-11-25 (Latin, from `ustc_editions` by cluster) and from the #7751 work graphs (vernacular); for 21 Latin clusters the current edition count differs from `n_editions` in the frame, and one German work (GES0108) has one USTC number for two frame editions.

**Errors, noise, redundancy.** Every verdict is a model's judgement, checked where it mattered (every positive and every disagreement went to Opus). Measured error, from the notes: the two-instrument capture–recapture estimates of each instrument's sensitivity are in `estimates/vernacular/two-instrument-783.json`, `estimates/chinese/siku-estimate.json` and `estimates/catalogue/catalogue-instrument-785-fit.json`. The recall tests found few misses among works both instruments rejected (`recall-tests.jsonl`; the counts per language are in `two-instrument-783.json`, `recall`). Gemini's citations included invented Google Books links (paper §6), which is why the final verdict rests on an Opus read that opened the page. Opus itself has not been checked against a human gold standard at scale; paper §7 describes that step, which is still in progress.

**Confidential or personal data?** No reader or user data. The only people named are historical authors and translators, and the modern translators and editors of published translations, as cited in the reads. Email addresses and credential-like URL parameters in the model text were redacted before export (12 emails and 125 URL parameters in this snapshot; `manifest.json`, `redactions`). No infrastructure details.

## Excluded fields, and why

| excluded | where it would have been | why |
|---|---|---|
| USTC titles, authors, imprints, subject classes | every Latin and vernacular row; `author`/`title` in estimator outputs (2,476 fields removed from `estimates/`); the Latin `work_cluster_id`, which is built from the author's surname and the title | USTC's terms for reuse of its records are not known yet, and Source Library has asked USTC. The export keeps USTC record numbers only. `--with-ustc-fields` adds the fields back when permission comes. |
| the instruments' blind cards and the sampling frames as files | inputs to the reads | they are USTC titles and authors (as above) |
| UNESCO *Index Translationum* records | `catalogue-matches.jsonl` | Its terms forbid extracting a substantial part. 1,037 matches to Index Translationum records, on 156 works (Latin 134, French 7, Italian 7, Dutch 5, Spanish 3), were dropped along with 98 Opus record notes on them. The `verdict_catalogue` (C) flag of those works still counts them, because it is our verdict. |
| titles and authors of LoC, Open Library, HathiTrust, Wikidata and publisher-series records | `catalogue-matches.jsonl` | The rule for these sources (#882) allows record ids and links. We publish ids, links, year and relation, and not the records' text. Matches from our own translation-catalogue table (`tc:*`) carry its internal id. |
| `quote` fields | instrument reads | the text was copied from third-party web pages |
| raw model output, token usage, run ids | instrument reads | duplicates of the parsed fields, or operational detail |
| the Latin cluster audit's list of same-work clusters | `work-split.jsonl` | it names other clusters by their USTC-derived ids; the count (k) is kept |

**Kept, though USTC-derived:** `first_print_year` and `n_editions`. Both are counts or dates the sampling design needs: the window and the by-century tables are defined on the first print year. Neither is a title, author, imprint statement or subject class.

**Model-written text is kept,** as #882 specifies (reasoning, priors, origin evidence, judges' notes). It is ours, and it is the evidence. That text often names the work it is reasoning about, sometimes in the words of the USTC title; the export's leak check covers structured fields only, by design.

**Siku Zongmu.** The frame was built from the zh.wikisource transcription of 四庫全書總目提要 (`scripts/analysis/siku-zongmu-frame.py`; source recorded in `zongmu-frame.json`). The Zongmu is an 18th-century imperial catalogue in the public domain, so Chinese titles, authors and the Zongmu's own classes are kept.

## Collection process

Each sample was drawn by a seeded script (`gap-validation-sample.mjs`, `translation-share-sample.mjs`, `siku-census-sample.mjs`). Instruments read a *blind card*: author, title and date of the work, with no pipeline label. Gemini ran through the agy CLI (Gemini 3.8 Flash-low with grounded search; June 2026 Latin reads used Gemini 3 Flash through the API). Claude reads ran as tool-using agents with web search. Opus received both prior verdicts and was told to open the cited pages before deciding. Dates per read are in `works.jsonl`. Collection ran June 2026 (Latin) and October–November 2026 (the rest; the #832 reads on 24–25 November 2026, with Gemini 3.8 Flash through agy, Sonnet and Opus).

**Ethical review.** None was required: the subjects are books printed before 1700 and their published translations.

## Preprocessing

The export restates each sample's per-work rule (README.md, "The instruments") and checks the vernacular origin counts it derives against `two-instrument-783.json`. Verdicts are normalised to translated / not_found / unsure. Instrument reads are cut to a fixed list of fields. The original eval files are in the Source Library repository under `scripts/analysis/eval-data/`; the #783 per-work files are archived with that job (their sha256s are in `manifest.json`, `inputs`).

## Uses

**Intended:** checking or redoing the paper's estimates; studying how often grounded LLM search finds, misses or invents a translation; finding untranslated early modern works to translate.

**Not intended:** reading a `not_found` verdict as proof that no English translation exists. It means that these instruments did not find one. Do not use the verdicts as a ranking of works' importance.

## Distribution and maintenance

Zenodo, CC BY 4.0, with a DOI once the deposit is published. The snapshot is versioned by date; a corrected or extended release (for example once USTC permits its fields) is a new version, never an overwrite. Errors: open an issue in the Source Library repository or write to the address on the Zenodo record.
