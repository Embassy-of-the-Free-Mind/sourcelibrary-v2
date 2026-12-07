---
stage: ocr
measure: judged
languages: [fa]
scripts: [Arab]
canons: []
n_books: 60
n_pages: 60
verdict: "A Qwen2.5-VL-7B LoRA line reader fine-tuned on OpenITI MAKHZAN cut validation line CER from 0.555 to 0.203 (folded), but read alone on kraken lines it was accepted on 0/30 print and 0/30 manuscript pages by both judges. As a draft for an Opus correction (makhzan>opus) it was accepted 25/30 print and 26/30 manuscript by the Opus judge (two-read 25/30, 25/30) and 9/30 and 12/30 by Gemini (two-read 12/30, 2/30), at about a quarter of two-read's list price. No cell passes; both HOLD."
status: undecided
decision: "No route binds Persian OCR; nothing written to pages (#851 step 5 not run). rules.json gains routes makhzan (stage none, GPU) and makhzan>opus (stage opus-correct-makhzan@1) in persian-print and persian-manuscript, paired rows against two-read, and Gemini second_judges rows. build.py: both cells HOLD; print leader two-read, manuscript leader makhzan>opus. Opus-judge verdicts in book_checks (method persian-cell-851, runs persian-makhzan-851-makhzan and -makhzan>opus). v3 #851."
feeds: "route"
supersedes: []
superseded_by: null
issue: [851]
router_evidence: [persian-print, persian-manuscript]
defect_rates: "scripts/eval/route-judge-6740/results/persian-makhzan-851/defect-rates.json"
---
PRIOR ART: `2026-11-25-persian-makhzan-prereg-851.md` (this test's preregistration, committed before training: arms, steps, bars); `2026-11-24-persian-cell2-851.md` (test 2: the draw, the two judges, the controls and the two-read arm carried over); `2026-11-24-persian-cell-851.md` (test 1); `2026-10-19-mongol-real-pilot-prereg-5664.md` (the trainer this adapts); `2026-10-01-persian-manuscript-ocr-flash-vs-kraken-5525.md` (an untrained kraken recogniser, not competitive).

## 2026-11-25 · Does a reader fine-tuned on OpenITI MAKHZAN clear the Persian print or manuscript gate? (#851, test 3)

**Why.** Two-read, the best arm of test 2, is accepted on 25/30 pages per cell by the Opus judge, but build.py holds both cells and the Gemini judge does not clear it (#921). The literature (MAS, ICDAR 2026; arXiv 2608.22366) reports that compact models fine-tuned on in-domain lines beat zero-shot VLMs on nastaʿlīq, and that an OCR draft plus a VLM corrector beats either alone. Nothing like that had been tried here.

**Data.** OpenITI MAKHZAN 2026.1.2 (Allen et al., *Journal of Open Humanities Data*, doi [10.5334/johd.465](https://doi.org/10.5334/johd.465); Zenodo 16410105). **CC BY-NC-SA 4.0**, trained on with Derek's approval of 2026-11-25: the weights stay internal, and every page text the reader writes records `training_data: "OpenITI MAKHZAN (CC BY-NC-SA 4.0)"`. Nothing here trains on MAS. MAKHZAN's Persian lines are 5,381, **all manuscript**: nastaʿlīq 2,999, "eurabic" 1,399, naskh 352, shikasta 305, taʿlīq 250, bihari 45, naskh-divani 31. It has no Persian print. The leakage guard dropped every Gulistan line (2,113 Persian lines: *Khayaban*, a print test book, comments on the Gulistan) and 36 lines that share a 5-gram or a 25-letter run with the test pages. The validation set is 169 lines on 8 pages; 23,788 rows went to training. Details are in the preregistration.

**Reader.** `unsloth/Qwen2.5-VL-7B-Instruct-unsloth-bnb-4bit`, LoRA r = 16, 1,500 steps at batch 8 × 2, as preregistered. Training took 9,033 s on gex45's RTX PRO 4000, and loss fell from 5.01 at step 25 to about 0.22–0.25. Test pages are segmented by kraken 7.1.1 `blla` (default model, CPU), and the page text is the line reads joined in kraken's order. Reading took about 0.4 s a line unbatched: 2,659 lines, about 18 s a page. **Weights:** `/root/jobs/persian-makhzan-851/run/adapter-final` on gex45 only. They are private and have not been pushed anywhere.

**Validation** (`scripts/eval/persian-makhzan-851/score_val.py`). CER is over reference letters. "Folded" is `build_split.py fold()`, as preregistered.

| | base Qwen2.5-VL-7B | fine-tuned |
|---|---|---|
| line CER, folded (169 lines, MAKHZAN polygons) | 0.555 | **0.203** |
| — nastaʿlīq (124) | 0.548 | 0.173 |
| — shikasta (45) | 0.576 | 0.288 |
| line CER, raw NFC | 0.684 | 0.244 |
| page CER, folded, kraken lines (8 pages) | — | 0.412 |
| matched-line CER (80 of 239 kraken lines with IoU ≥ 0.5) | — | 0.239 |

The descriptive bar was "≤ half the base and ≤ 15%". The first half is met and the second is not (0.203). A sensitivity fold that also folds ہ→ه and ؍ was not preregistered; it gives 0.196. Segmentation costs about half the page error: kraken over-splits the non-LoC pages (61 lines against MAKHZAN's 43, 57 against 45, 26 against 14).

**Arms** on the 60 pages of tests 1 and 2: 30 print (23 lithographed, 7 typeset) and 30 manuscripts (17 Panjab University, 6 Vatican, 7 Manchester). The pages are one per book, with the same image bytes.
- `makhzan`: the reader alone. Mean 1,316 characters a page; there are no layout tags, so margins run inline.
- `makhzan>opus`: that page text as a draft, corrected by sealed `claude -p` (Opus, subscription), one page a call. The call has the page plus 4 strips, Standard OCR v19.3 with test 2's Persian slot, and the #6561 draft block worded for lines. 60 of 60 pages were clean. The list-price equivalent is $14.62, or $0.244 a page, which was not billed. A call takes about 32 s.
- `two-read`: test 2's texts and verdicts, carried over under the same ids, not rerun. Its list price is $1.02 a page.

**Judges.** As in tests 1 and 2: the Opus route judge (`judge.mjs`, blind, image attached, one output a call) and Gemini 3.8 Flash-low through agy, on every item. `paired-arm.mjs check` R1–R5 passed before the first judge call. Every wrong-page control failed as it should, and there were 0 unparsed verdicts.

**Design.** route question; arms two-read, makhzan, makhzan>opus; baseline two-read; judges gemini, opus; one page per book; 1 page a call. Score files: `scripts/eval/route-judge-6740/results/persian-makhzan-851/paired-score.json` (paired-arm.mjs) and `score.json` (judge.mjs score, Opus judge, with the paired counts build.py reads, added by `add_paired.py`).

**print, judge opus.**

| arm | accept | by-book 95% | wrong text | fidelity | misleads / wrong text per 1k words | control |
|---|---|---|---|---|---|---|
| two-read | 25/30 | 0.7–0.967 | 2/30 | 4.23 | 2.10 / 0.30 | pass |
| makhzan | 0/30 | 0–0 | 30/30 | 2 | 17.53 / 31.12 | pass |
| makhzan>opus | 25/30 | 0.7–0.967 | 6/30 | 4.2 | 2.47 / 0.52 | pass |

- two-read -> makhzan: on 30 shared pages better 0/30, worse 30/30; accept gained 0, lost 25 (sign test p 0).
- two-read -> makhzan>opus: on 30 shared pages better 3/30, worse 4/30; accept gained 3, lost 3 (sign test p 1).
- Noise floor: the same arm judged twice flips accept on 1/9 pages.

**manuscript, judge opus.**

| arm | accept | by-book 95% | wrong text | fidelity | misleads / wrong text per 1k words | control |
|---|---|---|---|---|---|---|
| two-read | 25/30 | 0.7–0.967 | 1/30 | 4.07 | 2.01 / 0.11 | pass |
| makhzan | 0/30 | 0–0 | 30/30 | 1.93 | 20.95 / 54.08 | pass |
| makhzan>opus | 26/30 | 0.733–0.967 | 3/30 | 4.17 | 2.67 / 0.35 | pass |

- two-read -> makhzan: on 30 shared pages better 0/30, worse 30/30; accept gained 0, lost 25 (sign test p 0).
- two-read -> makhzan>opus: on 30 shared pages better 6/30, worse 3/30; accept gained 3, lost 2 (sign test p 1).
- Noise floor: the same arm judged twice flips accept on 2/9 pages.

**print, judge gemini.**

| arm | accept | by-book 95% | wrong text | fidelity | misleads / wrong text per 1k words | control |
|---|---|---|---|---|---|---|
| two-read | 12/30 | 0.233–0.567 | 17/30 | 3.7 | 5.32 / 6.45 | pass |
| makhzan | 0/30 | 0–0 | 30/30 | 1.97 | 17.53 / 32.79 | pass |
| makhzan>opus | 9/30 | 0.133–0.467 | 20/30 | 3.5 | 5.46 / 10.10 | pass |

- two-read -> makhzan: on 30 shared pages better 0/30, worse 28/30; accept gained 0, lost 12 (sign test p 0).
- two-read -> makhzan>opus: on 30 shared pages better 2/30, worse 7/30; accept gained 1, lost 4 (sign test p 0.38).
- Noise floor: the same arm judged twice flips accept on 1/9 pages.

**manuscript, judge gemini.**

| arm | accept | by-book 95% | wrong text | fidelity | misleads / wrong text per 1k words | control |
|---|---|---|---|---|---|---|
| two-read | 2/30 | 0–0.167 | 27/30 | 2.97 | 11.05 / 16.19 | pass |
| makhzan | 0/30 | 0–0 | 30/30 | 1.87 | 12.51 / 61.56 | pass |
| makhzan>opus | 12/30 | 0.233–0.567 | 18/30 | 3.5 | 9.65 / 15.93 | pass |

- two-read -> makhzan: on 30 shared pages better 0/30, worse 28/30; accept gained 0, lost 2 (sign test p 0.5).
- two-read -> makhzan>opus: on 30 shared pages better 12/30, worse 1/30; accept gained 10, lost 0 (sign test p 0.002).
- Noise floor: the same arm judged twice flips accept on 0/9 pages.

**Invented or wrong-leaf pages** (O1, O2, I1, I2, I6, T14).
- Opus judge: makhzan 16/30 print and 23/30 manuscript; makhzan>opus 1/30 print and 0/30 manuscript; two-read 0/30 print and 1/30 manuscript.
- Gemini judge: makhzan 10/30 and 11/30; makhzan>opus 1/30 and 1/30.

**What the reader alone gets wrong.** The Opus judge's notes describe a recogniser that reads letters but not words. It produces fluent misreads on every page (O6: 30/30 print, 29/30 manuscript), for example مرغان خدنگ تیز رفتار read as برغان خندک بیز رفتاب, or شلغم as شافعی. On top of that, kraken's lines cause dropped or split hemistichs, margins mixed into the main text, and invented fragments where a line image is a gloss or a blot. Its line CER of 0.20 and page CER of 0.41 on MAKHZAN-like pages translate into a page no reader can use.

**What the correction adds.** With the draft, Opus is accepted as often as two-read on both cells (Opus judge: +0 print, +1 manuscript; both inside the noise floor). It produces more wrong-text pages on print (6/30 against 2/30). Most of these are marginal commentary left out or summarised (O12 3/30), the same weakness every Opus arm shows on lithographs. On manuscripts the Gemini judge prefers it to two-read, 10 pages gained and none lost (p 0.002). That is the only significant paired difference in this test. The Gemini manuscript caveat from test 2 still applies: by eye, most of its manuscript misread claims were false, so its 12/30 is a floor more than a score.

**The two judges split** the same way as before. Gemini accepts nothing that Opus rejects, on any arm or cell. On makhzan>opus: print 9 both, 16 Opus only, 5 neither; manuscript 12 both, 14 Opus only, 4 neither.

**Router** (build.py, scratch build with this test's rules.json rows):
- **persian-print**: HOLD, leader two-read, acceptance posterior 0.81 [0.69, 0.91]. makhzan>opus has the same mean.
- **persian-manuscript**: HOLD, leader makhzan>opus, 0.84 [0.73, 0.93], against two-read's 0.81. makhzan>opus prices at 0.043 points (API list $0.29) a page, against 0.188 ($1.26) for two-read.
- **makhzan alone**: 0/30 in both cells, and blocked.
- Under the preregistered second bar (Gemini P(acc ≥ 0.8) ≥ 0.9, at least 28/30) neither cell is close: 9/30 and 12/30.

**Decision.** No cell passes on either bar, so step 5 does not run. Nothing was written to pages, and the 277 held books stay hidden and untranscribed. The reader is not a route on its own. As a draft, it brings the cheap single-correction arm up to two-read's acceptance on manuscripts at a quarter of the list price. If a judge we can trust on Persian ever clears a manuscript route, makhzan>opus is the one to try first: it is the manuscript cell's k/n leader. Any page it writes must carry `training_data: "OpenITI MAKHZAN (CC BY-NC-SA 4.0)"`. What would move the cells is still a trustworthy Persian judge: a human reader on 20 to 30 of these pages, starting with the pages where the two judges split.

### Threats

- **Segmentation.** The reader learned MAKHZAN's hand-corrected polygons, but at test time it reads kraken's default-model lines. On 8 validation pages that roughly doubles the error (line 0.20 → page 0.41). The test pages, lithographs with diagonal glosses and verse in columns, are harder than the validation pages.
- **Reading order.** It is kraken's polygonal order, kept as preregistered. Some margins come out mid-text.
- **No Persian print in training.** The only print-like lines are 1,054 Urdu kitabat lines. The print cell is out of domain.
- **Label conventions.** MAKHZAN's Persian labels often write ک for گ (Persian training labels: گ 1,700 against ک 11,316) and ہ for final ه (1,992 against 13,214). The reader learned those habits. The judge reads them as misreads, and the corrector has to undo them.
- **One seed, one run, 1,500 steps.** There is no variance estimate, and no attempt to tune.
- **Judges.** No human Persian reader took part. The Opus judge shares a family with the corrector on arm (b), which is covered by the both-judges bar. The Gemini judge's manuscript claims were mostly false when checked by eye in test 2.
- **Validation is narrow.** Five of the 8 validation pages come from one LoC *Sayf al-Mulūk*.

**Spend.** $0 in paid API. The work used gex45's GPU (one gpu-queue task, 02:20–05:07Z, card released), Opus on the Claude subscription (60 corrections and 136 judge calls), and Gemini through agy (136 judge calls).

### Replicated?

No. This is one draw of 60 pages, the same draw as tests 1 and 2; the second judge is a different family (Gemini). The manuscript paired gain of makhzan>opus over two-read is significant on Gemini only, so it needs a held-out draw before it is trusted.
