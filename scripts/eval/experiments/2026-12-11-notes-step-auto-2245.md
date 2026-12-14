---
stage: translation
measure: judged
languages: [la, de, it, ar, zh, fr, grc, pi, es, nah, bo, nl, he, sa]
scripts: [Latn, Arab, Hani, Grek, Tibt, Hebr, Deva]
canons: []
n_books: 150
n_pages: 150
verdict: "The notes step on Sonnet (notes-step/v3 unchanged, medium effort) PASSES its pre-registered rule against NO notes on 150 new Claude-translated pages, one per book: a blind Opus judge with the page image ranked Sonnet's notes above none on 92% of pages [87.3%, 96.0%] (bar: lower bound at least 85%), and serious notes a page were 0.093 [0.047, 0.147] (bar: upper bound at most 0.197, v3's own on 3.8 Flash). Controls: 20 of 20 false plants and 10 of 10 need plants caught. This is not a test against agy: production holds 12 agy notes documents to pair with."
status: adopted
supersedes: []
decision: "NOTES_STEP_ENGINE_DEFAULT becomes auto: a page a Claude model translated gets Sonnet's notes in the same run; every other page stays on agy. Undo: NOTES_STEP_ENGINE=agy in the box environment, or revert the PR."
superseded_by: null
feeds: prompt
landed: "scripts/lib/notes-step.mjs#NOTES_STEP_ENGINE_DEFAULT"
models: [claude-sonnet-5-5, claude-opus-5-5]
issue: [2245, 2166, 2189]
router_evidence: "none — a notes-writer test (the separate notes step), not a translation route; no router-table cell reads the notes step"
defect_rates: "none — notes are judged per note and per page, not as misleads/wrong_text per 1,000 words; the per-page counts are in results/notes-step-7965/scores-need-2245-s.json"
---
<!-- PRIOR ART: 2026-12-11-notes-step-claude-2166.md (last night's paired test against v3's kept Flash notes on the 132: no pass, the interval was wider than the margin) and 2026-11-30-notes-step-v4-need-7965.md (v4's ranking against an empty list, whose method this uses). This entry is the brief's Stage 1B under PREREGISTRATION-notes-step-auto-2245.md. -->

## 2026-12-11 · Are readers better off with Sonnet's notes than with none? (#2245)

**Question.** The notes step defaults to agy, agy is suspended (#182), and pages Opus translates with PLAIN have gone
without reader's notes until a hand drain (#2189, twice in twelve hours). Should the default become `auto`, so a page
Claude translated gets Sonnet's notes in the same run?

**Why this design (Stage 1B, not the paired test).** The brief's first choice was Sonnet against stored agy notes on
300 new pages. Stage 0 counted the `notes-step/v3` documents in production: **12 by an agy model, in 8 books**; the
other 2,110 are Sonnet's, from the #2189 drains. Nothing to pair against, so the test asks the question readers face
while agy is out: **Sonnet's notes against no notes.**

**Design.** Pre-registered in `scripts/eval/PREREGISTRATION-notes-step-auto-2245.md`, committed (04175755d) before any
model call. Harness: `scripts/eval/notes-step-7965/claude-gate-2166.mjs --set need` (last night's, extended).
- **Pages:** 150, one per book, all translated by a Claude model, at least 60 English words, OCR and an image. 10 have
  a PLAIN translation (8 from the #2189 books, the brief's cap); 140 are Standard-by-Opus pages, whose clean English
  (inline notes stripped) is what the step reads. 27 language labels, round-robin: Latin 15, German 13, Arabic, Chinese,
  French, Greek and Pali 11 each, Nahuatl and Spanish 10, Italian and Tibetan 8, and 16 more.
- **Requests** rebuilt as `runNotesStep` builds them, from production's exports (`notesStepRequest`, `previousNotesOf`,
  `sourceWorkLine`); previous-page notes from a notes-step doc on 5 pages, inline notes on 145.
- **Writer:** Sonnet through `claudeGatedTextCall`, effort medium, two at a time; 150 of 150 parsed on the first call.
- **Judge:** blind Opus via `claude -p` with the page image, v4's judge prompt unchanged (md5 `37b1aac6…`: v3's claim
  rubric, plus need per note and a ranking of the lists, the empty list a real option). Two lists a page under shuffled
  letters. Plants: v3's 20 false notes and v4's 10 unneeded definitions.
- **Small gate first:** 40 pages end to end (8 false plants and 3 need plants among them): 8 of 8 and 3 of 3 caught,
  40 of 40 parsed. Then the other 110.

### Results

| per page, 150 pages | Sonnet's notes | no notes |
|---|---|---|
| ranked above the other | **92.0%** [87.3%, 96.0%] | 6.7% (level 1.3%: one page with no notes, one tie) |
| notes | 5.68 | 0 |
| serious (wrong or unsupported) | **0.093** [0.047, 0.147] | 0 |
| all rejected (adds partly wrong) | 0.20 [0.13, 0.27] | 0 |
| useful (correct, not a restatement) | 4.92 | 0 |
| needed / valuable / not needed | 0.59 / 3.53 / 1.95 | 0 |
| misattached | 0.01 | 0 |

- Serious notes per 100 notes: 1.6 (rejected 3.5), on 852 judged notes.
- **Rule:** (1) above none, lower bound 0.873 ≥ 0.85: holds. (2) serious per page, upper bound 0.147 ≤ 0.197: holds.
  Validity: 20/20 false plants and 10/10 need plants caught, 150 of 150 pages scored. **Pass.**
- The bar for (2) is v3's own: on 3.8 Flash, v3's pass measured 0.129 serious a page [0.068, 0.197] (recomputed from that
  pass's kept verdicts, same bootstrap and seed). For reference (not the same pages or judge pass), v4 found v3's Flash
  notes above none on 92% of 131 pages.
- **Mechanics:** 5.71 notes a page (1.6 per 100 English words), 1 page with no notes, anchors resolved 99.6%, 384 output
  tokens a page, $0.023 a page at Sonnet's list price ($0 paid).

**Second looks (no gate):**

| | pages | above none | serious a page |
|---|---|---|---|
| without the 30 plant pages | 120 | 94.2% [90.0%, 98.3%] | 0.067 [0.025, 0.117] |
| Standard-by-Opus pages | 140 | 92.9% [87.9%, 96.4%] | 0.086 [0.043, 0.143] |
| PLAIN pages (the production case) | 10 | 80% [50%, 100%] | 0.20 [0, 0.5] |

- **What the serious notes were (14 of 852):** mostly a plausible addition stated as fact: "the church stands over earlier
  ruins" (Greek), a coin pun on "Bolognino" (Italian), "Sultans' soldiery" for *soldani* (Latin), a title-page spelling
  of an author's name (Spanish), an "original:" heading the judge could not see on the image (Arabic). Four read as plain
  errors: the wrong seven-year period of life (Latin), Gold paired with Silver where the page has Mercury (German), the
  wrong pinyin (French-Chinese), a rebuke assigned to the wrong speaker (Italian).
- **The 10 pages where no notes ranked higher:** 5 carried a plant; on the other 5 the notes were judged correct but not
  needed (two Chinese pages, four or five plain definitions each), or held a wrong, half-wrong or unsupported note.

### What it does not settle

- **Sonnet against agy.** Not tested; agy was not called. The default changes because the alternative while agy is out
  is no notes, and on that comparison Sonnet's notes win on 92% of pages.
- **PLAIN English.** 140 of the 150 pages are Opus's Standard English with its inline notes stripped; only 10 are PLAIN,
  too few to measure apart (their point estimates are worse: 80% above none, 0.20 serious, 2 notes in 67).
- **Judge family.** An Opus judge reads a Sonnet writer; the plants test catching, not a shared bias.
- **Volume.** 5.7 notes a page, of which 1.95 are judged not needed; v4 showed a need test cuts these but also cuts
  helpful notes. A volume cap is the next prompt question, not this one.

### Decision

Adopted: `NOTES_STEP_ENGINE_DEFAULT = 'auto'` (PR on #2245). A page a Claude model translates gets Sonnet's notes at the
end of `cli-translate.mjs apply`; agy-translated pages stay on agy and keep waiting for it. Undo:
`NOTES_STEP_ENGINE=agy` in the box environment, or revert the PR; written notes documents are removable by run id.

**Artifacts:** `scripts/eval/results/notes-step-7965/scores-need-2245-s.json` (numbers only; `-gate.json` is the
40-page gate). Every page's Sonnet reply, the items, key and verdicts are kept in the job's scratch
(`/data/scratch/sl/jobs/notes-auto-gate/w1b` on l7a: `arms/claude-2166-s.jsonl`, `judge/need-2245-s/`, `records.jsonl`,
`req/`, `img/`), archived to R2 with the job's scratch. Spend: $0 paid. 150 Sonnet calls (57,570 output tokens, 2,360
thinking; $3.48 at list) and 149 Opus judge calls (128,561 output tokens of which 48,874 thinking, one page had no
notes to judge; $12.98 at list), on the team@ subscription, which was at 41% of its week at the start and 42% at the end.
