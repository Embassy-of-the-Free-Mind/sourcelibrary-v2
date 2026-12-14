---
stage: ocr
measure: [judged]
languages: [es, fr, la]
scripts: [Latn]
canons: []
n_books: 60
n_pages: 60
verdict: "Fails the preregistered pooled gate, on yield rather than on wrong text. On 60 pages drawn at random from all 560 stored GPU drafts, gemini-3.1-flash-lite (paid API, thinking 0) behind the lane's write guards wrote 42 pages, and the blind Opus judge accepted all 42: 0 wrong text, 0 invented. The other 18 the guards left unread, so the bar (48/60 accepted, unwritten counted as not accepted) fails at 42/60, and Flash-Lite is not measurably better than the raw draft (+8 pages gained, 9 lost, all 9 of them unwritten pages; 95% CI -15 to +11.7 points). Per cell: JCB pre-1600 French 12/15 (ON by the preregistered per-cell rule), Spanish 1800-1929 13/15 (off: it lost 2 pages to a draft the judge accepted 15/15), French 1800-1929 8/15 (off: 5 handwritten pages refused by both correctors), JCB Latin 9/15 (off). Controls 12/12 rejected, plants 2/2 caught, repeats 1/6 flipped. $0.185 for 60 pages: $3.09 per 1,000 pages at list price, $1.54 on Batch."
status: undecided
decision: "Pooled gate FAIL. By the preregistered per-cell rule, JCB pre-1600 French is recommended ON and the other three cells OFF; switching it on is a DECISION on v3 #1915 (default yes for that one cell). No lane switched, no routing change, no crontab."
feeds: route
supersedes: []
superseded_by: null
issue: [1915]
router_evidence: "none — the European GPU-draft lanes (ocr-filler euro-draft + cli-ocr-lane armc, the JCB campaign) are outside router_cells; the router table is not edited (brief)"
defect_rates: "none — per-page verdicts and defect tags are in results/eurolite-1915-r2/verdicts-opus.jsonl; no defect-rate recheck was run for this round"
---
## 2026-12-07 · Round 2: Flash-Lite correcting GPU drafts on a random sample (#1915)

Part of v3 #1915. Follows `2026-12-07-flash-lite-corrects-gpu-drafts-1915.md` (round 1), whose pages were all ones agy
had got right.

PRIOR ART: round 1 (above). Its corrector call, prompt, write guards (`guardWrite`, mirror-checked 16/16 against agy's
real writes) and judge are reused unchanged. Harness: `scripts/eval/route-judge-6740/eurolite-1915/run2.mjs`.

**Preregistration:** `scripts/eval/route-judge-6740/results/eurolite-1915-r2/PREREG.md`, commit f7cd80b04, pushed before
the first model call.

### Design
- **Frame: every stored GPU draft of the four cells, whatever agy did with it.** Spanish 1800-1929 (286 drafts,
  15 books), French 1800-1929 (184, 69 books), JCB pre-1600 Latin on PERO (60, 60 books; 10 excluded before the draw:
  7 drafts under 30 word characters, which the guards never write, and 3 with no recorded image hash), JCB pre-1600
  French on LightOnOCR (30, 30 books). 15 pages a cell, one per book, seeded. 6 of the 60 were also in round 1.
- **Arms.** The raw draft; draft + image → `gemini-3.1-flash-lite` (one page a call, `thinkingBudget: 0`, temperature 0),
  then the guards. agy's stored correction is reported where it exists: es19/fr19, agy's pilot reply through the same
  guards (a reply was kept for every page agy answered); JCB, only where the cell test wrote it, which it did only for
  judge-accepted reads, so the JCB agy figures are selected toward agy.
- **Judge.** Blind Opus (`claude -p`), one output a call, image attached, 164 calls (163 + one re-judge of a reply that
  did not parse). 60 drafts, 42 Flash-Lite, 41 agy, 12 wrong-page controls (one an arm a cell), 6 repeats, 2 plants.
- **One deviation, recorded in `sample.json`:** for 7 JCB pages with no agy write, the archived image's bytes did not
  match the draft's recorded hash; the provider's image (`photo`) matched 7/7, and was used. Same pages, same draw. No
  read had been made from the old URL: the hash check stopped it before any call.

### Results

| arm | accepted / 60 | written | accepted of written | wrong-text pages | invented | mean fidelity (judged) |
|---|---:|---:|---:|---:|---:|---:|
| GPU draft alone | 43 | 60 | 43/60 | 10 | 3 | 4.10 |
| GPU > Flash-Lite API | **42** [0.58–0.80] | 42 | **42/42** | **0** | **0** | 4.60 |
| GPU > agy (stored; 53 pages) | 41 / 53 | 41 | 41/41 | 0 | 0 | 4.51 |

Per cell (Flash-Lite accepted / 15, Wilson 95%; the preregistered per-cell rule is ≥ 12/15, 0 invented, not more pages
lost to the draft than gained):

| cell | draft | Flash-Lite | written | vs draft (gained / lost) | agy (where stored) | recommendation |
|---|---:|---:|---:|---|---:|---|
| Spanish 1800-1929 | 15/15 | 13/15 [0.62–0.96] | 13 | 0 / 2 | 9/15 (6 no reply) | **off**: the draft was already accepted on every page; the 2 losses are guard refusals |
| French 1800-1929 | 10/15 | 8/15 [0.30–0.75] | 8 | 0 / 2 | 9/15 (15 answered, 6 refused by the guards) | **off**: 5 handwritten pages refused (agy refused the same 5), 1 cut reply, 1 guard refusal |
| JCB Latin pre-1600 (PERO) | 7/15 | 9/15 [0.36–0.80] | 9 | 5 / 3 | 12/12 kept | **off** |
| JCB French pre-1600 | 11/15 | **12/15** [0.55–0.93] | 12 | 3 / 2 | 11/11 kept | **ON** by the rule |

**Every page Flash-Lite wrote, the judge accepted (42/42, Wilson lower bound 0.92).** On those 42 pages the draft was
accepted on 34: Flash-Lite fixed 8 drafts and spoiled none. Every page it "lost" is a page its guards left unread
(18/60, 30%):

| why the page was left unread | pages | draft accepted on them |
|---|---:|---:|
| the #7695 put-back cannot be spliced (a changed number, negation or expansion that is not word-for-word, or spans a tag) | 8 | 5 |
| tagged `<script>handwritten</script>` (fr19; agy tagged the same 5 pages) or `mixed` (2 JCB) | 7 | 3 |
| under 40% of its words are in the draft (0% on one es19 page, 35% on one JCB Latin page) | 2 | 1 |
| reply cut at 16,000 tokens three times (a loop) | 1 | 0 |

On the 24 es19/fr19 pages where agy answered, agy's replies hit the put-back guard 0 times; Flash-Lite's hit it 2 times
on those cells and 6 times on JCB. Flash-Lite changes numbers and negations in ways the guard cannot put back more often
than agy did. Each refused page stays unread in the lane, so the cost is yield, not wrong text served.

**Paired, pooled:** Flash-Lite − draft, 8 gained, 9 lost, −1.7 points (95% bootstrap CI −15 to +11.7), so gate bar 3
fails. Flash-Lite − agy on the 53 pages with agy kept (every es19/fr19 page, with no reply or a guard-refused reply counted
as not accepted, as for Flash-Lite; JCB only where agy's write survives): 5 gained, 8 lost, −5.7 points (CI −18.9 to
+7.5), fidelity −0.09 (CI −0.57 to +0.40). On es19 Flash-Lite beat agy (+5 / −1): agy gave no reply on 6 pages there.

**Controls.** Wrong-page controls: 12/12 rejected with fidelity ≤ 2. Plants: 2/2 caught (one swapped word quoted, one
dropped line rejected without quoting it; the "Latin" plant landed on an Italian-text page of a Latin-catalogued book). Repeats: 1 accept flip in 6, fidelity unchanged, so a one-page difference in a cell of 15 is
within the judge's noise.

### Gate (as preregistered)

| | bar | result | |
|---|---|---|---|
| 1. accepted | ≥ 48/60 | 42/60 | **fail** |
| 2. invented | 0 | 0 | pass |
| 3. better than the draft | CI lower bound > 0 | −15 points | **fail** |
| 4. controls | all rejected | 12/12 | pass |
| **gate** | | | **FAIL** |

### Cost (measured)
60 pages, 61 metered calls (one page took 3 calls and hit the token cap each time: $0.053 of the $0.185). On average
5,506 input and 1,142 output tokens a page; 0 thinking tokens. **$3.09 per 1,000 pages tried, $4.41 per 1,000 written,
list price; $1.54 / $2.21 on Batch.** Without the looping page: about $2.24 per 1,000.

### What it means for the lanes
- **Flash-Lite writes no wrong text.** 42/42 written pages accepted here, 29 written / 27 accepted and 0 wrong text in
  round 1. The quality of what it writes is not the problem.
- **The yield is.** The guards leave 30% of pages unread, and on 9 of those 18 the raw draft was fine. A lane on
  Flash-Lite would leave about a third of its pages for another route.
- **Per cell**, by the preregistered rule: JCB pre-1600 French ON, the other three OFF. The ON sits exactly on the bar
  (12/15 against 12), from a frame of only 30 drafts (lower bound 0.55), and the one repeat that flipped (1 of 6) was an
  accepted Flash-Lite page rejected on a second reading: one judge flip would turn it off. Its 0 wrong text is the
  sturdier half of the result. Spanish 1800-1929 is off only because the raw draft was already accepted 15/15 and the guards
  refused 2 pages, so the corrector adds nothing there on this sample.
- **Out of scope:** changing the put-back guard so a refused page could still be written with the draft's reading;
  Flash-Lite with thinking on; other prompts.
- **Writes:** none to pages. `callGemini` logged 61 `gemini_usage` rows (endpoint
  `scripts/eval/route-judge-6740/eurolite-1915/run2.mjs`), as every metered call does.

### Files
`scripts/eval/route-judge-6740/results/eurolite-1915-r2/`: `PREREG.md`; `recipe.json`; `sample.json` (frame counts,
pages, drafts, prompts, the deviation); `reads/` (every Flash-Lite call: raw reply, tokens, thinking config, $);
`written-lite.json`, `written-agy.json` (what the guards would write, or why not); `packet.json`, `key.json`,
`verdicts-opus.jsonl`; `gate-score.json` (this gate, per cell); `paired-score.json` (paired-arm.mjs).
