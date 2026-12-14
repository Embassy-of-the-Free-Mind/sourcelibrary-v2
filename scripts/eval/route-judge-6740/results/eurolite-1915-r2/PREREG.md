# PREREG — v3 #1915 round 2: on pages drawn at random, does gemini-3.1-flash-lite correct GPU drafts well enough to write?

PRIOR ART: `../eurolite-1915/PREREG.md` and `scripts/eval/experiments/2026-12-07-flash-lite-corrects-gpu-drafts-1915.md`
(round 1: 27/30 clean, 0 invented, but every page was one agy had got right). Its corrector call, prompt, write guards
(`guardWrite`, mirror-checked 16/16) and judge are reused unchanged. Only the sample and the gate change.

Committed 2026-12-07, before any model call. Harness: `scripts/eval/route-judge-6740/eurolite-1915/run2.mjs`.
The draw (`run2.mjs draw`, salt `eurolite-1915-r2`) is in `sample.json` beside this file. It made no model call.

## Question
The European first-read lanes drafted on the GPU and had agy correct the draft against the image. agy is gone. If
`gemini-3.1-flash-lite` on the paid API replaces agy, are the pages it would write good enough, **on pages drawn whatever
agy did with them**? The answer is given per cell, because a lane is switched per cell.

## Frame and draw (fixed)
Every stored GPU draft of the four cells, whatever agy did with it (560 drafts):

| cell | draft engine | frame | drafts | books | eligible | drawn |
|---|---|---|---:|---:|---:|---:|
| es19 (Spanish 1800-1929) | LightOnOCR-3-1B | `/root/jobs/euro-es19-6871/runs/pilot-2026-11-07`, every page with a stored draft | 286 | 15 | 286 | 15 |
| fr19 (French 1800-1929) | LightOnOCR-3-1B | `/root/jobs/euro-fr19-6871/runs/pilot-2026-11-07` | 184 | 69 | 184 | 15 |
| jcb-la (JCB pre-1600 Latin) | PERO-OCR | #8049 cell test `gpu/pero.json` + `la2/gpu/pero.json`, Latin books | 60 | 60 | 50 | 15 |
| jcb-fr (JCB pre-1600 French) | LightOnOCR-3-1B | #8049 cell test `gpu/out/LO.jsonl`, French books | 30 | 30 | 30 | 15 |

- **15 pages a cell, one page per book**, seeded: a random page in each book, then a random 15 books. 60 pages.
- **Exclusions, fixed before the draw:** a draft under 30 word characters (guardWrite refuses it whatever the corrector
  says, so the lane never writes it: 7 JCB Latin drafts), and a page with no recorded image hash (the bytes cannot be
  checked: 3 JCB Latin). Nothing else.
- **6 of the 60 pages were also in round 1.** They are not excluded: excluding them would bias the draw. They are read
  again.
- es19 has only 15 books in the frame, so every es19 book is drawn.
- Prompts: 50 of 60 hash to the prompt agy was sent; 7 JCB pages have no recorded hash (agy's write was not kept),
  3 JCB Latin pages differ (the la2 run's prompt; the draft is the same). Flash-Lite gets the current template with the
  stored draft on every page.

## Arms
- `gpu-draft`: the stored draft as is (the floor).
- `gpu>flash-lite-api`: draft + image → `gemini-3.1-flash-lite`, paid API, exactly as round 1 (`callGemini`,
  `thinkingBudget: 0`, temperature 0, one page a call, one re-read on a malformed reply), then round 1's `guardWrite`.
  Nothing else: no agy, no other Gemini model.
- `gpu>agy-flash-low` (reported, does not decide): the stored agy correction where one exists. es19 / fr19: agy's
  pilot raw reply through `guardWrite` (kept for every page agy answered; 24 of 30 drawn pages; a page where agy gave no
  reply counts as agy not accepted). JCB: agy text survives only where the cell test wrote it, which it did only for
  judge-accepted reads (23 of 30 drawn), so the JCB comparison is selected toward agy and is reported as such.

## Judge
Blind Opus, `judge.mjs judge` (`claude -p --model opus`, one output a call, image attached, `judgePrompt` unchanged).
Opaque ids, shuffled, no arm name reaches the judge. `cell` in the key = the four cells above.
- Wrong-page controls: one an arm a cell (this page's image, the same arm's text for a page of another cell).
- Noise floor: 6 Flash-Lite outputs judged a second time under a new id.
- Plants: one error planted (`plant-ocr-errors.mjs`, kinds B/C/D) in a Flash-Lite output of a French page and of a
  Latin page.
`paired-arm.mjs check` must pass before the first judge call. About 180 judge calls.

## Gate (fixed now)
Accepted = the judge's `accept` (clean, or isolated wrong characters that mislead no one). A page Flash-Lite's guards
leave unwritten counts as **not accepted** in the bar (it stays unread); clean-of-written is reported beside it.

**Pooled (60 pages):**
1. **Clean:** Flash-Lite accepted on ≥ 48 of 60 (80%).
2. **Invented:** 0 Flash-Lite pages with a `wrong_text` defect of class O1, O2, O3, O4, I1, I4, I5, O13 or O15
   (text not on the page, another leaf, repetition, notes inside the transcription).
3. **Better than the raw draft:** paired accept difference (Flash-Lite − draft) with a 95% bootstrap interval whose
   lower bound is above 0.
4. **Controls:** every wrong-page control rejected with fidelity ≤ 2. A failed control voids the run.

PASS = 1 and 2 and 3 and 4.

**Per cell (15 pages each): the recommendation.** A cell is recommended ON iff: Flash-Lite accepted ≥ 12 of 15 (80%),
0 invented pages in the cell, Flash-Lite does not lose more pages to the draft than it gains, 0 invented pooled, and
controls pass. Otherwise OFF. Every rate is reported with a Wilson 95% interval: at n = 15, 12/15 has a lower bound
near 0.55, so an ON is "meets the bar on this sample", not proof of 80%.

The agy comparison (lost / gained, fidelity difference, bootstrap intervals) is reported per cell and pooled. It does
not decide anything (agy is not an option).

## Price
Measured tokens a page over every call → $ per 1,000 pages at list price ($0.25 / M input, $1.50 / M output; Batch half).

## Limits
API cap $1; the read stage stops itself past $0.80 (estimate $0.15). No production write, no routing change, no
crontab, no lane switched on. The per-cell recommendation is one DECISION line with a default.
