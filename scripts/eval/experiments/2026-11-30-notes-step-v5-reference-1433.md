---
stage: translation
measure: judged
languages: [la, de, grc, he, zh, fr, sa, fa]
scripts: [Latn, Grek, Hebr, Hani, Deva, Arab]
canons: []
n_books: 169
n_pages: 169
verdict: "notes-step/v5 (v3 plus a connect rule, no repeated definitions, decode names, say whose words) FAILS rule 1 of its pre-registered rule by one note: it matched 31 of the 51 essential reference notes against v3's 32 (paired: v3 alone 4, v5 alone 3, p = 1.0). It passes rules 2–4 by wide margins on the 132-page panel: valuable notes per page 4.02 vs 2.98 (diff +1.04 [+0.74, +1.34]), serious 0.12 vs 0.14, not needed 0.35 vs 1.36. Overall reference recall 74/143 vs 61/143 (paired 21 vs 8, p = 0.024)."
status: rejected
supersedes: []
decision: "v5 is not adopted under the fixed rule; NOTES_STEP_V3 (md5 7bfab0d45a29a5f7d2938921205c5824) stays the notes prompt for production. Any re-test of v5 needs a new pre-registration and held-out reference pages, not a re-reading of this result."
superseded_by: null
feeds: prompt
issue: [1433, 7965]
router_evidence: "none — a notes-writer prompt test on one engine (3.8 Flash low via agy); v3 and v5 are judged blind on the same pages, not routes against each other"
defect_rates: "none — not judged as misleads/wrong_text per 1,000 words; per-page need and error counts are in results/notes-v5-1433/scores-v5.json"
---
<!-- PRIOR ART: 2026-11-30-notes-step-v4-need-7965.md (the need pass and panel this reuses, judge and all) and 2026-11-22-notes-step-v3-volume-7965.md. This entry adds recall against the #1417 reference notes, which neither measured. -->

## 2026-11-30 · Does notes-step/v5 write the notes the reference set calls essential, without cost on the panel? (#1433)

**Question.** v3 (the candidate notes prompt for the separate notes step, v2#7965) had been scored only on the notes
it writes. Against the 143 reference notes of #1417 (37 pages, Latin and German among them; corrections excluded) it
caught 32 of the 51 essential ones. v5 adds a connect rule for Greek and Latin key terms (Derek, 2026-11-30), no
repeated definitions, no notes on page furniture, and rules aimed at what v3 missed: decode what a name stands for
and what it does here, say whose words these are. Does it catch more without writing worse notes?

**Design.** Pre-registered in `scripts/eval/PREREGISTRATION-notes-step-v5-1433.md` (PR #1440, merged before any v5
call); the rule was fixed in #1433 and not changed.
- **Prompt:** `NOTES_STEP_V5`, md5 `f18e05e65f52b65bf7c8d9967c39622e`, against `NOTES_STEP_V3`, md5
  `7bfab0d45a29a5f7d2938921205c5824` (both in `scripts/eval/notes-step-7965/lib.mjs`).
- **Engine:** 3.8 Flash low via `agy -p` (milo account), $0. 37 of 37 reference pages and 132 of 132 panel pages
  answered, none failed.
- **Reference recall:** a blind Opus match judge via `claude -p` (prompt md5 `1159174d475f83167e24945d838fd2e5`) asks,
  per page, which model notes make each reference note's point. v3's and the inline arm's match calls are kept from
  step 2; v5's are new, same prompt. Controls: 30 positive plants matched (26 yes, 4 partly; gate 90%), 37 of 37
  negative plants left unmatched (gate 90%).
- **Panel:** the #6545 132 (Sanskrit 30, Hebrew 29, Greek 25, Chinese 25, Persian 23), judged blind by Opus with the
  page image (`judge.mjs --v5`, which is the `--v4` pass word for word, md5 `37b1aac6daf83d3af01e0ee88ec7ab83`): (a)
  v21 inline, (d) v3 kept reads, (f) v5, (z) an empty list. 132 of 132 scored; 19 of 20 claim plants caught (gate 16),
  10 of 10 need plants marked not needed (gate 8).

### Results

**Reference recall** (judge "yes"; 37 pages, 143 notes):

| | v21 inline (stored) | v3 | v5 |
|---|---|---|---|
| **essential (51)** | 16 (31%) | **32 (63%)** | **31 (61%)** |
| good (92) | 12 (13%) | 29 (32%) | 43 (47%) |
| all (143) | 28 (20%) | 61 (43%) | 74 (52%) |
| decode (63) | 14 | 34 | 43 |
| misreading (20) | 6 | 9 | 11 |
| connect (23) | 5 | 10 | 10 |
| context (37) | 3 | 8 | 10 |
| notes per page | 4.86 | 5.24 | 4.89 |
| notes matching no reference note, per page | 3.27 | 2.95 | 2.32 |

Paired, v3 vs v5 (notes only one of them caught; exact two-sided sign test):

| | v3 only | v5 only | p |
|---|---|---|---|
| essential | 4 | 3 | 1.0 |
| good | 4 | 18 | 0.004 |
| all | 8 | 21 | 0.024 |

The seven essential notes on which they differ: v3 alone caught Sol = gold in Paracelsus (sala-26), Francesco Fontana
the telescope maker (kircher1646-62), the Ammonian section numbers in the Sinaiticus margin (sinaiticus-30), and
Aleinu's origin in the Rosh Hashanah Musaf (amidah-9). v5 alone caught Saturn = lead and cupellation (glauber-78),
Kunckel's corrosive sublimate (ludolf-19) and the Kreuz- square measure (koebel-29).

**Panel** (per page, 132 pages):

| | (a) v21 inline | (d) v3 | (f) v5 | (z) none |
|---|---|---|---|---|
| notes | 3.98 | 4.55 | 4.76 | 0 |
| serious (wrong or unsupported) | 0.20 | 0.14 | 0.12 | 0 |
| all rejected | 0.30 | 0.23 | 0.37 | 0 |
| needed | 0.17 | 0.38 | 0.45 | 0 |
| **valuable** (correct, needed or helpful) | 1.94 | 2.98 | **4.02** | 0 |
| not needed | 1.88 | 1.36 | **0.35** | 0 |
| pages with no needed note | 89% | 73% | 70% | — |

| v5 − v3, per page [95%, page bootstrap] | |
|---|---|
| valuable (rule 2: lower bound ≥ −0.15) | +1.04 [+0.74, +1.34] |
| serious (rule 3: point ≤ +0.05) | −0.02 [−0.10, +0.07] |
| not needed (rule 4: point ≤ 0) | −1.02 [−1.36, −0.74] |
| needed | +0.08 [0.00, +0.16] |
| all rejected | +0.14 [+0.02, +0.25] |

The judge ranked v5's list above v3's on 68% of pages, level on 8%, below on 24%; above no notes on 95%.

Mechanics (v5): 628 notes (308 background, 299 definition, 21 `original:`), anchors 99.7%, misattached 0.2 per 100,
one page with no notes, 540 output tokens a page.

**Rule:** rule 1 fails (essential 31/51 < 32/51); rules 2, 3 and 4 hold. All controls held, so the verdict stands.
**v5 is not adopted; v3 stays.**

**What the numbers say:**
- **The essential gap is one note and is not a difference.** The two prompts disagree on 7 of 51 essential notes, 4
  to 3. Rule 1 asked for v5 ≥ v3 on the point estimate, and it is not.
- **Everywhere else v5 is better.** It catches more good-priority and decode notes, writes far fewer unneeded ones
  (the `original:` quotes fell from v3's 167 to 21 on the panel), and the need judge finds a third more valuable notes
  per page. It rejects slightly more claims overall (+0.14 a page), though not more serious ones.
- **The connect rule did not move connect recall** (10 of 23 for both). The gain is in decode and good-priority
  background.

**What it does not settle:**
- **Whether v5 would pass a re-test.** A one-note miss on 51 notes says nothing either way about essential recall;
  a re-test needs its own pre-registration and reference pages v5 was not checked on.
- The reference notes are one model family's (Opus wrote, Fable checked); no human scholar has read them, and one
  page per book means repeated definitions across pages are barely measured.

Data: `scripts/eval/results/notes-v5-1433/` (`scores-v5.json` panel and rule, `match-score-v5.json` reference recall
and controls). Reads and judge outputs are in the job scratch (`notes-v5-1433/w`, archived to R2).
