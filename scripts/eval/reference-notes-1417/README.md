<!-- PRIOR ART: scripts/eval/notes-step-7965/ (v2–v4 notes arms on the #6545 132 pages: the model's notes judged blind, with no reference notes) and scripts/eval/INDEX.md (no reference-notes set listed). This is the first set of expert notes for scoring what a notes prompt MISSES (#1417, child of v2#7965). -->

# Reference notes, #1417

These are the notes an excellent editor would write for 37 pages, so a notes prompt can be scored on the notes it
**misses**. Until now every notes test (v2#7965, notes-step v2–v4) scored only the notes a prompt wrote.

The reader of the notes is a curious, educated English reader who does not know the source language or the field.

Made 2026-11-30 by the headless job `ref-notes-1417` on gex45. Cost: $0 (Opus and Fable on the subscriptions; no
Gemini).

## Files

| file | what |
|---|---|
| `pages.json` | the 37 pages: stratum, ids, why each was chosen, page summary, notes kept, and a snapshot of the stored English (`english`, with `translation_content_hash`) that the anchors point into |
| `notes.jsonl` | one row per reference note (192 rows: 191 kept, 1 dropped by the fact check); the first line is a header |
| `score.mjs` | DRAFT scorer: given a prompt's notes on the same pages, which reference notes it caught, by job and priority; it has not been run on any prompt |

## The pages

| stratum | pages | notes kept |
|---|---|---|
| `latin_german_science`: Latin and German alchemy and early science | 12 (8 Latin, 4 German) | 73 |
| `greek` | 6 | 40 |
| `hebrew` | 4 | 28 |
| `chinese` | 4 | 26 |
| `plain`: pages that should need no notes | 4 | 1 |
| `plain_candidate_needed_notes`: drawn as plain, but they did need notes | 7 | 23 |

**How the pages were drawn.** Only pages with a current `translation.text` and an archived page image were eligible.
Three pages were named in the brief: Sala, *Processus* (1630) pp. 26 and 31; Kircher, *Ars magna lucis et umbrae*
(1646) p. 62; and the 1671 Kircher p. 50, which holds the false Lincei note. The other pages were drawn in seeded
order: books in each stratum (by language and a title filter) sorted by `md5("1417:" + book_id)`. The page in each
book was `5 + md5(book_id + "p") mod (pages − 10)`, then the first page from there with over 700 characters of
English. Draws that did not fit the stratum were passed over in order (theology disputations caught by a loose
"philosoph" title filter; a Syriac book labelled Hebrew).

**Plain pages.** The first plain draw (five Latin and German pages, from history, letters and sermons) produced no
plain page. Every one needed at least one note, usually because the stored English mistranslates a word. Those five
are kept as `plain_candidate_needed_notes`. A second draw from devotional, proclamation and sermon titles gave six
candidates. Three need no note (`dankfest-10`, `psalm101-68`, `cometa-30`) and one needs a single "good" note
(`truebsal-120`, Hebrews 11 cited as Paul); those four are the `plain` stratum. The other two (`cathares-252`,
`mengerheuser-10`) each need one note and joined the candidate group. **Measured: of 11 pages drawn as plain, 3
needed no note.**

## How the notes were made

1. One Opus 5.5 agent per language group (8 agents) read each page: the image (opened and zoomed), the stored
   transcription, and the stored English. It wrote the notes an expert editor would, looked up every fact on the web
   (WebSearch, WebFetch, Wikisource, Sefaria, DWDS/Grimm and others), and dropped any note it could not confirm. The
   brief is in the job scratch (`BRIEF-notes.md`, summarised below). The agents did not see the stored inline notes.
2. **Fable fact check.** Each page's notes went to Fable 5.2 (`claude -p --model fable`, with Read, WebSearch and
   WebFetch) along with the page image, transcription, English and cited sources. Fable judged every claim:
   supported / partly / unsupported / false. It also flagged whether a note's point is that the stored English or
   transcription is wrong.
3. **Partly** notes were replaced by Fable's corrected body when it gave one (`fable_check.result: "fixed"`; the
   original is kept in `body_before_fix`). They were dropped when it gave none.

### Fable check counts

| | notes |
|---|---|
| checked | 192 |
| supported as written | **153** |
| partly → fixed with Fable's correction | **38** (13 decode, 10 context, 10 misreading, 5 connect) |
| partly, no fix → dropped | **1** (`elias-425#5`: *oikonomia* is not on the page at that point) |
| unsupported or false | **0** |

Most of the 38 partly notes had one overstated detail: a claim a step beyond what the source says, a date, or a
wording. The fixed bodies were **not** sent back to Fable for a second check.

### Kept notes by job and priority (191)

| job | essential | good | total |
|---|---|---|---|
| decode | 23 | 44 | 67 |
| misreading | 37 | 27 | 64 |
| context | 14 | 23 | 37 |
| connect | 3 | 20 | 23 |
| **total** | **77** | **114** | **191** |

**48 of the 191 notes are corrections.** In these, the stored English or transcription is wrong against the image
(`is_translation_correction: true`), e.g. 雨 "rain" read as 兩 "two", a dropped "not" in *Mivhar ha-Peninim*, and
*zeitlich* "early" given as "by time". A notes step that sees only the transcription and the English cannot catch
these, so the scorer leaves them out by default. They are evidence for the translation and OCR lanes, and they are
not filed anywhere else yet.

## Fields in `notes.jsonl`

| field | meaning |
|---|---|
| `id` | `<slug>#<n>` |
| `slug`, `book_id`, `page_id`, `page_number`, `stratum` | the page (see `pages.json`) |
| `anchor` | words copied exactly from the page's English (`pages.json` → `english`) |
| `anchor_start` | character offset of the anchor in that English |
| `body` | the note, a short museum label (after the Fable fix, if any) |
| `job` | **decode**: who or what the words refer to (epithet, cover name, hidden quotation, untranslated term, citation). **misreading**: a plain-looking word that means something else here (Saturn = lead), including an English word that mistranslates the source. **connect**: a key source term, romanized, with its English cognate (Greek) or the source term itself (Latin, Hebrew, Chinese). **context**: background that changes how the passage reads |
| `priority` | **essential**: without it the reader misunderstands or misses the point. **good**: real added understanding, but the reader is not misled without it |
| `source` | URL(s) or standard reference(s) for every factual claim, separated by ` ; `; "the page" when the image itself shows it |
| `source_word` | the source-language word(s) as on the image, where relevant |
| `is_translation_correction` | Fable's flag: the note says the stored English or transcription is wrong |
| `fable_check` | `{ model, result: supported / fixed / dropped, verdict, problems, checked, body_before_fix? }` |
| `written_by` | the model that wrote the note |

## Draft scorer

```
node scripts/eval/reference-notes-1417/score.mjs --notes=<prompt-notes.jsonl> [--list] [--packets=<dir>]
```

The input is one `{ slug | page_id, anchor, body }` per line, anchored in the same English. A reference note counts
as **caught** when a prompt note's anchor lies within 60 characters of the reference anchor **and** the prompt note
contains at least a third of the reference note's key terms (names, numbers, source-script words, long words).
It counts as **near_only** when the anchor is close but the point does not match lexically; these need a judge, and
`--packets` writes such pairs for one. Everything else is **missed**. Prompt notes that match nothing are counted as
**extra**: not in the set, which does not make them wrong. Reported overall, by job, by priority and by stratum.

Self-test, run only on the set itself (no prompt has been scored): the set against itself catches 143 of 143
(corrections excluded), and an empty list misses all 191 (corrections included).
The lexical "same point" test is a stand-in. Before it scores a prompt for a decision, it should be calibrated
against a blind judge on the near_only and caught pairs.

## Caveats

- **The notes come from one model family, checked by a second.** Opus wrote them and Fable checked them; no human
  scholar has read them. Derek reviews the page list and five sample notes before anything is scored (#1417).
- **38 notes carry Fable's wording**, which was not checked again.
- **The English is a snapshot.** If a page is retranslated, its anchors may no longer match. `pages.json` keeps the
  English and its `translation_content_hash` from 2026-11-30.
- **One page changed after the snapshot.** On `kircher1671-50`, the false note "of which Kircher was a member" was
  corrected in the stored translation (step 6 of #1417). The reference notes anchor on `translation.text`, which
  does not include the notes, so the anchors are unaffected.
