---
stage: translation
measure: none
languages: []
scripts: []
canons: []
n_books: null
n_pages: null
verdict: "On a like-for-like frame, Source Library holds about 18,300 distinct works written before 1800 with an English translation (95% CI 17,600–18,900). HathiTrust and the Internet Archive together hold about 9,900 such works in free English (8,800–11,200), or about 13,200 (11,300–15,600) after correcting for what their filters miss: 'more than HathiTrust and the Internet Archive combined' holds (P(they reach ours) < 0.001). All the free libraries we could count together hold about 13,400 (12,000–14,900) as counted and about 16,200 (14,200–18,700) after the recall correction: 'more than all free online libraries together' holds with about 95% probability on the corrected estimate, not with certainty; the most generous bound (23,800) is above us."
status: informational
decision: "None. Replaces the #2152 figures for fundraising. Changing the article copy that still quotes #2102's figures is a separate step (#2290)."
feeds: figure
models: [claude-opus-5-5]
supersedes: [2026-12-10-libraries-compared-2152.md]
superseded_by: null
issue: [2290]
---

PRIOR ART: `2026-12-10-libraries-compared-2152.md` (the union this file re-measures and supersedes), `2026-12-10-free-english-translations-by-host-2102.md` (the HathiTrust and Internet Archive filters, the work key, the m/k dedupe factor, its 30+30 precision and 30 dedupe verdicts, all pooled here), `2026-12-10-only-english-translation-2094.md` and `2026-12-10-latin-second-sample-2121.md` (the works searched by hand, used here as the recall reference). Scripts, packets and verdicts are in the ops repo (see Data).

## 2026-12-11 · Is Source Library bigger than HathiTrust and the Internet Archive, and than all free libraries together? (#2290)

### The question

A fundraising letter wants to say: "Source Library holds more English translations of pre-1800 works than HathiTrust and the Internet Archive combined, and more than all free online libraries together." #2102 and #2152 supported it, but on two weak points. Their counts were works *written* before 1800, while ours was every translated work (20,526) or every work with an edition *printed* before 1800 (16,554). And the widths came from small samples: 30 records for precision, 16 and 23 clusters for dedupe, a WorldCat sample for recall, and no count at all for Wikisource. This file measures both sides on the same frame, with larger samples and a recall reference no filter produced, and says whether each claim holds.

### What counts

As in #2152: an English translation of a work first written before 1800, from any language, free to read in full online (HathiTrust full view `pd`/`pdus`/`cc-*`; Internet Archive not lending-only). The unit is the work: one original counts once, however many translations, editions or volumes.

### Our side, like for like

**Frame.** Books readable in English (`READABLE_IN_ENGLISH_FILTER` in `scripts/lib/page-counts.mjs`), `visible`, `pages_count > 0`, not English originals, grouped by `work_id`: 25,428 books, 20,537 works on 2026-12-11. For 19,253 works the date field `source_work_dates_meta.work.year` is before 1800; for 1,284 it is 1800 or later, or missing. That field was filled mostly from model knowledge and had never been checked.

**Sample.** 150 works drawn uniformly from the 19,253 (seed 20261290), and 30 from the 1,284 (seed 20261291), to catch pre-1800 works the field misdates. An Opus reader saw each record (title, English title, author, edition date, language) and the OCR of the book's first three text pages, with up to 20 works by the same author and 6 with similar titles from the frame. It judged whether the text was first written before 1800, whether it is an English original, and which other `work_id`s are the same work (another edition, volume or part). A work that is one of *m* `work_id`s counts 1/*m*; a fail counts 0. "Unsure" is a fail.

**Results.**

| | n | written before 1800 | duplicate of another `work_id` | mean weight |
|---|---|---|---|---|
| Field says before 1800 (19,253) | 150 | 148 (1 no, 1 unsure) | 16 | 0.928 |
| Field says 1800 or later, or blank (1,284) | 30 | 11 | 6 | 0.328 |

**Our corrected count: about 18,300 works written before 1800, each counted once (95% CI 17,600–18,900).** The date field is almost always right where it says "before 1800". The loss is duplication: 16 of 150 sampled works are another `work_id` of the same work (a second volume of a multi-volume set, a second edition, Barros's *Décadas* split into fifteen Dutch voyage pamphlets). The 1,284 add about 400 back, mostly older works the field dated by a later edition. No work in either sample was an English original. A further 19 of the 150 are collections (a canon volume, a Sammelband of wedding poems); they count as one work each, which understates us.

### Precision and dedupe, re-measured

New seeded samples, excluding every record and cluster judged before, read by Opus readers with the #2102 rules ("unsure" = fail). Each record was opened live: HathiTrust's full MARC record and the volume's live rights from the catalogue API; the Internet Archive's live metadata and the start of the OCR; the TCP header and text start from the partnership's GitHub; the start of each Gutenberg e-text. The new samples are pooled with the earlier ones.

| | new sample | pooled | precision (95% CI) | was |
|---|---|---|---|---|
| HathiTrust | 110/150 | 133/180 | 73.9% (67.0–79.8) | 76.7% (59–88), n=30 |
| Internet Archive | 80/150 | 98/180 | 54.4% (47.2–61.6) | 60.0% (42–75), n=30 |
| TCP | 71/80 | 97/110 | 88.2% (80.8–93.0) | 86.7%, n=30 |
| Gutenberg | 52/60 | 82/90 | 91.1% (83.4–95.4) | 100%, n=30 |

Dedupe (works per cluster, *m/k*): 60 new clusters each for HathiTrust and the Internet Archive, judged as in #2102 and pooled with its 30. HathiTrust 0.71 (n=97), the Internet Archive 0.76 (n=102), the union 0.69 (n=150). The new clusters alone give 0.72 and 0.76, so the earlier factors (0.65 and 0.79) were near.

### Recall against a reference no filter produced

The reference: every English translation found by hand for our works in #2094 (the uniform 200 and the eight language strata) and #2121 (150 Latin works), 175 rows, 161 of them works written before 1800 (two more were dropped because the "English" is the original). For each, an Opus reader searched each host's full holdings (the December 2026 Hathifile, full view; the Internet Archive's search, lending-only marked; the Gutenberg and TCP catalogues), then searched the records the host's filter kept. Recall is: of the works a host holds free in English, the share its filter counted (any translation of the same work counts).

| | holds free | filter counted | recall (95% CI) | #2102, WorldCat reference |
|---|---|---|---|---|
| HathiTrust | 82 | 74 | 90.2% (81.9–95.0) | 85.5% |
| Internet Archive | 105 | 72 | 68.6% (59.2–76.7) | 76.5% |
| HathiTrust or IA | 106 | 80 | 75.5% (66.5–82.7) | — |
| Gutenberg | 33 | 27 | 81.8% (65.6–91.4) | controls only |
| TCP | 40 | 28 | 70.0% (54.6–81.9) | controls only |
| Any of the four | 107 | 87 | 81.3% (72.9–87.6) | — |

Two independent references now agree: the filters find about three quarters to nine tenths of what the hosts hold. What they miss: modern translations uploaded to the Internet Archive with no date or language (a Padma Purana, Conze's *Large Sutra*, Bobik's Aquinas), English inside an anthology or journal (Caplan's preaching tractate), EEBO scans at the Internet Archive that TCP counts but the IA filter does not, and records that never say "translated" (Owen's *Geoponika*). 54 of the 161 works have no free English at any of the four hosts.

### Wikisource, counted

The English Wikisource dump of 2026-12-01 (`enwikisource-latest-pages-articles.xml.bz2`, 3.45 GB, one download, no API) has 4.8 million pages. 3,809 top-level pages carry a header with a translator, or are Wikisource's own translations. The pre-1800 test used the edition year (before 1800), the author's dates or period categories on the Author: page, the work's categories (ancient, medieval, a century before 1800) and dates in the header notes. 889 pages in 805 work keys pass; 2,917 cannot be dated. The positive controls: Jowett's Plato, Virgil, Everard's *Pymander* and Thucydides pass; MacKenna's Plotinus and Holland's Plutarch are among the undated.

An Opus reader judged 40 pass keys (seed 22905) and 30 undated pages (seed 22906): really an English translation of a whole pre-1800 work, the same work as other Wikisource pages, and whether any of the other filters already counts that work.

- Pass list: 34/40 (85%, CI 71–93). 29 of the 34 are already counted at HathiTrust, the Internet Archive, Gutenberg or TCP; 5 are not (Sejong's *Hunminjeongeum*, a Middle Kingdom hymn, the Orchid Pavilion preface, a Kochanowski epigram, Luther's *Vermahnung*).
- Undated: 2/30 pass (Musäus's tales, the *Marseillaise*); the rest are modern (Balzac, Nietzsche, 20th-century laws and constitutions).

**Wikisource holds about 740 pre-1800 works in English translation (CI 500–1,060), of which about 200 (40–430) are not counted elsewhere.** #2152 bounded the second figure at 660; the count is a third of that.

### Results

| Library | Works (95% CI) | Not at HathiTrust/IA | #2152 | Change |
|---|---|---|---|---|
| HathiTrust | 5,360 (4,610–6,140) | — | 5,100 (3,500–6,900) | +5%, CI half as wide |
| Internet Archive | 7,140 (6,010–8,320) | — | 8,100 (5,400–11,000) | −12% |
| **HathiTrust + IA** | **9,950 (8,800–11,160)** | — | 10,300 (7,700–13,100) | −3% |
| HathiTrust + IA, recall-corrected | 13,210 (11,300–15,580) | — | upper bound 18,600 | new |
| TCP (EEBO, ECCO, Evans) | 2,460 (2,240–2,670) | 1,330 (1,050–1,610) | 2,502; new 1,341 | ~0 |
| Project Gutenberg | 730 (660–800) | 86 (54–121) | 835; new 87 | −12% |
| Wikisource (English) | 740 (500–1,060) | 200 (40–430) | bound ≤660 new | counted |
| Google Books | not counted directly | ~6.7% of HathiTrust+IA | ~690 | method unchanged |
| Perseus · 84000 · Sefaria | 798 · 629 · 461 | 0–91 · all · all | same | not re-measured |
| **All free, as counted** | **13,410 (12,040–14,910)** | | 13,900 (11,000–16,900) | −4% |
| **All free, recall-corrected** | **16,240 (14,230–18,670)** | | — | new |
| Free plus paid series, recall-corrected | 16,690 (14,630–19,180) | | 14,300 (uncorrected) | new |
| Generous bound | 23,800 | | 25,900 | −8% |
| **Source Library** | **18,280 (17,580–18,920)** | | 20,526 all / 16,554 printed before 1800 | like for like |

*How the union is built.* As in #2152: HathiTrust + IA, plus Google's share of it, plus the works new at TCP, Gutenberg and Wikisource, plus Perseus (0–91, uniform), 84000 and Sefaria in full, 20,000 draws. **Recall-corrected** divides what the HathiTrust, IA, Google, TCP and Gutenberg filters found by the any-of-four recall (81%), drawn from its own interval; correcting each library by its own recall would count twice the works one filter misses and another catches. HathiTrust + IA alone is divided by their joint recall (75.5%). The **generous bound** takes every interval at its top, recall at its lowest (72.9%), and Google as large as HathiTrust and IA together.

### The two claims

Probabilities are the share of 20,000 paired draws in which the rival reaches our count, each side drawn from its own interval.

- **"More than HathiTrust and the Internet Archive combined": holds.** As counted they hold 9,950 against our 18,280; after correcting for their filters' misses, 13,210. P(they reach ours) < 0.001 either way.
- **"More than all free online libraries together": holds on the best estimate, but not certainly.** As counted, 13,410 against 18,280 (P < 0.001). After the recall correction, 16,240 (14,230–18,670): P(they reach ours) = 5%. With the paid series added, 10%. The generous bound, 23,800, is above us, so "certainly" and "by far" may not be said.

### What fundraising may say

**May say:** "Source Library holds English translations of about 18,000 works written before 1800, more than HathiTrust and the Internet Archive combined (about 10,000, or 13,000 allowing for what our search missed), and by our best estimate more than all the major free online libraries together (about 16,000)." (Measured 2026-12-11.)

**May not say:** "certainly", "by far" or "ever" for the second claim; "the largest library on the internet"; that sacred-texts.com, CText or Google Books were measured directly; any figure without its date. Do not quote 20,526 beside the rivals' figures: theirs are works written before 1800, and 20,526 is every work we translated.

### Limits

- **The recall reference is drawn from our works,** which lean to the obscure. If the filters catch well-known works more often, the recall correction is too large and the rivals' corrected figures too high; that favours the rivals. Two references (WorldCat and this one) agree within their intervals.
- **Wikisource has no recall check.** A translation page without a translator in its header is invisible to the count; the undated pages are judged from 30.
- **Google, Perseus, 84000, Sefaria and the paid series were not re-measured.** Google is still inferred from WorldCat links; sacred-texts.com and CText are still uncounted (Cloudflare refused both in #2152; not retried). The Google Books API was not retried, as the brief required.
- **One reader per item,** Opus (`claude-opus-5-5`) throughout, no second rater. Reader notes flag several hard calls: whether an IA user upload of a modern translation is "free", and whether Barros's fifteen Dutch voyage pamphlets are one work.
- **Dedupe pools per-host draws** for the union factor, which slightly over-weights clusters held at both hosts.
- **Our collections count once.** 19 of 150 sampled works are canon volumes or bound collections of several works; counting their contents would raise our figure.

### Data

Aggregates only here. Scripts, packets, every verdict, the Wikisource extract and pass list, the recall reference with per-host findings, and `estimates_2290.json` are in the private ops repo, `research/translation-coverage-2026-12/libraries-2290/`.
