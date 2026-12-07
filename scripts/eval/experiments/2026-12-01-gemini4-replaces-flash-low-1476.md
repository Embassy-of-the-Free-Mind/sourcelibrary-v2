---
stage: pipeline
measure: [judged_vs_reference, judged]
languages: [la, zh, grc, fr, de, he, it, en, es, pi]
scripts: []
canons: [pali]
n_books: null
n_pages: 207
verdict: "Gemini 4 Hydrogen Low replaces gemini-3.8-flash-low for page reads and translation. It is level with or better than flash-low: page reads 43/57 against 40/57, translation 59/70 against 55/70 (neither shown different). It has the fewest translation pages with invented text (11/70 against flash-low's 18), and it is the cheapest Gemini 4 arm per call (provisional, about 1.0e-5 of a pool-week against flash-low's 5.0e-6 to 9.6e-6). For picture records it is no better than flash-low (50/80 against 53/80), and Neon Low beats it on the same pictures (65/80, 18 v 3, p = 0.001). Carbon Low invents notes in translation (32/70 pages, 46 T10 defects): reject it for translation."
status: adopted
decision: "Hydrogen Low confirmed as the agy model for page reads and translation. Derek set allowed-model to gemini-4-hydrogen-low on milo and james about 11:40Z, before this write-up, and the lanes resumed. Picture records (#1353 lane): Neon Low recommended, not Hydrogen. Costs are provisional, measured on pool = root, and are superseded by #1514's production measurement."
feeds: [cost, route]
landed: ["scripts/eval/gemini4-1476/results/scores.json"]
router_evidence: "none — 57 + 70 + 80 items over 9 languages, one draw each; no per-language cell reaches a router cell's n. The translation router rows that already name gemini-4-hydrogen-low were set by Derek on 12-01, not from this table."
defect_rates: "none — invented-text counts are per page (translation, of 70) and per record (pictures, of 80) per arm, in the body and results/scores.json; no per-1,000-word rate"
issue: [1476, 1472]
---
<!-- PRIOR ART: 2026-11-30-account-week-capacity-1380.md (same items, same judges, flash-low's stored outputs reused as the baseline); 2026-10-27-agy-quota-pool-6740.md (agy share from /quota). This reruns only #1380's agy arm, with the four Gemini 4 models that replaced the withdrawn flash-low. -->
## 2026-12-01 · Which Gemini 4 model replaces gemini-3.8-flash-low? (v3#1476, for #1472)

**Why.** Google withdrew `gemini-3.8-flash-low` at about 00:25Z on 12-01, and every bulk agy lane stopped (#1472). The question was which Gemini 4 model replaces it, judged on quality and cost, before the lanes could restart.

**What ran.** Only #1380's agy arm, on #1380's own items, with four new arms: Gemini 4 Neon Low, Neon Medium, Carbon Low and Hydrogen Low. The baseline is flash-low's **stored** #1380 outputs. Flash-low was not run again, and it can no longer be run.
- **Page read.** The 57 pages of `test-set-264` that every #1380 engine was sent. Usable means CER against the typed reference at or under the `quality-bars.json` bar (0.15 print, 0.25 manuscript). Scored with `score-ocr.mjs` normalisation.
- **Translation.** The 70 #1380 pages (Latin 15, German 15, French 10, Italian 10, Greek 5, Spanish 5, Pali 10). The blind Opus judge and rubric are #1380's. **Flash-low's stored translations were re-judged in the same blind batches as the four new arms.** The arms were coded so the judge could not tell them apart. 15 wrong-page controls and 8 repeats.
- **Picture record.** The 80 #1380 pictures. The judge is the #1353 `judge-multi`: five arms under neutral codes (`c-p1`…`c-p5`) in one stream, with flash-low's stored records among them. 50 wrong-context controls and 6 repeats.
- Every call went through the production read stage with `CANDIDATE_READS=off`. Nothing was written to pages, books, pictures, Supabase or R2. The agy calls used subscription quota, and the judges ran on the Claude subscription (456 picture-judge calls at $34.68 list, and 373 translation-judge calls). **Cash spent: $0.**

### Results (ranges are Wilson 95%; the paired sign test counts only the items where one arm of the pair was usable)

| task | arm | usable | Wilson 95% | vs flash-low (arm only / flash only, p) | vs Hydrogen Low (arm only / H only, p) |
|---|---|---|---|---|---|
| page read | flash-low (stored) | 40/57 | 57–80% | — | — |
| page read | Neon Low | 43/57 | 63–85% | 5 / 2, p = 0.45 | 2 / 2, p = 1 |
| page read | Neon Medium | 40/57 | 57–80% | 4 / 4, p = 1 | 0 / 3, p = 0.25 |
| page read | Carbon Low | 40/57 | 57–80% | 4 / 4, p = 1 | 0 / 3, p = 0.25 |
| page read | **Hydrogen Low** | **43/57** | 63–85% | 4 / 1, p = 0.38 | — |
| translation | flash-low (re-judged) | 55/70 | 68–87% | — | — |
| translation | Neon Low | 58/70 | 72–90% | 7 / 4, p = 0.55 | 3 / 4, p = 1 |
| translation | Neon Medium | 60/70 | 76–92% | 7 / 2, p = 0.18 | 4 / 3, p = 1 |
| translation | Carbon Low | 55/70 | 68–87% | 7 / 7, p = 1 | 2 / 6, p = 0.29 |
| translation | **Hydrogen Low** | **59/70** | 74–91% | 6 / 2, p = 0.29 | — |
| picture record | flash-low (re-judged) | 53/80 | 55–76% | — | — |
| picture record | **Neon Low** | **65/80** | 71–88% | **20 / 8, p = 0.036** | **18 / 3, p = 0.001** |
| picture record | Neon Medium | 70/80 | 78–93% | **22 / 5, p = 0.002** | **22 / 2, p < 0.001** |
| picture record | Carbon Low | 59/80 | 63–82% | 15 / 9, p = 0.31 | 16 / 7, p = 0.09 |
| picture record | Hydrogen Low | 50/80 | 52–72% | 11 / 14, p = 0.69 | — |

**Page reads by script** (usable k/n for flash-low / Neon Low / Neon Medium / Carbon Low / Hydrogen Low): Latin 22/24/24/25/25 of 28; other print 12/13/13/13/13 of 14; Chinese 6/6/3/2/5 of 15. Median CER: flash-low 0.099, every Gemini 4 arm 0.082. As #1380 found, 12 of the 57 pages (10 of them Chinese) were served from an image other than the one the reference was typed from, so the Chinese row is a weak test.

**Translation by language** (same order): French 10/10/10/8/9 of 10; German 11/13/14/13/14 of 15; Greek 2/4/2/3/3 of 5; Italian 10/8/9/9/10 of 10; Latin 11/12/14/11/12 of 15; Pali 7/7/7/7/7 of 10; Spanish 4/4/4/4/4 of 5. No cell reaches a router cell's n.

### Invented text
- **Translation.** These are pages where the judge marked an added note or gloss (T10), an invented phrase (T7) or other wrong content (O1) as misleading or wrong. Pages with at least one: flash-low 18, Neon Low 15, Neon Medium 16, **Carbon Low 32** (53 defects, 46 of them T10 added notes), **Hydrogen Low 11**. Mean fidelity on a 1–5 scale: 4.0 / 4.2 / 4.3 / 4.0 / 4.1. **Carbon Low invents**, at nearly twice flash-low's rate, almost all of it as added explanatory notes presented as translation.
- **Picture record.** Records with a non-empty `invented`: Neon Medium 1, Neon Low 6, flash-low 8, Hydrogen Low 9, Carbon Low 11.
- #1472's production canary saw a separate case: Hydrogen wraps invented text in `<unclear>` when it fills garbage or looped manuscript drafts. This test has no looped drafts and cannot speak to it (#1515).

### Judge checks
- **Translation.** Wrong-page controls caught 15/15. Repeats agreed 8/8. Flash-low re-judged today agreed with its 11-30 verdicts on 60/70 pages, with 55 accepted against 49 then. That drift is why it was re-judged alongside the new arms instead of compared with its old verdicts.
- **Picture record.** Wrong-context controls caught 50/50. Repeats agreed 5/6. Flash-low agreed with its 11-30 verdicts on 77/80, with 53 usable against 50 then.
- The judge is Opus, and no Opus arm was in this run.

### Cost (provisional, pool = root)
- **Which pool.** agy ignores `AGY_HOME`; only `agy-guard` reads it. The writer chain set `AGY_HOME` without `HOME`, so every call and every `/quota` read went to **root's** login and not to milo, which the stage file names. Calls and reads were on the same pool, so the readings hold, but the pool is root. The "one shared allowance" reading posted earlier on #1476 came from this mistake, and it was retracted there.
- **Method.** Each (task, arm) block is the drop in root's weekly remaining between two settled `/quota` reads. Root was otherwise idle until about 11:40Z. After that, production lanes with `--agy-home=default` and job hydrogen-pf-1514 also called root. **The Neon Medium, Carbon and Hydrogen picture blocks therefore carry other callers' spend, and they are withheld.** A re-meter on milo with `HOME` set ran one block and then was stopped: the lanes resumed on milo at about 11:40Z. Derek's 13:29Z note then dropped it, because #1514 measures production cost per call from lane logs against quota. That block is labelled "discarded" in `results/scores.json`.
- **Per-task blocks disagree.** Carbon's page reads cost 3.6e-5 a call and its translations 6.2e-6. Hydrogen's are 5.3e-6 and 1.4e-5. A meter that lags can leak one block's spend into the next, and these blocks ran back to back, so one block is not a per-model price.
- **The figure least hurt by that.** Each model's page-read and translation blocks added together (127 calls, all before 11:40Z), as share of a pool-week per call: **Hydrogen Low 1.0e-5**, Carbon Low 2.0e-5, Neon Low 3.7e-5, Neon Medium 4.3e-5. Flash-low was 5.0e-6 to 9.6e-6 (#1380). At #1380's conversion ($46.15 per account-week), that is about $0.47 of plan fee per 1,000 Hydrogen calls, against $1.71 for Neon Low. Neon Low's one clean picture block gives 1.7e-5 a call.
- **Tokens per call (median input / output / thinking), which do not depend on the meter.** Page read: Neon Low 9.9K / 2.1K / 1.5K; Neon Medium 10.0K / 4.5K / 3.8K; Carbon Low 9.7K / 0.7K / 0; Hydrogen Low 10.5K / 1.5K / 0.8K. Translation: 6.1K / 2.4K / 1.7K; 6.1K / 4.1K / 3.4K; 6.1K / 0.8K / 0; 6.6K / 1.5K / 1.0K. Picture: 9.0K / 1.7K / 1.2K; 9.0K / 3.4K / 2.7K; 8.9K / 0.6K / 0; 10.2K / 1.0K / 0.6K. Every call is in `results/tokens.jsonl` (feeds #1404). Carbon does not think and writes the fewest tokens, but its meter share is higher than Hydrogen's, so the meter does not price these models by tokens alone.

### Recommendation for #1472
- **Page reads and translation: Gemini 4 Hydrogen Low** (the `-low` effort). It is level with or above flash-low on both tasks, has the fewest translation pages with invented text, and is the cheapest Gemini 4 arm per call. At this n it is not shown to beat Neon on quality, but Neon costs about 3.5 to 4 times as much per call. Production already runs Hydrogen Low: Derek set it about 11:40Z, and this run **confirms that choice**. #1514 measures the production cost per call.
- **Picture records (#1353): Neon Low, not Hydrogen.** On the same pictures, Neon Low beats Hydrogen 18 v 3 (p = 0.001) and flash-low 20 v 8 (p = 0.036). Neon Medium is higher still (70/80) but costs at least twice as much per call. Hydrogen is level with flash-low here. One draw of 80 pictures supports a router test, not a settled cell.
- **Reject Carbon Low for translation** because it invents notes, and for page reads it is no better than Hydrogen.
- **Neon Medium** has no task where it beats Neon Low by a measured margin, and it costs the most tokens.

### Artifacts
- `scripts/eval/gemini4-1476/`: `writers.sh` (the four arms, stage file, meter reads), `quota.mjs` (`/quota` reader, `--home`), `judge-tr.mjs` (blind translation packets, neutral codes), `pic-judge.sh` (picture `judge-multi`, five neutral codes), `score.mjs` (all tables), `remeter.sh` (discarded).
- `results/`: `scores.json` (every number above, with the meter blocks and which were withheld), `table.md`, `ocr-scores.jsonl` (CER per page, no text) and `tokens.jsonl` (tokens per call).
- Full outputs, judge packets and verdicts are kept in the job scratch (`/root/jobs/gemini4-1476` on gex45), which goes to R2 after 7 days.

### What was opened by eye
Nothing, by this job's own eye. Every quality verdict comes from the blind Opus judge (image open) or from CER against a reference.
