---
stage: ocr
measure: judged
languages: [fa]
scripts: [Arab]
canons: []
n_books: 60
n_pages: 60
verdict: "Preregistration only: a Qwen2.5-VL-7B LoRA line reader trained on OpenITI MAKHZAN (Persian manuscript lines x2 plus its Arabic, Ottoman, Urdu and Malay lines; Gulistan dropped for leakage), run on kraken lines of the same 60 #864/#921 pages alone and as a draft for an Opus correction, judged by Opus and Gemini against the carried-over two-read. No result here."
status: informational
decision: null
feeds: "route"
supersedes: []
superseded_by: null
issue: [851]
router_evidence: "none — a preregistration with no result; the verdicts and rules.json rows are in 2026-11-25-persian-makhzan-851.md"
defect_rates: "none — a preregistration with no result; the rates are in results/persian-makhzan-851/defect-rates.json"
---
PRIOR ART: `2026-10-19-mongol-real-pilot-prereg-5664.md` (the format, the leakage-guard shape and `train.py`, adapted here as `train_reader.py`); `2026-11-24-persian-cell2-851.md` (the draw, the two judges, the controls and the two-read arm carried over); `2026-10-01-persian-manuscript-ocr-flash-vs-kraken-5525.md` (an off-the-shelf kraken recogniser, not trained on Persian, was not competitive). Nothing in `scripts/eval/INDEX.md` trains a Persian or Arabic-script reader.

## 2026-11-25 · Preregistration: does a reader fine-tuned on OpenITI MAKHZAN clear the Persian print or manuscript gate? (#851, test 3)

Written and committed **before any training and before any read by the trained reader.** The counts below come from the CPU-only extraction and split (no GPU, no model).

**Why.** Two-read, the best arm so far, has P(acc ≥ 0.8) 0.81 on the Opus judge (under the 0.9 bar), and the Gemini judge does not clear it (#921). The 277 held Persian books and the pre-1800 manuscripts wait on a reader. The literature (MAS, ICDAR 2026; arXiv 2608.22366) finds that compact models fine-tuned on in-domain lines beat zero-shot VLMs on nastaʿlīq, and that an OCR draft plus a VLM corrector beats either alone. Nothing like this has been tested here.

### Data: OpenITI MAKHZAN 2026.1.2

Allen et al., *OpenITI MAKHZAN*, Journal of Open Humanities Data, doi 10.5334/johd.465. Zenodo 16410105 (version record 19861912), md5 of the data zip checked. 1,497 pages, 208 documents, ALTO with line polygons from eScriptorium. **CC BY-NC-SA 4.0.** Derek approved training on it on 2026-11-25, on three terms: the weights stay internal, every page text the reader writes records `training_data: "OpenITI MAKHZAN (CC BY-NC-SA 4.0)"`, and nothing is trained on MAS.

**Persian lines in the metadata: 5,381, every one manuscript.** MAKHZAN has no Persian print. By script: nastaʿlīq 2,999, "eurabic" 1,399 (a European learner's hand), naskh 352, shikasta 305, taʿlīq 250, bihari 45, mixed naskh-divani 31. The nearest thing to print is 1,055 lines of Urdu *kitabat*: lithographed nastaʿlīq books. The rest is Arabic 12,773, Ottoman 3,654, mixed-language pages 168 and Malay 18.

**Extracted** (`extract_lines.py`: polygon bounding box + 4 px, outside the polygon white; a polygon taller than 3x the page's median line is dropped): 23,019 lines, of which Persian 5,374.

### Leakage guard (`build_split.py`; exit 1 on any violation in the written labels)

- **Repository and shelfmark:** MAKHZAN holds nothing from Panjab University, the Vatican or Manchester, the three sources of the manuscript cell, and no Persian print. 0 dropped.
- **Work:** the print *Khayaban*, Ārzū's commentary on the Gulistan (book 6af72e27…), quotes the Gulistan's lemmata on the test page itself: the bedouin in the desert of Mecca, جامع کوفه. **Every Gulistan line is dropped: 2,113 Persian lines**, including all 1,398 "eurabic" lines.
- **Author only, kept and text-checked:**
  - Niẓāmī (MAKHZAN: Laylī u Majnūn; test: *Sikandar-nāma* and a commentary on it);
  - Jāmī (MAKHZAN: *Nafaḥāt al-uns*; test: *Bahāristān*);
  - the title Laylā va Majnūn (test: Hātifī's poem, a different text from Niẓāmī's).
- **Text:** any line, in any language, that shares a folded word 5-gram or a folded 25-letter run with the #921 strips or two-read reads of the 60 pages: **36 dropped** (Arabic 30, Persian 5, mixed 1). Every example checked is the taṣliya formula (رسول الله صلی الله علیه وسلم), not a passage of a test page.
- **Re-scan of the written training labels:** 0 violations.

**Validation:** 5% of the remaining 3,256 Persian lines, by whole page in sha256(851:part) order. That is **169 lines on 8 pages** (nastaʿlīq 124, shikasta 45; five of the pages are one LoC *Sayf al-Mulūk*). These pages never train.

**Training rows:** 23,788 rows, from 20,701 distinct lines. Persian lines are repeated twice (6,174 rows), and every other language once: Arabic 12,702, Ottoman 3,651, Urdu 1,054, mixed 189, Malay 18.

### The reader

- **Model:** `unsloth/Qwen2.5-VL-7B-Instruct-unsloth-bnb-4bit`, LoRA r = 16 on the vision and language layers (`train_reader.py`, the #5664 trainer).
- **Images:** every line image is scaled to at most 112 px high and 1,792 px wide, in training and in reading alike.
- **Prompt:** one prompt that names the line's language.
- **Schedule, fixed now:** **1,500 steps** at batch 8 x accumulation 2. That is 24,000 rows, about one pass. lr 2e-4 with cosine decay, warmup 50, adamw 8-bit, seed 3407, a 3.5 h clock. If the clock stops training early, the step reached is reported.
- **Line segmentation at test time:** kraken 7.1.1 `blla.segment` with its default model, text direction horizontal-rl, polygonal reading order, CPU (`segment.py`). This is the segmenter eScriptorium ships, which drew MAKHZAN's polygons before they were corrected by hand. Test crops are cut exactly as training crops are. The reader trains on MAKHZAN's hand-corrected polygons, not on kraken's. That is a threat, measured below by the page-level validation.
- **Page text:** the reader's line reads joined in kraken's reading order, one line per line, with no tags.
- **Where it runs:** gex45 gpu-queue, one task (base read, train, reads); the process exits after each stage.
- **Weights:** `/root/jobs/persian-makhzan-851/run/adapter-final` on gex45 only. They are never pushed to Hugging Face, the repo or any public bucket.

### Validation measures (reported; no route rides on them)

- **Line CER on the 169 validation lines** (MAKHZAN polygons): the base model before training, and the trained reader. CER is edit distance over reference letters after `build_split.py fold()` (ی/ي, ک/ك, hamza seats, ZWNJ and tatweel folded, marks dropped), and also raw NFC.
- **Page CER on the 8 validation pages with kraken lines:** the reader on kraken crops, the page text against the page's MAKHZAN lines in file order. It also gets a per-line CER over kraken lines matched to a MAKHZAN line by polygon overlap ≥ 0.5. This measures the test-time pipeline, segmentation included.
- **Descriptive bar:** "the reader learned Persian manuscript lines" if the trained line CER is ≤ half the base CER and ≤ 15%.

### Arms on the 60 pages (the #864/#921 draw: 30 print, 30 manuscript; one page per book; the same image bytes, sha-checked)

- **(a) `makhzan`:** the trained reader alone, on kraken lines.
- **(b) `makhzan>opus`:** arm (a)'s page text as a draft, corrected by Opus through sealed `claude -p` on the subscription, one page a call. The call gets:
  - the page plus 4 full-resolution strips, as #921's strips arm had them;
  - the live OCR prompt with #921's Persian slot (right column first, hemistich rows right first, dots letter by letter, the scribe's text kept);
  - the draft block of the Paddle>Opus correction template (`paddle-correct-6561/batch/prompt.mjs` `draftBlock`), worded for lines instead of columns.

  One retry on a cut or malformed reply.
- **(c) `two-read`, carried over from #921 and not rerun:** its texts and verdicts under the same item ids, as #921 carried over opus-read.

### Judges and controls (as #921, unchanged)

- **Opus route judge:** `judge.mjs` `judgePrompt`, blind, image attached, one output a call, the same Persian judge note.
- **Gemini 3.8 Flash-low through agy:** on every item.
- **Controls:** one wrong-page control and 3 repeats per arm per cell.
- **Check first:** `paired-arm.mjs check` must pass before any judge call. An arm whose wrong-page control is accepted does not count.

### Bars (decided now)

- **A cell passes for an arm only if both of these hold:**
  - build.py, with this test's rows added to rules.json, picks that arm for the cell (not HOLD): P(acc ≥ 0.8) ≥ 0.9 on the Opus judge, and the hard floor does not block it;
  - the Gemini judge clears it on its own: P(acc ≥ 0.8) ≥ 0.9 under Beta(1 + k, 1 + n − k), which means **≥ 28/30**.
- **Only a passing cell runs step 5:** transcribe its held books under the route the router sets, with `training_data` in the provenance. **Otherwise nothing is written to pages.**
- **Reported either way:**
  - each arm against two-read on shared pages, for both judges, with the noise floor (a difference inside it is not a difference);
  - wrong-text and invented counts;
  - defect rates per 1,000 words (`defect-rate.py`).
- **Qualifiers:**
  - The Opus judge is the corrector's family on arm (b). On manuscripts it fails self-preference (rules.json `judge_validity`), so arm (b) cannot pass on it alone. This is already covered by the both-judges bar.
  - The Gemini judge mostly scored the scribe's own text as misreads on #921's manuscripts (30 of 33 decidable claims false). A fail on Gemini alone is reported as such, with the by-eye caveat, and is still a fail.

### Threats, stated in advance

- **No Persian print in training.** The print cell (23 lithographs, 7 typeset) is out of domain except through the Urdu kitabat. Expect arm (a) to do worse on typeset pages.
- **Segmentation.** kraken's default model on lithographs with diagonal glosses and on two-column verse may merge or split lines, and may order the margins oddly. Arm (a) has no layout tags, so the judge will see margins inline.
- **Small and narrow Persian data.** There are 3,087 training lines after the drops, from 28 documents. One document dominates the validation set.
- **One seed, one run.** There is no variance estimate.
- **Judge validity:** the same as #921. No human Persian reader is in this test.

**Spend:** $0. The owned gex45 GPU, Opus on the Claude subscription (60 correction calls plus the judge calls), and Gemini through agy. No paid API.
