# PREREG — v3 #1915: can gemini-3.1-flash-lite (paid API) correct our GPU drafts as well as agy Flash-low did?

PRIOR ART: scripts/eval/experiments/2026-11-07-euro-route-gate-6871.md and 2026-11-04-jcb-pre1600-first-read-cell-8049.md — the gates the agy route passed; their rule and pages are reused here, the corrector is the one new thing. scripts/eval/PREREGISTRATION-*.md are other studies' preregistrations, not this question.

Committed 2026-12-07, before any model call. Harness: `scripts/eval/route-judge-6740/eurolite-1915/run.mjs`.
The draw (`run.mjs draw`, salt `eurolite-1915`) is in `sample.json` beside this file; it made no model call.

## Question
The European first-read lanes drafted on the GPU (LightOnOCR-3-1B; PERO-OCR for Latin) and had agy
`gemini-3.8-flash-low` correct each draft against the page image (template `agy-0601ef30e816f7a7`). agy is gone
(all four logins suspended 12-03 to 12-05). Does `gemini-3.1-flash-lite` on the paid API, given the same draft, the same
image and the same prompt, correct as well?

## Pages (30, one per book; fixed)
Drawn only from pages that already have a stored GPU draft, the agy correction that was judged, and an Opus verdict,
in the cells that passed their gate:

| stratum | cell that passed | draft engine | pages | source of draft + agy text + verdict |
|---|---|---|---:|---|
| es19 | Spanish 1800-1929 (#6871 gate, 28/30) | LightOnOCR-3-1B | 8 of 14 books | `/root/jobs/euro-es19-6871/runs/pilot-2026-11-07/` (prompt, draft, meta); `results/euro-route-gate-6871/es19/` |
| fr19 | French 1800-1929 (#6871 gate, 29/30) | LightOnOCR-3-1B | 8 of 30 books | `/root/jobs/euro-fr19-6871/runs/pilot-2026-11-07/`; `results/euro-route-gate-6871/fr19/` |
| jcb-la | JCB pre-1600 Latin (#8049, 29/30 pooled) | PERO-OCR | 7 of 30 books | drafts: `jcb-cell-8049` archive (cold store); agy text: `pages.ocr` written by the cell test's apply |
| jcb-fr | JCB pre-1600 French (#8049, 51/55 pooled) | LightOnOCR-3-1B | 7 of 25 books | as jcb-la |

Every drawn page's prompt hashes to the prompt agy was sent (`contentHash(prompt) === prompt_sent_hash`, 30/30), so
the Flash-Lite arm gets the draft agy got, byte for byte. Each image is fetched again and must hash to the bytes agy
read (`image_sha256`); a page whose bytes differ is reported and not read.

**Known bias, toward agy.** The JCB per-page agy outputs survive only where the cell test WROTE them, which it did only
for judge-accepted reads; and all 16 gate pages drawn happen to carry an accepting verdict. So every drawn page is one
agy got right. Flash-Lite cannot do better than agy on these pages by agy's stored verdict, only equal it. This makes
the not-worse test strict, not lenient. The fresh blind judgement below re-judges agy's text too, so the paired figure
is not the stored verdict.

Page ids (stratum, page_id, book_id, page_number) are in `sample.json` `pages[]`.

## Arms
- `gpu-draft`: the stored GPU draft, unchanged (the floor).
- `gpu>agy-flash-low`: the stored agy correction as written (the baseline; what the gate judged).
- `gpu>flash-lite-api`: the stored GPU draft + the page image → `gemini-3.1-flash-lite` via the paid API
  (`scripts/lib/gemini-script-client.mjs` `callGemini`: `thinkingBudget: 0` (its default for this model), temperature 0,
  maxOutputTokens 16000, usage logged to `gemini_usage` under endpoint `scripts/eval/route-judge-6740/eurolite-1915/run.mjs`).
  Prompt: the exact prompt agy was sent, minus agy's trailing `@./<id>.jpg` file reference; the image goes as an inline
  part after the text. One page a call. A reply that fails `unwrapRead` (no markers, cut, a second marker) is read once
  more, as cli-ocr does. Thinking setting and tokens are recorded for every call.
- What Flash-Lite would WRITE passes the GPU-draft path's text guards of `cli-ocr.mjs apply --diff-guard=gpu-draft
  --print-only` (mirrored in `run.mjs guardWrite`, same order): markers, UNCHANGED / CONTAIN (not written), length,
  `<page-type>` and header count, refusal, chatter, repetition loop, write guard, foreign script, `<script>printed`,
  40% shared long words, the long-s pass and the #7695 put-back of every number / negation / expansion change to the
  draft's reading (like-for-like only, never across a tag). The page-state guards (unread, human edit, image set, spread)
  are not mirrored: they do not depend on the corrector. No other Gemini model; agy is not called.

## Judge
Blind Opus, `judge.mjs judge` (`claude -p --model opus` on this box's Claude login, one output a call, the image
attached, `judgePrompt` unchanged: accept, fidelity 1-5, defects tagged with the 45-class taxonomy and a severity).
Items carry opaque ids and are shuffled; no arm name reaches the judge. One cell, `euro`, holds all three arms.
- Wrong-page controls: 2 an arm (this page's image, the same arm's text for a page of another stratum and book).
- Noise floor: 5 Flash-Lite outputs judged a second time under a new id.
- Plants: one error planted (`scripts/eval/lib/plant-ocr-errors.mjs`, kinds B/C/D) in a Flash-Lite output of one
  French page and one Latin page.
`paired-arm.mjs check` must pass before the first judge call.

## Gate (fixed now)
Over the 30 drawn pages:
1. **Clean**: at least 24 of 30 Flash-Lite outputs accepted by the judge (accept = clean, or isolated wrong characters
   that mislead no one). A page Flash-Lite's guards leave unwritten, or that the judge cannot judge, counts as NOT clean.
2. **Invented**: 0 Flash-Lite outputs with a `wrong_text` defect of class O1, O2, O3, O4, I1, I4, I5, O13 or O15
   (text not on the page, another leaf, repetition, notes inside the transcription).
3. **Not worse than agy, paired**: on the 30 pages, (Flash-Lite accepted lost − gained against agy) ≤ 2 pages, AND the
   mean paired fidelity difference (Flash-Lite − agy; unwritten = fidelity 1) ≥ −0.25. Reported with the paired
   accept difference in points and its 95% bootstrap interval, the fidelity difference and its interval, and
   `withinMargin` (P(within 5 points)). With n = 30 the interval is wide (about ±15 points); this gate can catch a clear
   loss, not prove equality.
4. **Controls**: every wrong-page control rejected with fidelity ≤ 2. A failed control voids that arm's result.

**PASS** = 1 and 2 and 3 and 4. Per stratum the counts are reported (8 / 8 / 7 / 7 pages: too few to gate alone); a
stratum where Flash-Lite loses 2 or more of its pages to agy, or writes any wrong text agy did not, is recommended off
even under a pooled pass.

## If it passes: price
Measured tokens a page over every call (re-reads included) → $ per 1,000 pages at list price ($0.25 / M input,
$1.50 / M output; Batch half), per page tried and per page written.

## Limits
API spend cap $3; the read stage stops itself past $2 (estimate: well under $0.50). No production write, no routing
change, no crontab, no lane switched on; turning lanes on is a separate decision (one DECISION line).
