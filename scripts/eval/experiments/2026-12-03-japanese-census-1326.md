---
stage: metadata
measure: [judged, agreement]
languages: [ja]
scripts: [Jpan]
canons: []
n_books: 997
n_pages: null
verdict: "About 4.3% [3.1-5.6] of the works printed in Japan 1400-1700, about 340 of 7,900, have a complete or substantial English translation of a text composed in Japan. That is three times the six European languages' 1.32%. The two reads disagreed on 1.0% of works, within the European census's range. Japan's frame holds almost no ephemera (9 of 997). The fair European comparison is therefore the 'originals, not ephemeral' column (0.88-4.59%), where Japan sits beside French. Most of the translated works are medieval texts first printed in the 17th century: Nō plays, otogizōshi, Zen and Pure Land writings. Kanbun works by Japanese authors are rarely translated: 1.6% [0.4-3.4], against 8.2% [5.8-10.8] for works in Japanese. Both reads were Sonnet, because the Gemini pool was at 13-16%. The capture estimate is therefore optimistic, and the share is not capture-adjusted."
status: informational
feeds: figure
decision: "No write to any store. Paper C §4.4 gains a paragraph on Japan beside the European table. The WorldCat step-B inputs are ready in worldcat-api-ja/ and need the laptop run, which has the OCLC key. #1310's NIJL frame size is corrected from 11,800 to about 7,900."
superseded_by: null
issue: [1326, 954, 1310]
---
## 2026-12-03 · How much of Japanese print 1400–1700 is in English? (#1326)

<!-- PRIOR ART: scripts/analysis/siku-translation-census.mjs + siku-census-estimate.mjs (the Chinese census: card, two reads, Opus check, Wilson share) and scripts/analysis/translation-gap-paper-954/combined-n.py (origin N/V/E/X, the European rows). The NIJL frame and its API are #1310's (scripts/analysis/catalog-frames-1310/). Scripts: scripts/analysis/japanese-census-1326/. -->

**Why.** Paper C compares how much of each literature's early print is in English. Its six European frames come
from USTC and its Chinese frame from the Siku *Zongmu*. #1310 found the NIJL Kokusho Database (国書データベース)
to be the first non-European catalogue that meets USTC's tests: complete in intent, one row per work, printed or
manuscript, and free to reuse. This census measures the Japanese share on it.

**Frame.** A work is in the frame if (a) a held printed copy (刊) is dated 1400–1700, or (b) the work's own
catalogue date is a printing date in 1400–1700. Fetching all 514,301 detail records would take seven days at the
polite rate, so the list was stratified from the list record alone. The strata were: L, a list date that is a
printing date in the window (4,130 works, 701 fetched); P_win, a printed copy and a list year in the
window (7,557); P_und, a printed copy and no list year (33,720); P_out, a printed copy and a year outside it
(36,384); and NP, no printed copy in the list (432,007). 8,900 detail records were drawn at random within strata
(seed 1326), at one request at a time and at least 1.2 s apart, with #1310's User-Agent. NIJL refused none.

- **The `syear` trap.** NIJL stores a copy's date as a range, and a copy dated only 「江戸」 runs from 1603 to 1868.
  Reading `syear` alone puts every undated Edo print in 1603. Rule (a) takes a copy's year only when its range is
  20 years or less. Before the fix, P_out's in-frame share was 4.3%; after it, 0.6% [0.3–1.1]. #1310's 11,800 used
  the raw `syear`; its note now carries a dated correction.
- **Size.** 7,929 works [7,630–8,229] (per-stratum Wilson); by held printed copies alone (rule a), 6,256
  [5,927–6,586]. In-frame shares were L 100% (60% by rule a), P_win 12.6%, P_und 7.8% and P_out 0.6%. NP had 0 of 500
  in the frame. Its Wilson upper bound, 0.76% of 432,007, would allow about 3,300 more works. The estimator counts
  NP as 0 with no variance, so the frame interval does not cover that.
- **What the frame is.** 970 of the 997 sampled works are dated in the 1600s: printing for sale in Japan begins
  around 1600. NIJL lists works that survive in Japanese collections, so ephemera barely appear (9 of 997 by the
  tags), unlike USTC's 39–64%.

**Census.** 997 works were allocated in proportion to the strata's in-frame size: L 525, P_win 143, P_und 320, P_out
9 (12 planned; the pool had 9). Each card has the title in kanji or kana and Hepburn, the author in both, the NIJL
genre, the first printed year and the number of printed editions. Sonnet tagged each work: kanbun or Japanese,
ephemeral or not, and whether the work is itself a translation into Japanese. Opus re-tagged 50 works. Where both
tagged a work, they never contradicted each other. All their differences (script 5 of 49, ephemeral 6, translation
2) are Sonnet "unclear" where Opus decided. Sonnet left the script unclear for 284 works, which is the weakest tag.

**Instruments.** The brief's instrument A was agy Flash. The Gemini weekly pool stood at 16% at the pilot and 13% at
the main run, below the brief's 40% floor, so A ran on Sonnet too. Both reads are therefore the same model with the
same prompt (`gap-validation-cli-adjudicate.mjs --lang japanese`), and they are correlated. Opus verified every
work that either read flagged (complete, substantial, excerpt or container), every disagreement and every unsure,
blind to which read said what (a seeded coin orders them). It opened the cited pages and assigned the origin: N
(composed in Japan, in Japanese or kanbun), V (a Japanese printing or adaptation of a foreign work that exists in
English), E or X. The pace guard cut the account to about three slots at midday, and the readers were restarted at
lower concurrency so that calls would stop timing out in its queue.

**Pilot (first 99 works).** Binary disagreement 1 of 99 (1.0%; the European census ran 0.9–4.7%), so the run
continued to 997.

**Result.**

| over the frame (7,929 works) | k of 997 | share [bootstrap 95%] | works |
|---|---|---|---|
| any English, any origin | 110 | 11.23% [9.22–13.14] | 890 |
| complete or substantial, any origin | 64 | 6.47% [5.00–7.98] | 513 |
| N (composed in Japan), any extent | 71 | 7.21% [5.64–8.92] | 572 |
| **N, complete or substantial** | **43** | **4.30% [3.08–5.56]** | **341 [245–443]** |

| N, complete or substantial, by | n | share |
|---|---|---|
| kanbun | 246 | 1.59% [0.37–3.40] |
| Japanese (wabun, kana-majiri) | 467 | 8.24% [5.83–10.80] |
| script unclear | 284 | 0.35% [0.00–1.20] |
| ephemeral | 9 | 0 |
| not ephemeral | 988 | 4.34% [3.12–5.61] |
| not itself a translation (tag) | 792 | 5.31% [3.83–6.87] |
| 1400s / 1500s / 1600s | 10 / 17 / 970 | 0 / 6.08% [0–20.32] / 4.31% [3.11–5.60] |
| rule (a) frame only | 780 | 5.10% [3.68–6.65] |

Of the 39 V works, 33 are kanbun printings of Chinese texts, such as the *Shijing*, the *Huangdi neijing suwen*,
the *Wudeng huiyuan* and Mahāyāna sutras. Those are in English as Chinese works. That is why kanbun reaches 18.6% at
any extent but only 1.6% as N. Twelve more works are printed inside a collection whose English covers only other
parts ("container"); the census does not count them. Three stayed unsure.

The 43 N translations are mostly the medieval canon in its first printings: Nō libretti (Keene's *Twenty Plays of
the Nō Theatre*, Tyler, the Fenollosa–Pound *Awoi no Uye*), otogizōshi (*Hachikazuki*, *The Seven Nuns*), Zen and
Pure Land texts (Dōgen's monastic rules, Shinran's letters, Ikkyū's chronicle), Saigyō, and a few early modern
works (*Jinkōki*, Suzuki Shōsan's *Banmin tokuyō*, the anti-Christian *Ha Kirishitan*). Japanese printing's
first century reprinted the classics, much as incunabula did in Europe.

**Agreement and capture.** Over the 997 works the two reads disagreed on translated or not for 10 of 994 (1.01%),
within the European range, and on any flag for 28 (2.8%). Of the 110 works confirmed at any extent, A found 103, B
105 and both 98. Chapman gives 110.35, which would add 0.3%. Because both reads are Sonnet, that capture is
optimistic: a translation that one Sonnet misses, the other is more likely to miss too. The share is reported
without capture adjustment. The WorldCat probe (step B) is the independent check.

**Compared with the other frames.**

| | frame (works) | N in English | share |
|---|---|---|---|
| German | 144,823 | 973 | 0.67% |
| French | 95,806 | 2,189 | 2.28% |
| Italian | 64,620 | 601 | 0.93% |
| Spanish | 58,505 | 328 | 0.56% |
| Dutch | 47,223 | 593 | 1.26% |
| Latin (Renaissance-composed) | 266,593 | 4,248 | 1.59% |
| six European | 677,570 | 8,932 [7,011–11,351] | 1.32% |
| Chinese, whole *Zongmu* | 10,254 | 286 | 2.79% |
| Chinese, composed 1368–1700 | ~5,800 | 0 of 564 | 0% [0–0.68] |
| **Japanese, printed 1400–1700 (NIJL)** | **7,929** | **341 [245–443]** | **4.30% [3.08–5.56]** |
| Japanese, rule (a) only | 6,222 | 317 | 5.10% [3.68–6.65] |

The units differ in four ways. (1) The European rows are works after the split correction of USTC edition records,
and they are capture-adjusted. NIJL rows are already works, and the Japanese share is not capture-adjusted. (2)
USTC dates by imprint. The NIJL frame dates by a surviving printed copy or the catalogue's own printing date, so a
work printed 1400–1700 with no surviving dated copy is missed. (3) USTC counts what was printed, including
ephemera. NIJL counts what survives in Japanese collections, with almost no ephemera. Against the European
"originals, not ephemeral" shares (German 1.65%, French 4.59%, Italian 1.94%, Spanish 0.88%, Dutch 3.27%, Latin
3.04%), Japan's 4.3–5.3% sits with French at the top rather than three times above all. (4) The Japanese frame is
small: a 17th-century print culture of about 8,000 surviving works against 678,000. A small corpus whose canon
Japanology has worked through for a century is easier to cover.

**Cost.** Subscriptions only, no paid API. 1,011 + 1,014 Sonnet reads (some retried), 141 Opus verifications,
Sonnet tags in batches of 25, 50 Opus tags, and 23 Sonnet variant calls. The job's Claude account went from 24% to
33% of its weekly meter, including the job's own session. 8,900 NIJL detail requests, free.

**Limits.** Both reads are the same model. The kanbun/Japanese split rests on a tag Sonnet left unclear for 28% of
works. The NP stratum could hide up to about 3,300 frame works. The European comparison table mixes units as above.
P_out has 9 sampled works (weight 24 each).

**Next.** WorldCat step B. `scripts/analysis/eval-data/translation-gap-paper-954/worldcat-api-ja/` holds 300 blind
negatives, 40 controls and 2,014 planned queries. Its README gives the one laptop command, which needs the OCLC key.

Files: `scripts/analysis/eval-data/japanese-census-1326/` (`tables.md`, `estimate.json`, `census.jsonl`,
`frame-details.jsonl.gz`, the three verdict files, `tag-agreement-opus50.json`). Catalogue data: 国書データベース,
National Institute of Japanese Literature, reused with credit under its terms of use §6.
