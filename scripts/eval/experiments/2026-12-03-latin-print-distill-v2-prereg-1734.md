---
stage: ocr
measure: accuracy
languages: [la]
scripts: [Latn]
canons: []
n_books: 134
n_pages: 288
verdict: "Preregistration only, no result: GLM-OCR + LoRA on about 5,000 stored agy reads of Latin print (1,346 books), scored against 288 typed, leaf-checked reference pages from 134 books, with the router's typed-edition gate as the bar. One run, owned card, EUR 0, 12 GPU-hours at most. Not yet queued."
status: undecided
decision: null
feeds: "route"
supersedes: []
superseded_by: null
issue: [1734, 6871]
router_evidence: "none — nothing read yet; a pass feeds latin-blank"
defect_rates: "none — preregistration; the run scores CER against typed editions, not judged defects"
---
## 2026-12-03 · Latin print distillation, second and last try: an agy teacher and a real key (#1734, prereg)
<!-- PRIOR ART: 2026-10-20-latin-print-distill-glm-ocr-6871.md (the first run: recipe, train.py, the failure this one
answers); scripts/eval/latin-distill-6871/PREREGISTRATION.md (its prereg, whose shape this follows);
2026-11-26-typed-edition-decides-1028.md and scripts/eval/greek-cer-1026/gate.py (the typed-edition CER gate used as
the bar); 2026-12-03-train-our-own-ocr-model-1734.md (why this is the only training run proposed). -->

**The decision this run makes, written before it.**
- **Pass** → a judged cell test of the bare student for `latin-blank/print` (2.07M pages waiting, live route
  pero>agy at 4 a call). This run writes no page and changes no cell.
- **Fail** → distilling a general model into GLM-OCR for Latin-script print is closed. Not reopened by more pages or
  another teacher; only by a different base model.

**What changed since October** (the three conditions that run named): the teacher is agy (Hydrogen where a book has
it, else 3.8 Flash), not the stored flash-preview read; 4,997 pages, not 1,982; and the score is against typed editions
checked to the leaf, not against three Opus reads agreeing.

**Training set** (built today as a dry run, 77 s, read-only; rebuild it, do not reuse the scratch copy):

```
node --env-file=/root/sourcelibrary/.env.production.local scripts/eval/latin-distill-6871/build-train.mjs \
  --out $J --n 5000 --val 150 --per-book 6 --since 2026-10-01 \
  --teacher-re '^(gemini-4-hydrogen|gemini-3\.8-flash|antigravity)' --prefer-re hydrogen \
  --exclude scripts/eval/ocr-train-scope-1734/latin-refs-exclude.json
```

Today that gives 4,997 train pages from 1,346 books (1500s 1,601; 1600s 3,396; 4,674 by 3.8 Flash, 323 by Hydrogen)
and 150 val pages from 47 other books; 0 pages from a reference book. Excluded: the 99 #5924 books and every book and
work of all 480 Latin reference records, 277 books and 271 works in all. Filters are October's: printed, 1500–1699, page ≥ 5,
not human-edited, 300–5,000 characters, ≥ 5 ſ kept by the teacher. The frame is exhausted at this size; a build
under 4,500 train pages is a STOP (the stores changed), not a smaller run.

**Training.** `train.py` unchanged: LoRA r 16 / α 32, lr 1e-4, effective batch 8, 2 epochs ≈ 1,250 steps. October ran
0.30 min a step, so about 6.3 h; peak 7.9 GB.

**Test pages.** `scripts/eval/ocr-train-scope-1734/latin-test-pages.json`: the 288 reference pages of
`latin-blank/print` (169) and `latin-flash3/print` (119) that pass the #264 rules today, 134 books. Frozen here.

**Arms, all on the same 288 images** (long side ≤ 2,400 px, `fetch.py`):
1. **D2** the student, bare; a page counts as *written* when `first-ocr-guard` does not flag it.
2. **G2** stock GLM-OCR under the same serve flags (what the training added).
3. **PERO** bare (the draft of the live route).
4. **agy** Hydrogen-low at 4 a call (the teacher's ceiling).
5. **pero>agy** at 4 a call, the live route of latin-blank/print.

Arms 3–5 are read with the lane readers through `router-binding.mjs`, files only, on one agy account.

**Score.** CER with ſ folded and unfolded, per page, against the typed edition; the page floor and the excess as in
`scripts/eval/estimator/router-table/build.py` `cer_rows` (restated in `greek-cer-1026/gate.py`); invented lines
counted by the #1028 rule and each one opened against the image before it is charged.

**PASS, all four, on D2's written pages:**
1. 90% upper bound of mean excess CER over the page floor ≤ 0.02 (book bootstrap, the router's seed);
2. zero invented lines;
3. written share ≥ 70% of the 288;
4. ≥ 1,500 pages an hour served on the card.

Anything else is a fail. D2 better than G2 but short of the bar is a fail. D2 is not compared with lite: the re-read
cell (latin-lite/print) is out of scope, since a first read is what the student would write.

**Cost and stop rules.** Owned gex45 through its gpu-queue, EUR 0, no rental; the task has a 12 h timeout
(`scripts/eval/ocr-train-scope-1734/71-latin-distill-v2.sh`, copied from October's `70-latin-distill.sh`, not yet run
on the card). STOP if: the smoke gate fails (mean loss of steps 21–25 not below steps 1–5); val loss at the end is
above 0.6; the task would start behind more than 24 h of queue (run it another day, do not jump the queue); or the
build is under 4,500 pages. agy arms: 288 pages × 2 arms at 4 a call ≈ 150 calls, about $0.11 of fee.

**To run.** From any box: `/root/bin/situation --box=gex45`, then a job on gex45 (`box.sh gex45 start
latin-distill-v2-1734`, brief headers `Lands: #1734`, `PR: yes`, `Route: none — files only`) that builds the set,
fetches the images (`fetch.py train.jsonl img`, same for val and the test pages into `testin/`), copies `train.py`
and the task file into `/root/jobs/latin-distill-v2-1734/`, queues the task, scores, and logs one new file in this
directory with `supersedes: [2026-12-03-latin-print-distill-v2-prereg-1734.md]`.

**My odds, written before:** about 1 in 4–5. October's student put an invented line on one or two pages in 50, and
criterion 2 allows none; a better teacher lowers its CER but may not remove that failure.
