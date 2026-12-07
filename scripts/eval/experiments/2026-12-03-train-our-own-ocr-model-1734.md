---
stage: ocr
measure: none
languages: [la, de, grc, lzh, ar, fa, he, bo, mn]
scripts: [Latn, Grek, Hani, Arab, Hebr, Tibt, Mong]
canons: []
n_books: null
n_pages: null
verdict: "No GPU money for training. The whole waiting stock in router cells (8.0M pages) costs about $15K of subscription fees on today's routes, at $0.44-0.51 per 1,000 usable pages for a first read; a rented card only matches that above about 1,800 written pages an hour with no correction, and no bare GPU read has passed a write gate in any cell. One free re-run is ready on the owned card: Latin print distillation with an agy teacher, scored for the first time against 288 typed, leaf-checked pages. Every other cell is not yet (no labels) or never."
status: informational
decision: "Latin print: one preregistered run on the gex45, $0 (2026-12-03-latin-print-distill-v2-prereg-1734.md); if it fails, Latin-script print distillation is closed. No other training. (#1734)"
feeds: "none"
supersedes: []
superseded_by: null
issue: [1734]
router_evidence: "none — a census and a plan; no route was read or judged"
defect_rates: "none — nothing was judged"
---
## 2026-12-03 · Should spare model time go to training our own OCR models? (#1734)
<!-- PRIOR ART: 2026-10-04-kraken-latin-ft-5730.md, 2026-10-20-latin-print-distill-glm-ocr-6871.md,
2026-10-22-greek-ms-lora-prereg-5730.md and 2026-10-23-greek-ms-lora-score-5730.md (the three October runs this note
re-reads); 2026-09-15-does-any-current-specialist-ocr-engine-beat-flash-lite-4743.md (stock specialist engines);
2026-11-25 Persian MAKHZAN LoRA and 2026-10-19-mongol-real-pilot-score-5664.md (two training runs the issue did not
name); 2026-12-02-hydrogen-paired-fifths-1514.md (what a usable page costs on agy today);
scripts/eval/test-set-264/inventory.mjs (references and judged pages per router cell, rerun today);
scripts/eval/greek-ms-lora-5730/census.mjs (the 2026-10-22 census, Greek-manuscript centred). None of them asks,
per router cell, whether the October conditions for a re-run are met and what a student would have to reach. -->

**Answer.** Do not rent a GPU to train an OCR model. One run is worth doing because it costs nothing: Latin print,
on the card we own, about 8 hours. For every other kind of page the answer is "not yet" (we hold no checked text to
train or score on) or "never" (the general model already passes and the pile is small).

**Why training does not pay in money.** The price to beat is low.

- An agy first read costs **$0.44 to $0.51 per 1,000 usable pages** in subscription fee (130K pages per account-week
  at $46.15; `2026-12-02-hydrogen-paired-fifths-1514.md`). An Opus correction at 10 pages a call is about $1.9 per
  1,000; one page a call (Siku) about $6.6.
- At those prices the **whole waiting stock in router cells, 8,046,087 pages, costs about $15K** of fees we already pay.
- A rented L4 is EUR 0.7875 an hour. A bare GPU reader matches agy's price only above about **1,800 written pages an
  hour with no correction pass behind it**. No bare GPU read has passed a write gate in any cell (LightOn English
  21/30, MAKHZAN alone 0/60, Surya Sanskrit 15/30, NDL Japanese manuscripts 0/23); every GPU lane that is live is a
  draft that agy or Opus then corrects.
- What is actually short is **account-weeks, not dollars**: four agy pools run dry about 53 h into the 168 h week. A
  student that passed would add capacity. On the gex45 at October's 1,700 pages an hour that is at most about 285K
  pages a week with the whole card, and the card is 83% busy today (19 tasks queued), so nearer 50K. agy gives about
  520K a week. The prize is real but modest, and only on the owned card.

### 1. The October runs and their re-run conditions today

| run | concluded | condition it named | met today? |
|---|---|---|---|
| Kraken fine-tuned on EEBO Latin (10-04) | won only on EEBO film; 166–271 s a page on CPU | corrected non-EEBO Latin lines | **No.** `page_revisions` holds 12 `manual` OCR rows and 1 `volunteer-correction`; 106 applied OCR `page_corrections`, all languages |
| | | ≥ 50 non-EEBO reference pages | **Yes.** 195 CAMENA pages (89 books), 14 Wikisource (6), beside 135 TCP (54) |
| | | (speed) | Unchanged. **Never as a lane**: at 3–4 minutes a page it cannot clear a queue even if accurate |
| GLM-OCR + LoRA on Latin print (10-20) | learned its teacher (1.8% CER against it); lost to lite once ſ→f was folded | a better teacher, via agy | **Yes.** 522,788 Latin print pages in 10,906 books read by agy since 2026-10-01 (72,760 by Hydrogen) |
| | | more pages (≥ 5K) | **Just.** With October's filters (1500–1699, ≥ 5 ſ kept, reference books and works out) the stores give 4,997 pages from 1,346 books at 6 a book |
| | | a new prereg | This PR |
| | | (not named, but the flaw) a key that is not the teacher | **Yes, new.** 344 typed, leaf-checked Latin print pages pass the #264 rules; in October the score was against 3-Opus agreement |
| GLM-OCR + LoRA on Greek manuscripts (10-23) | no transfer to another hand (Whish 147 hand B 0.62 vs 0.24) | line-level labels | **No.** None made |
| | | a base model that reads minuscule | **No.** Opus itself passes 11/30 there; Fable was 3 CER points better than Opus for free |

Two runs the issue did not list. **Persian (MAKHZAN LoRA, 11-25):** alone 0/60, but as the draft under Opus it equals
a two-read route at a quarter of the price; it waits on a human Persian judge, not on training. **Mongolian (real
pilot, 10-19):** 56.8% → 23.6% CER on 494 columns; 516 of the ≥ 1,000 labelled columns exist. It is the one script
where no general model reads at all, so training is the only road, and it waits on a Mongolist's labels.

### 2. Training text and labels per cell (counted 2026-12-03, 14:14–14:20 UTC)

`scripts/eval/ocr-train-scope-1734/count.mjs` (read-only; output kept in the job scratch and summarised here) and
`scripts/eval/test-set-264/inventory.mjs`, rerun the same hour. "Teacher reads" are pages whose stored OCR was written
since 2026-10-01 (5,484,175 pages in all) by agy or by Opus/Fable. "Judge-accepted" are page texts an Opus judge
accepted with the image open (`lane_judge_verdicts`: 46,082 OCR rows, 39,373 texts; 25,571 accepted, 18,579 with no
misleading or wrong-text defect). "Typed labels" are reference pages from a typed edition, leaf-checked, passing #264.

| language, script | teacher reads: agy (books) / Opus+Fable | judge-accepted / clean (by language) | typed labels |
|---|---|---|---|
| Latin print | 522,788 (10,906) / 3,937 | 6,620 / 4,544 | **344** |
| German print | 597,178 (5,692) / 2,076 | 2,870 / 2,224 | 0 |
| French print | 109,552 / 1,053 | 1,510 / 1,246 | 0 |
| English print | 51,949 / 6,946 | 2,815 / 2,473 | 0 (TCP pages are Latin) |
| Greek print | 9,652 (190) / 1,340 | 1,187 / 736 | 0 pass (149 Perseus / First1K pages, canonical, no leaf check) |
| Chinese manuscript / print | 1,866 / 15,708 · 4,544 / 12,940 | 3,160 / 2,415 | Kanripo, by window, not in the #264 pass count |
| Tibetan | Yigdzin wrote 731K | 1,007 / 681 | Derge, 29 folios |
| Sanskrit print | 1,059 / 1,398 | 864 / 419 | 0 |
| Arabic manuscript | 6,123 / 3,533 | 604 / 301 | 0 |
| Latin manuscript | 1,427 / 701 | (in Latin) | 0 |
| Greek manuscript | 2,046 / 1,074 | (in Greek) | 0 |
| Persian manuscript | 276 / 129 | 242 / 145 | 0 |
| Hebrew manuscript | 130 / 397 | 179 / 86 | 0 |

Read the columns as three different things (eval-design §2). A teacher read is **unchecked**: a student trained on it
and scored against it measures agreement. A judge-accepted text is checked for sense, not letter for letter, and script
type is mostly unrecorded on the verdict rows, so it is cut by language only. Only the last column is a key. **All 344
keys are Latin print**: latin-blank/print 169, latin-flash3/print 119, latin-lite/print 38, latin-flash3/unknown 18.
`page_revisions` (12.83M rows) adds nothing: its large sources are the translation-notes backfill (6.14M), `reocr_cli`
(1.39M) and `batch_api` (0.92M), all model text; human rows are 13.

### 3. Where a trained model would pay, and 4–5. the verdict per cell

Pages waiting are the router's (inventory of 2026-12-03). Fee = pages × today's route at the prices above.

| cell | waiting | today's route | fee to clear | verdict |
|---|---:|---|---:|---|
| latin-blank/print | 2,070,214 | pero>agy, 4 a call | ≈ $0.45K | **One run now** ($0). A bare student that passes the typed gate removes the agy stage |
| latin-lite/print | 835,238 | agy, 4 a call | ≈ $0.7K | Same run; this cell is a re-read, so a student must beat the stored lite read, which October's did not |
| latin-flash3 print + unknown | 1,241,404 | 3flash>opus (unbound) | ≈ $2.4K | Same run decides Latin print as a whole; no separate training |
| greek-print-1600on | 870,053 | agy, 1 a call | ≈ $1.4K | **Not yet.** 9,652 teacher reads, no key that passes; agy passes the CER gate |
| Greek print, other cells (greek-flash3 print + unknown; pre-1600 on hold) | 372,642 | none bound | — | **Not yet.** No route passes; editions differ from the print by 6–7%, so they are not diplomatic labels |
| zh-paddle-dice-lt090/manuscript | 453,715 | paddle>opus | ≈ $3.0K | **Not yet, probably never.** Largest fee. Kanripo is a key at scale, but paddle>agy misses the gate by 0.002 and the failures are tables, seal script and wrong-witness juan, which a recogniser does not fix |
| german-lite + german-blank print | 729,724 | lite>opus / agy at 4 | ≈ $1.0K | **Not yet.** 597K teacher reads and 0 typed keys: a student could only be scored against its teacher. Condition: ≥ 100 leaf-checked German pages (DTA is the source) |
| german-flash3 print + unknown | 351,402 | 3flash>opus | ≈ $0.7K | as German |
| tibetan-yigdzin/manuscript | 272,550 | yigdzin>agy | small | **Never.** An open engine + agy already passes on CER |
| french, italian, english, sanskrit print | < 150K each | agy or lite>opus | < $0.3K each | **Never.** agy passes; the piles are too small to repay a run and its evaluation |
| manuscripts: Latin, Greek, Arabic, Hebrew | 26K–76K each | lite>opus, 3flash>opus | small | **Never for a small student.** Hands do not transfer (the Greek run). Arabic has a $0 test that needs no training: the MAKHZAN adapter as Opus's draft on the 30 judged arabic-flash3 pages |
| Persian manuscript | in other-arabic | Opus | small | Trained already; waits on a human judge |
| Mongolian | no route | none | — | **Not yet.** Training is the only road; waits on labels (516 of 1,000 columns) |

**What a student has to reach to change a route.** (a) The router's typed-edition gate on the pages it would write:
the 90% upper bound of mean excess CER over the page floor ≤ 0.02 and **zero invented lines**, on ≥ 10 pages from ≥ 10
books. (b) A written share ≥ 70% after `first-ocr-guard`, or the fallback route still carries the cell. (c) On our card
≥ 1,500 pages an hour (≤ 2.4 s a page); on a rented card ≥ 1,800 an hour, which no trained reader here has reached with
a guard in front. October's student missed (a): one or two pages in 50 carried an invented line.

**The smallest run that could change a decision** is the Latin one: about 6.3 h of training and 1 h of reading on the
gex45, EUR 0, 12 GPU-hours as the cap. The result that changes the decision was named first: pass the gate above on
the 288 keys → a judged cell test for latin-blank/print; fail → no more Latin-script print distillation until the base
model changes. My estimate of a pass is about one in four or five. Pre-registration:
`2026-12-03-latin-print-distill-v2-prereg-1734.md`.

**Limits of this note.** Nothing was trained, read or judged. Fees are subscription shares, not marginal dollars: an
unused account-week costs the same. The per-cell fees use each route's price with no fallback share. Judge-accepted
counts are by language, not cell, and include texts judged in cell tests (an arm's output, not always the stored page). The router is owned today by `router-pass-1723`; this note changes no cell.
