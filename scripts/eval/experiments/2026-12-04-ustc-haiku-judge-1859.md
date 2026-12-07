---
stage: metadata
measure: judged
languages: []
scripts: [Latn]
canons: []
n_books: 452
n_pages: null
verdict: "On the 452 books of the #1804 USTC gate, Haiku on the stripped CLI call shows readers 247 edition-scope numbers against stored Sonnet's 245, never a different number for the same book (0/449), and a blind Opus reader found 40/40 Haiku edition rows not wrong (39 named alone, 1 several-fit; Wilson [91.2–100]), passing the gate's 38/40 bar. Where the two disagree (13 Haiku-only, 11 Sonnet-only), every number either model added was right by eye: each drops right numbers to unsure the other keeps. Sonnet repeated against itself differs at edition scope on 2/99; Haiku against Sonnet on 3/99."
status: adopted
decision: "Haiku may judge the USTC passes that follow #1804, on the stripped call (no tools, no settings, empty folder, short system prompt), with the same rule and screens. The linker flag (--judge-model, model stamped into imprint_check.by and ustc_match.model) waits for job ustc-vis2-write-1804 to release ustc-edition-link.mjs; the diff is on #1859."
feeds: [surface]
landed: ["scripts/eval/ustc-haiku-judge-1859/"]
supersedes: []
superseded_by: null
issue: [1859, 1804, 1858]
router_evidence: "none — a catalogue-link measurement (books.ustc_id), no OCR or translation route"
---
PRIOR ART: `2026-12-04-ustc-edition-gate-1804.md` set the bar (by-eye 38/40 at edition scope) and holds the stored Sonnet verdicts this compares against; `2026-12-04-ustc-candidate-recall-1829.md` measures the candidate search, not the judge. The first Haiku test (200 rows, #1804 comment 7407116585) had no by-eye read and no Sonnet repeat.

## 2026-12-04 · Can Haiku judge USTC edition links in place of Sonnet? (#1859)

**Why.** The #1804 pass cost about one login's week on Sonnet. Derek, 2026-12-04, on the first Haiku numbers: "so haiku".

**Design.**
- Rows: every row of the #1804 gate with candidates (`gate/jfinal.jsonl`, 452, seed gate-1804). The prompt and leaves are rebuilt exactly as the linker builds them (`judge-arm.mjs`, from the first test's `h.mjs`).
- Call, both arms: `claude -p --model <haiku|sonnet> --output-format json --tools "" --strict-mcp-config --setting-sources "" --no-session-persistence --system-prompt "You are a careful bibliographer. Answer exactly as asked."`, prompt on stdin, from an empty folder, with no API key (subscription only). Concurrency 4. The whole JSON envelope of every call is kept.
- Controls: 3 rows each model first. Both parsed; Sonnet reproduced the stored verdict, number, place and printer 3/3.
- Three books had their OCR rewritten after the gate; they are left out of every comparison (n = 449).
- Sonnet repeat: a seeded 100 (`haiku-gate-1859`, ordered by sha256(seed:book_id)) on the same call.
- Scope (`scope.mjs`): verdict, year rule, `imprintCheck` on the leaves the judge saw, `twinOf`, `expectedScope`. Then the pass's screens: the hold regex, the OCR-read holds, the narrow show-through screen of #1858 as ustc-vis2-write-1804 applied it, and the gate's 5 by-eye twins. On the stored verdicts this reproduces the pass's 246 edition rows exactly.
- Blind by-eye (`build-read.mjs`, `score-eye.mjs`): 4 Opus readers saw our page images and the USTC records, never a verdict, a model name or which arm chose what. They read every row where the arms differ at edition scope, then seeded agree rows until 40 Haiku edition rows had a result, plus 3 known controls and 3 decoys. Rows the gate had already read (`byeye-final.json`) were reused only where that reader was shown the very record in question. Each row of this read carries the leaf the reader opened.

**Result.**

| arm | calls | empty / unparsed | same_edition | unsure | other_edition | different_work |
|---|---:|---:|---:|---:|---:|---:|
| Haiku | 452 | 0 / 0 | 355 | 63 | 18 | 16 |
| Sonnet (stored, #1804) | 452 | 0 / 10 | 370 | 55 | 11 | 6 |

| edition scope | on 452 | shown after screens |
|---|---:|---:|
| Sonnet (stored) | 246 | 245 |
| Haiku | 248 | 247 |

- **On 449:** both show the same number on 232. Haiku-only 13 (Sonnet: 4 unparsed, 3 unsure, 2 other_edition, 4 same number but unverified). Sonnet-only 11 (Haiku: 4 unsure, 3 other_edition, 1 different_work, 3 same number but unverified). **Different numbers: 0.** Same verdict and number: 366/449.
- **Yield:** 247 / 245 = 1.01.
- **By eye:** Haiku edition rows 40/40 not wrong, Wilson [91.2–100]. 39 named the record alone. One was several-fit: `6a42532b…` (Bauhin, Basel 1614), where USTC 2145423 and 2536783 differ only by "39" vs "39,[1]" pp. and `twinOf` missed the pair. **Bar 38/40: pass.**
- **Disagreement rows:** Haiku-only 13 → 12 right + 1 several-fit. Sonnet-only 11 → 11 right. Seeded agree rows: 27/27 right. Known controls 3/3; decoys rejected 3/3.
- **Repeat (99 rows):** Sonnet against stored Sonnet: same verdict and number 93/99, edition-scope difference 2/99 (both adds by the repeat, one checked right by eye). Haiku against stored Sonnet: 84/99, 3/99. Haiku against the Sonnet repeat: 84/99, 3/99. Haiku rewords its verdict more often than Sonnet does on a repeat, but at edition scope it moves about as often.

| cost per call | tokens in | out | thinking | s mean (median) | CLI list $ |
|---|---:|---:|---:|---:|---:|
| Haiku (452) | 6,493 | 1,259 | 1,090 | 7.8 (6.9) | 0.0019 |
| Sonnet (100) | 6,474 | 278 | 107 | 4.6 (3.9) | 0.0287 |

- **Meter:** the login's week went 73% → 74% across Haiku's 452 calls, then stayed at 74% after Sonnet's 100 calls and the 4 Opus readers (an integer reading, polled about every 15 min). No other job ran on that login on this box. **That is too little movement to give a ratio.** The CLI's own figure is about 15× in Haiku's favour, but Haiku's figure does not fit list-price arithmetic for its output tokens, so take it as an indication only. On #1804, Sonnet moved the meter about one point per 105 calls.

**Containment.** On `6a4f1bf9…` (Arcus Triumphalis, Vienna 1655), leaf 5 is a blank flyleaf. Its stored OCR and English invent a different book's imprint ("Discursus philologicus … Altdorfi 1652"). Page 5 English withheld; the book was already held. Repair is left to #1858.

**What this does not show.**
- No person looked. The reader is Opus.
- The 40 Haiku edition rows are purposive: all disagreement rows, plus a seeded agree draw. They are not a random draw from Haiku's 247.
- The packet took each leaf's image by hand (`archived_photo` first), not through `getPageSource`. Two of the 36 books read (both seeded agree rows, both read right) have split or cropped pages, so their readers may have seen the whole spread instead of the leaf. The builder now uses `getPageSource`.
- 16 of the 40 reuse gate reads, so their leaf labels live in the gate's `byeye-final.json`.
- The meter cost is unmeasured. Only tokens and the CLI's figure are known.
- One gate only (seed gate-1804). The hidden-book and wider-candidate passes (#1829) may hold harder rows.

**Suggestion, not a result.** Haiku sends 63/452 rows to `unsure`. Asking Sonnet only on those (about 14% of calls) would have recovered 4 of the 11 Sonnet-only rows.

**Files.** R2 `sl-corpus-snapshots/jobs/ustc-haiku-gate-1859/`: `arms-20261204T1415Z.tgz` (every envelope, verdicts, scope.json) and `read-20261204T1415Z.tgz` (packet, answers, eye-rows.json). Results on #1859 (comment 7414051208).
