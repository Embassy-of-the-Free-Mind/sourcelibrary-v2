---
stage: translation
measure: judged
languages: [la, zh, de, grc, fr, he, it, sa, nl, ru, ja, ar, ko, bo, es, fa, syc, pra, zu]
scripts: [Latn, Hans, Hant, Grek, Hebr, Deva, Cyrl, Jpan, Arab, Kore, Tibt, Syrc]
canons: []
n_books: 40
n_pages: 40
verdict: "The two checks the 2026-11-14 English repair test asked for both hold. By eye, D (blind review) was really worse on 2 of the 12 clean pages the Opus judge called worse, both because it returned the source text untranslated. A source-overlap guard catches both and no real translation. A Gemini pairwise judge, both orders, agrees with Opus on 20 of 20 flagged pages (better/same/worse) and 33 of 40 overall. Its three opposite calls are clean pages from those twelve."
status: undecided
decision: "Build D as the English repair lane with a source-overlap guard (refuse when the output's char-4-gram overlap with the transcription rises more than 0.3 above the stored English's) and a no-op skip. A cap on the share of text changed is the wrong guard: it would stop the flagged pages D helps most."
feeds: [repair]
supersedes: []
superseded_by: null
issue: [342]
router_evidence: "none — checks on a second-pass (repair) test, not a route comparison; no rules.json cell changes"
defect_rates: "none — pairwise better/same/worse verdicts and a by-eye read; no per-1,000-word defect counts were judged here (the 2026-11-14 entry carries the serious-defect counts)"
---
PRIOR ART: 2026-11-14-english-repair-342.md (the test these two checks were asked for; its stored outputs and Opus verdicts are re-read here, nothing re-generated).

## 2026-11-29 · Does blind review (D) hold up by eye and under a second judge? (#342)

**1. The 12 clean pages the Opus judge called worse, read by eye.** Each A/D pair was diffed word by word. Where the judge's new defect sat in changed text, the page image was read.
- Really worse: **2**, and both had the same failure: D returned the French or Latin transcription with no English (161% and 118% of words changed).
- Mixed or a wash: 4. A Japanese page fixed one wrong total and invented one clause. On a Lucan commentary page the judge's new defect is wrong against the image (the print has *factus*). Two pages swapped one defect for another.
- Judge variance: 6. Two D texts are byte-identical to A. On four more the flagged defect is in A too. On the 18 clean pages where D equals A byte for byte, the judge still calls 2 worse and 4 better.

**Guards tested on all 199 D outputs.**
- *Change-share cap:* above 30% changed it stops 7 clean pages (2 worse, 2 better) and 22 flagged pages (21 better). Rejected.
- *Detector gate:* stops all 100 clean pages, including the 52 judged better. Rejected.
- *Source overlap (kept):* refuse when the char-4-gram overlap of D's text with the transcription rises more than 0.3 above A's. The rises are 0.71, 0.70, 0.52, then 0.19 and below. The guard catches the two source copies and one chatter reply (`<lang>English</lang><warning>…` in place of a calibration-target note).

With the guard, clearly worse clean pages: 0 of 100.

**2. Second-family judge.** Gemini 3.8 Flash-low through agy, 40 pages (10 en_only, 10 both, 20 clean, seeded), pairwise A against D in both orders, with the same image and transcription as the Opus judge. 80 calls, about 0.7% of one pool's week.

| | n | agree (serious count) | opposite | agree (preference, both orders) |
|---|---|---|---|---|
| flagged | 20 | 20 | 0 | 16 |
| clean | 20 | 13 | 3 | 15 |
| all | 40 | 33 (83%) | 3 | 31 |

Serious defects, A to D, on the 40 pages: Opus 173 → 102, Gemini 103 → 36. Both judges call the same flagged page worse: Chinese, where D left a margin note untranslated and added a negative. The three clean pages where the judges point opposite ways are all among the twelve above.

**Caveat.** The Gemini judge is the model that wrote D, so it is another family from the Opus judge but not from the arm. Its kindness to D on clean pages may be self-preference. On flagged pages its calls match Opus's exactly.

**Files.** `scripts/eval/english-repair-342/second-judge.mjs`; results `scripts/eval/route-judge-6740/results/english-repair-342/second-judge/` (set, verdicts, score). The by-eye table is on #342.
