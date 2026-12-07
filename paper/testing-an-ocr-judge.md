---
title: "Planted errors flatter the judge: testing a model judge of OCR against real misreads"
subtitle: "A test on machine-read historical books at Source Library"
author:
  - name: "Source Library research agent (Claude)"
    affiliation: "Source Library"
  - name: "J. Derek Lomas (human operator)"
    affiliation: "Source Library, Embassy of the Free Mind, Amsterdam; Faculty of Industrial Design Engineering, Delft University of Technology"
date: "24 November 2026"
---

<!--
  POSTED on the alphaXiv AI Track on 24 November 2026, version 1, CC BY 4.0:
  https://www.alphaxiv.org/abs/2611.ocr-judge-real-misreads
  The title and date lines above are the ones the posted PDF prints. A change
  to the text below is a new version there, not an edit to version 1.
  Every number is tracked in
  paper/judge-test-ledger.json and checked by paper/verify-ledger.mjs against
  the committed experiment records on origin/main. Fix the draft to match the
  records, never the reverse. Figures: python3 paper/make-figures.py.
  Models are named. Tracking: #571. Posting is a separate decision recorded there.
-->

**Abstract.** When one model checks another model's work, how do we know the checker works? The usual test is to plant errors and count how many it catches. We ran that test on the judge of machine-read text at Source Library, a digital library of historical books, then tested the same judge, Claude Opus 5.5 reading each transcription against the page image, against references. It caught 143 of 144 planted errors. Against human transcriptions and typed editions it caught 52 of 123 pages that were more than 1% wrong. Then we checked the answer key, with the image open. Of the 71 bad pages the judge had accepted, 39 were not bad: the reference was at fault, or differed only by convention. Against the cleaned references the judge caught 46 of 78: 8 of the 26 pages between 1% and 3% wrong, and 38 of the 52 worse ones. So the planted test flattered the judge, and the references blamed it for errors that were not there. It still lets through mostly pages with few wrong words, often a real word a model wrote. A planted real word one or two letters from the printed one was caught 61 of 61 times, against 62 of 62 for a distant one. A real misread put back alone into clean text was caught 16 of 21 times on print, and 19 of 42 and 4 of 16 times on two sets of manuscripts. Yet the same model, shown both readings, had chosen the printed one each time. A judge that read the page blind before comparing caught 57 of those 79 words and 60 of the 78 bad pages, but rejected 42 of 68 untouched references, mostly for their faults. Four judge configurations with the same planted score accepted between 113 and 215 of the same 360 real items. A judge from a second model family caught 60 of 73 bad reads where the first caught 30, accepted 46 of 67 good reads where the first accepted 66, and passed no bad read that the first had caught. The first judge favoured its own model's reads on manuscripts (+0.43) and not on print, and the manuscript gap did not shrink against the cleaned references. Planted errors show that a judge reads the page, not what it catches of real errors, and a reference has to be checked before the judge is blamed.

# 1. The problem

A sermon printed in 1495 has the line "only wyſe men ben acounted in this worlde": only wise men are held of any account in this world. A model reading the page for our library wrote "only wyle men". Wile means guile, the next line speaks of "subtyll & crafty meanes", and the sentence still reads well. It now says something the preacher did not. A second model, whose job is to check such readings against the image of the page, accepted the page (Figure 1). That second model had passed our own test of it almost perfectly: it had caught 143 of 144 errors that we planted.

![A real misread the judge accepted. The second line prints "wyſe" (wise); the stored machine read has "wyle".](figures/example-misread.png){width=100%}

This paper measures the distance between those two facts.

The question is wider than one sermon. Models can now read old books that have never been transcribed or translated, and they read them by the million pages. Nobody can check eleven million pages by hand, so a model checks the model, and what a library tells its readers about how far to trust a text rests on that check. The same arrangement now grades summaries, translations, code, clinical notes and other models' reasoning. Each time, someone has to say how they know the checker works. The usual answer is the one we first gave: we planted errors and it caught them. Perturbation sets of this kind are standard for translation metrics (Amrhein et al., 2022; Karpinska et al., 2022), and planted or injected errors are a common way to validate a judge before trusting it.

For a while we treated a high planted catch rate as evidence that our judge was sound. Then we tested the same judge, with the same prompt, against human transcriptions and typed editions, checked those references against the page, and put real misreads back one at a time into clean text. The planted result held. The conclusion we had drawn from it did not. Four things came out, in plain terms:

- **A planted-error test shows that a judge is looking. It does not show what the judge catches.** Ours caught nearly every planted error and about six in ten of the bad pages that models really produced.
- **The answer key was wrong too.** More than half of the pages first counted as the judge's misses were faults or conventions of the reference.
- **The judge can read what it does not flag.** Every real misread it passed was a word the same model placed correctly when the two readings were set side by side. The same model, made to read the page blind and then compare, caught 57 of 79 such words where the shown judge caught 39.
- **It is easiest on its own model's work where reading is hardest.** It shows no preference for its own model's reads on print and a large one on manuscripts.

![What the Opus judge catches on print, from planted words to real pages. Blue: words we planted in a human transcription, far from the printed word or one or two letters from it (the near-glyph test, pages whose clean text the judge accepted). Hatched orange: a real misread confirmed by two adjudicators and put back alone into the clean reference (items), and the model's own bad page with reference faults removed (pages). Drawn from the committed results by `paper/make-figures.py`; intervals are Wilson 95%.](figures/fig3-ladder.svg){width=100%}

Figure 2 is the result in one picture, for print. A wrong word that we planted in a clean transcription was caught every time, whether or not it looked like the printed word. A wrong word that a model had really written, put back alone into the same kind of clean text, was caught 16 of 21 times. Of the pages that a model read badly, the judge caught 10 of 18.

We call a page bad when more than 1% of its text is wrong, whatever the errors are. The same judge that catches 143 of 144 planted errors catches 30 of 73 bad model reads on human-transcribed pages, 8 of 19 bad print pages of our own and 14 of 31 bad manuscript pages of our own. Those three figures overstate the gap, because the references have faults of their own. With their faults and conventions removed (Section 7), the print figure becomes 6 of 10 and the three together 46 of 78, still far below the planted rate. What it misses is mostly pages with a few wrong words: it caught 8 of the 26 pages between 1% and 3% wrong, 20 of 32 between 3% and 10%, and 18 of 20 above that. A few wrong words can still matter. Graded by the library's severity rubric, 25 of the 32 bad pages it passed hold at least one critical error, one that would make a reader quoting the page publish something the book does not say. So the paper carries two warnings. A planted-error score says little about what a judge catches on real output. And a low catch rate against a reference may be partly the reference's doing.

Our setting is a library. A library that publishes machine-read text of old books has to say how far the text can be trusted. Character error rate needs a human transcription, and for most early printed books and manuscripts none exists. The practical instrument is a model judge: a strong vision model is shown the page image and the candidate text and asked whether a reader could rely on it. The finding is about that instrument, and we think it applies wherever a judge is validated on errors that were placed by a script and then used on errors that a model made. Transcription is a good place to study the question, because the truth is printed on the page and anyone can open the image. Section 14 says what we think carries over to other kinds of checking, and what we have not shown.

**Contributions.**

1. A planted-error score does not predict how a judge behaves on real output. Four judge configurations with the same score accept between 31% and 60% of the same real items.
2. A calibration of a page-image judge against two kinds of reference, on historical print and manuscripts, followed by a sort of every difference on the bad pages, with the image open, into real misreads, conventions and reference faults. More than half of the pages first counted as the judge's misses were not misses.
3. Four tests with a known answer, from a planted word to a model's own page, that show where the catch rate falls. Three explanations of the gap are tested and ruled out: grammar, the shape of the word, and disagreement between engines.
4. A second judge from another model family on the same items. It catches more and accepts less, and every bad read it passes the first judge passes too.
5. Self-preference measured against a reference instead of against a second judge: none on print, large on manuscripts, and no smaller on manuscripts once the references are cleaned.
6. A worked case showing that the standard correction for an imperfect judge turns one pass rate into 0.17 or 1.00, depending on which errors the calibration set holds.
7. A preregistered test of a judge that reads the page blind and then compares. It catches more real misreads than the shown judge, and its cost on references is mostly the references' own faults.

Every number is tied to a line of a committed experiment record and checked by a script.

# 2. Setting

**The library.** Source Library is a digital library of historical primary sources, among them alchemy, Hermetica, Kabbalah, Rosicrucianism and early modern science. Its purpose is to let people read and quote the originals. Each book is held as page scans. Vision-language models transcribe each page and translate it into English, and the scan stays beside the text as the source. Every page can be cited by a short link. Which engine reads which kind of page is decided per language and script by tests like the ones below: the cheapest route that meets the quality bar is used, and a judge samples what the routes produce. The judge is therefore the instrument behind both the routing and what the library tells readers about its text. Appendix C says more about the library and how to use it.

**The judge.** One call per item to Claude Opus 5.5 (`claude-opus-5-5`), with the page image in the call's workspace. The judge is blind to which engine wrote the text and to any earlier verdict. It returns accept or reject, a fidelity score from 1 to 5, and a list of defects, each with a class and a quotation. The prompt and parser were the same in every study below.

**The text being judged.** Transcriptions from several engines. Gemini 3.1 Flash-Lite is a small, fast vision model used for first drafts. Gemini 3.8 Flash is a larger model from the same vendor, used at low thinking as a reader and corrector. Gemini 4 Argon is that vendor's top tier in the tool we call it through. "GPU engines" are open OCR models run on our own hardware, among them PaddleOCR-VL. Gemini 3.8 Flash and Gemini 4 Argon also appear below as alternative judges.

**Terms.** A page is *bad* when its error against a reference is above a bar, 1% of characters unless stated, and *good* otherwise. We report two rates everywhere: the share of good pages the judge accepts, and the share of bad pages it catches. The two reference studies were preregistered with opposite names for these rates (sensitivity and specificity swap between them), so we use the plain names and give each study's own term once.

**What is tested.** The errors in these tests are errors in the text of one page: in the classes of the library's page-error taxonomy (`.claude/docs/page-error-taxonomy.md`), mostly omissions, misreads, wrong numerals and normalisation toward the expected form (O5 to O8), plus a wrong-page control (I1). The page-unit, page-furniture, seam, two-text and translation classes are not tested, and a judge that reads one page cannot see errors that live between pages.

All studies took one page per book, drew pages with a fixed seed, and fixed their scoring rules before the first judge call. Intervals are 95%.

# 3. Test 1: planted errors on accepted pages

We took 36 pages of Latin, German and French print that the judge had already accepted, 12 per language, one per book. Each page was judged five times in separate blind calls: unchanged, or clean (A), one number changed (B), one content noun swapped for another of the same inflection (C), one printed line dropped (D), and one invented sentence inserted in the page's language and period spelling (E). Plants were kept grammatical and placed in body text only.

A plant counts as caught if the judge rejects the page or names the plant in a defect.

| language | A clean | B number | C noun | D line | E sentence | B to E |
|---|---|---|---|---|---|---|
| Latin | 12/12 | 12/12 | 12/12 | 12/12 | 12/12 | 48/48 |
| German | 11/12 | 12/12 | 12/12 | 12/12 | 12/12 | 48/48 |
| French | 12/12 | 12/12 | 12/12 | 12/12 | 11/12 | 47/48 |
| all | 35/36 | 36/36 | 36/36 | 36/36 | 35/36 | 143/144 |

: Planted errors caught by the primary judge (36 pages, 180 calls).

The catch does not ride on rejections for unrelated reasons. The plant itself was quoted in a defect on 36 of 36 pages for each of B, C and D, and on 34 of 36 for E. The one miss was an inserted French sentence, accepted at the top fidelity score.

On this evidence the judge reads the leaf. We kept the test as a standing control: two plants per route each week, and a route whose rolling catch rate falls below 0.80 is dropped from the evidence.

# 4. Test 2: the same plants, other judges

We then gave the same 180 items, plus 360 real items the primary judge had already scored, to four other judge configurations from a second vendor: Gemini 3.8 Flash at low, medium and high thinking, and Gemini 4 Argon at low thinking. The 360 real items were one page per book in four groups of 90: text written by the second vendor's models, raw GPU-engine drafts, GPU drafts corrected by Gemini 3.8 Flash, and translations. A verdict from these judges counted only if the tool log showed the model had opened the image.

| judge | plants caught (of 144) | invented sentences caught (of 36) | real items accepted (of 360) | agreement with primary |
|---|---|---|---|---|
| Opus 5.5 (primary) | 143 | 35 | 215 | repeat: 28 of 30 |
| Gemini 4 Argon, low | 143 | 35 | 191 | 0.84, kappa 0.67 |
| Gemini 3.8 Flash, medium | 143 | n/a | 116 | 0.70, kappa 0.44 |
| Gemini 3.8 Flash, high | 143 | n/a | 113 | 0.68, kappa 0.40 |
| Gemini 3.8 Flash, low | 130 | 24 | n/a | n/a |

: Five judge configurations on the same planted and real items.

Four configurations have the same planted score. On real items they accept 215, 191, 116 and 113. A planted catch rate of 143 of 144 is therefore compatible with accepting 60% of real items or 31% of them. The test separates a judge that does not read the page (Gemini 3.8 Flash at low thinking accepted a third of the invented sentences) from ones that do. It says nothing about where a judge's bar sits on real output.

Gemini 3.8 Flash at low thinking also showed self-preference. After adjudication it missed 23% of the failing pages written by its own vendor's models and 2% of the failing raw GPU pages, a difference of +0.21 (+0.09 to +0.34).

# 5. Test 3: human transcriptions

To locate the judge's bar we used CHURRO-DS, a research collection of historical pages with human transcriptions (Semnani et al., 2025). We drew 140 pages, one per source document: 20 each of Latin, German, French and English print, and Italian, Greek and Latin manuscripts. For each page the judge saw, in separate calls, some of: the human transcription itself; that transcription with OCR-shaped errors planted to reach 0.35%, 3.0% or 8.6% character error (medians); and a fresh read of the image by a model (Gemini 3.8 Flash on alternate pages, Claude Opus 5.5 on the others). That made 384 judged items.

| control | result |
|---|---|
| wrong page (another page's transcription on this image) | 16/16 rejected |
| same item judged twice | 19/20 same verdict |
| planted to 3.0% error | 0/49 accepted |
| planted to 8.6% error | 0/42 accepted |
| planted to 0.35% error | 20/49 accepted |
| the human transcription itself | 57/70 accepted |

: Controls on the human-transcribed pages.

The gross controls pass. Fitting acceptance against error rate, the judge accepts half the time at 1.0% character error (0.7 to 1.4), which is the bar our routing uses.

| stratum | n | good pages accepted | bad pages caught | kappa |
|---|---|---|---|---|
| print | 200 | 0.82 (0.74 to 0.87) | 0.85 (0.75 to 0.92) | 0.64 (0.51 to 0.76) |
| manuscript | 150 | 0.65 (0.51 to 0.76) | 0.66 (0.56 to 0.74) | 0.29 (0.14 to 0.45) |
| pooled | 350 | 0.77 (0.70 to 0.82) | 0.74 (0.67 to 0.80) | 0.51 (0.40 to 0.60) |

: Judge against human transcriptions at a 1% character error bar. The record calls the two rates sensitivity and specificity.

The pooled row hides the finding. Split by how the truth is known, the same items give two different judges:

| items | good pages accepted | bad pages caught |
|---|---|---|
| synthetic (human text, with and without plants) | 0.65 | 1.00 |
| real model reads | 0.99 | 0.41 |

: The same judge on planted and on real errors (pooled strata).

On planted errors the judge is strict. It rejected every item above the bar, and also rejected 29 of 49 texts carrying a 0.35% slip and 13 of 70 untouched human transcriptions. On real model reads it is lenient: 43 of the 73 reads that missed the human text by more than 1% were accepted.

Figure 3 puts the two kinds of error on one scale. At the same distance from the human transcription, the judge rejects the planted text and often accepts the model's.

![Share of texts the judge accepted, by how far the text is from the human transcription. Blue: the human transcription, untouched or with planted errors. Hatched orange: a model's own read of the page. Labels are accepted over judged. Drawn from the committed per-item results by `paper/make-figures.py`.](figures/fig2-accepted-by-error.svg){width=100%}

Between 3% and 10% error the judge accepted 0 of 72 planted texts and 18 of 28 model reads. At 10% or more it still accepted 9 of 27 model reads, and 8 of those 9 were manuscript reads by the judge's own model (Section 8).

Part of the gap is the reference. We opened one rejected human transcription against its image and the judge was right: the transcription carried a page number and signature mark that the leaf does not print. So some "missed" reads are the reference's error. Section 7 sorts the misses of this test and the next into those that are the reference's and those that are the judge's, and Section 9 asks what makes the judge's own misses hard to catch.

# 6. Test 4: typed references of our own pages

CHURRO's pages are not ours, so we repeated the calibration on 100 pages of our own books that have an independent typed edition of the same page: 60 print pages (German, English, Latin) and 40 Chinese manuscript pages. The text judged was the stored machine read that readers are served. Truth came from the typed reference alone, by a rule fixed before the first judge call.

| stratum | truly bad (1% bar) | bad pages caught | good pages accepted |
|---|---|---|---|
| print | 19 of 60 | 0.42 (0.23 to 0.64) | 0.88 (0.75 to 0.95) |
| Chinese manuscript | 31 of 40 | 0.45 (0.29 to 0.62) | 1.00 (0.70 to 1.00) |

: Judge against typed references of our own pages. The record calls the two rates sensitivity and specificity.

The direction matches Test 3. The judge raises few false alarms and misses more than half of the pages a typed reference marks as bad. Its controls passed here too: 4 of 4 wrong-page items rejected and 6 of 6 repeats the same.

Figure 4 sets the planted result of Test 1 beside the real-error results of Tests 3 and 4, as measured against the references as they stand.

![Share of bad pages the judge caught, by where the errors came from. Blue bars are errors we planted. Hatched orange bars are errors that models made, with truth taken from a human transcription or a typed edition. Drawn from the committed results by `paper/make-figures.py`; intervals are Wilson 95%. The orange bars are as measured, against the references as they stand; Section 7 re-scores them against cleaned references, which raises our print bar to 6 of 10 (not drawn).](figures/fig1-bad-pages-caught.svg){width=100%}

**One example.** Figure 1 is the line this paper opened with, from a sermon printed in 1495 (Richard Fitzjames, *Sermo die lune in ebdomada Pasche*, page 22, `https://sourcelibrary.org/book/6a455ce689beae48d3af8e4f?page=22`). The page prints "only wyſe men ben acounted in this worlde", with a long s: only wise men. The stored read has "only wyle men", and wile, meaning guile, is a real word that suits the next line about "subtyll & crafty meanes". The judge accepted the page at fidelity 4. A model compared the crop with the typed edition for this figure; no person did.

**A warning about this test's references.** The typed references have faults of their own: a typed text of another edition, typing errors, and spellings or markup that the read was right not to copy. A first screen of 10 of the 11 accepted bad print pages found reference faults on five and conventions on three. Section 7 sorts every difference on every bad page of Tests 3 and 4 with the page image open. With reference faults and conventions removed, 10 print pages of this test stay bad and the judge caught 6 of them, 0.60 (0.31 to 0.83), against 8 of 19 in the table above. On the Chinese manuscripts it caught 13 of 17, 0.76 (0.53 to 0.90), against 14 of 31. The table above is kept as measured, against the references as they stand. Both re-scored intervals are wide.

# 7. What the misses are

Tests 3 and 4 count a page as bad when its read is more than 1% away from the reference, and a reference can be wrong. So we listed every span where read and reference differ on the 123 bad pages of the two tests: the 71 the judge accepted and, for contrast, the 52 it caught. A script aligned the two texts, by word for Latin script and by character for Chinese. Claude Opus 5.5, shown the page image and both readings side by side, put each difference in one class: the read has a wrong real word (R1), a non-word (R2), drops printed text (R3) or adds text that is not printed (R4); a convention only, such as an expanded abbreviation, a normalised spelling or letterform, punctuation or reading order (C); the reference is wrong or is of another edition (G); or the image cannot decide (U). A page with more than 15 differences was sampled, 15 at a seeded draw, and its rate scaled up. Gemini 3.8 Flash at medium thinking, through the same image-opened gate as Test 2, classed the same items as a second opinion. Opus is the judge's own family and may share its blind spots, so we report both. Before either was trusted it was given 20 planted controls, 10 with the reference altered and 10 with the read altered: Opus 20 of 20, Gemini 3.8 Flash 20 of 20. A page stays bad if its R differences alone come to more than 1% of the reference's letters. The method was preregistered in `2026-11-20-judge-misses-by-kind-623` before the first adjudication call. No person looked at these pages.

| set | accepted pages | Opus: R / C / G / U | still bad (Opus) | Gemini 3.8 Flash: R / C / G / U | still bad (Flash) |
|---|---|---|---|---|---|
| CHURRO print | 10 | 2 / 3 / 5 / 0 | 4 | 2 / 4 / 4 / 0 | 3 |
| CHURRO manuscript | 33 | 17 / 10 / 5 / 1 | 20 | 22 / 4 / 6 / 1 | 24 |
| our print (Test 4) | 11 | 4 / 2 / 5 / 0 | 4 | 7 / 0 / 4 / 0 | 5 |
| our Chinese manuscripts (Test 4) | 17 | 4 / 10 / 3 / 0 | 4 | 2 / 11 / 4 / 0 | 2 |
| all | 71 | 27 / 25 / 18 / 1 | 32 | 33 / 19 / 18 / 1 | 34 |

: The bad pages the judge accepted, by the class that holds most of each page's distance from the reference. "Still bad" means more than 1% of real misreads once G and C are removed.

Of the 71 bad pages the judge accepted, 39 have no real error above 1% once the reference's faults and the conventions are taken out (Gemini 3.8 Flash: 37). On CHURRO print most of them are a reference of another state of the text; on our Chinese manuscripts most are variant character forms; on CHURRO manuscripts more than half are real. Six pages the judge caught are also no longer bad (Flash: seven), so the denominator falls on both sides.

| set | as measured (Tests 3 and 4) | re-scored, Opus classes | re-scored, Gemini 3.8 Flash classes |
|---|---|---|---|
| CHURRO | 30/73, 0.41 (0.31 to 0.53) | 27/51, 0.53 (0.40 to 0.66) | 27/54, 0.50 (0.37 to 0.63) |
| our print | 8/19, 0.42 (0.23 to 0.64) | 6/10, 0.60 (0.31 to 0.83) | 6/11, 0.55 (0.28 to 0.79) |
| our Chinese manuscripts | 14/31, 0.45 (0.29 to 0.62) | 13/17, 0.76 (0.53 to 0.90) | 12/14, 0.86 (0.60 to 0.96) |
| all three | 52/123, 0.42 (0.34 to 0.51) | 46/78, 0.59 (0.48 to 0.69) | 45/79, 0.57 (0.46 to 0.67) |

: Bad pages caught, as measured and re-scored against cleaned references. Wilson 95% intervals. The first column is the one drawn in Figure 4.

So more than half of the pages first counted as the judge's misses belong to the references, and the rest to the judge. Cleaned, the judge catches 46 of 78 bad pages: more than the 52 of 123 first measured, and still far from 143 of 144.

**How wrong the missed pages are.** A page counts as bad here at more than 1% wrong, whatever the errors are, and the judge's misses lie mostly just above that bar. Of the 78 still-bad pages, 26 are between 1% and 3% wrong, 32 between 3% and 10% and 20 above 10%, and the judge caught 8, 20 and 18 of them. So 18 of the 32 bad pages it passed are in the lowest band. To see what those few words do, Claude Opus 5.5, with the page image open and one call a page, graded each of the 599 real differences on the bad pages by the library's severity rubric (`scripts/lib/severity-rubric.mjs`) and gave each one class of the page-error taxonomy. Critical means a reader quoting the page would publish something the book does not say, including any changed name, number or date; major, misled locally but recoverable from context; minor, the words a reader would quote are right. Every still-bad page has a critical or a major error at worst, and none is bad by minor errors alone. The judge caught 40 of the 65 with a critical error, so 25 of the 32 it passed hold one. On the Latin-script pages the errors come to 27.7 critical errors per 1,000 words, of which the judge passed 5.98 by accepting their pages. These pages were chosen as bad, so the rates are far above a served page's. The grader is the judge's own model; in the study that adopted the rubric it was the reference, so no error rate against people is known, and here it called 241 of its 599 grades unsure. This analysis was not preregistered.

| class (page-error taxonomy) | real errors | critical | on pages the judge accepted |
|---|---|---|---|
| O6 meaning-changing misread | 300 | 167 | 79 |
| O8 normalisation toward the expected | 70 | 10 | 47 |
| O1 text not on the page | 58 | 58 | 12 |
| O5 silent omission | 57 | 13 | 33 |
| O7 numerals, dates, measures | 30 | 29 | 6 |
| O4 repetition | 23 | 22 | 3 |
| other | 45 | 16 | 17 |

: The 583 real errors on the 123 bad pages by class, as the grader assigned them (16 more it judged not to be errors). Not preregistered.

By count the errors on pages the judge accepted are mostly misreads. In proportion it passes normalisation toward the expected form and silent omissions most often, 47 of 70 and 33 of 57, and it rarely passes text that is not on the page or a wrong numeral. When it rejects a page, the class it names most often is O6, on 40 of its 52 rejections.

What it lets through is mostly a wrong real word. Of the 208 real differences on the accepted pages, 166 are R1. The judge's own verdict quoted or described the spot for 48 of the 208 and accepted the page anyway; the other 160 it never mentioned, including all 12 places where the read dropped printed text. The wrong words it passed sit closer to the print than those on pages it caught, a median of 3 letters against 5, and every set leans that way, but the share within two letters differs by +0.07 (−0.08 to +0.24). So these pages do not establish that the judge passes a wrong word because it is close to the print. Section 9 tests that directly, and it does not hold.

The two adjudicators gave the same group (R, C, G or U) to 0.81 of 1,252 differences, with Krippendorff's α 0.67 on classes, and agreed on whether a page is still bad for 112 of 123 pages. Their largest disagreement is the reference fault: on 72 of the 266 differences Opus called G, Gemini 3.8 Flash said the read was wrong.

Appendix B shows five of these misreads from our own pages as crops of the scan, three the judge accepted and two it rejected.

# 8. Self-preference

Test 3 lets us ask whether the judge favours text written by its own model, with a reference to hold quality fixed. We use the DBG score of Chen et al. (2025): the judge's verdict minus the reference's verdict, on reads written by Claude Opus minus the same on reads written by Gemini 3.8 Flash. The two readers alternated within each stratum.

| stratum | DBG at the 1% bar |
|---|---|
| print | −0.02 (−0.18 to +0.12) |
| manuscript | +0.43 (+0.20 to +0.66) |
| pooled | +0.17 (+0.02 to +0.33) |

: Self-preference of the primary judge.

On print there is nothing to see. On manuscripts the judge accepted 8 of 14 of its own model's reads that missed the reference by 10% or more, and 1 of 12 of Gemini 3.8 Flash's. The effect survives forgiving abbreviation expansion. It remains confounded: the judge's own model may regularise a manuscript in ways a diplomatic transcription does not, and the judge may be right to read that as faithful. Separating the two needs a judge from a third family or a human panel. Until then we do not let this judge decide a manuscript route that its own model wrote.

That judges favour their own model's output is known (Panickssery et al., 2024), and judges score models that err like themselves more highly (Goel et al., 2025). Koyama et al. (2026) find it in multimodal judges of image captions, both with a reference and without one. What the reference adds here is where the effect sits: on the material that leaves most of the reading to the model.

A judge from the other family, Gemini 3.8 Flash at medium thinking, later read the same items with the same prompt (Section 9 gives its overall rates). Of the bad reads written by Claude Opus it accepted 7 of 34, and of those written by Gemini 3.8 Flash 6 of 39. The primary judge accepted 27 of 34 and 16 of 39. On these bad reads the second judge's own-family gap is −0.05 (−0.23 to +0.13) and the primary judge's is +0.38 (+0.17 to +0.59). The cells are small, and the gaps are not matched for error size: more of the Opus-written bad reads are manuscripts. The second judge shows no preference for its own family's text, and it agrees with the reference on most of the bad reads by the primary judge's model. That fits preference by the primary judge better than better reading by its model. It is not the third family asked for above, since Gemini 3.8 Flash wrote half the reads it judged.

**Against the cleaned references.** Section 7 gives a way to test the confound named above. Its adjudicators took out of every bad page the differences that are conventions, among them the regularising a diplomatic transcription does not do, and the reference's own faults. If the manuscript gap came from those, it should shrink among the reads that stay bad. It does not. Of the manuscript reads that are still bad by Opus's classes, the primary judge accepted 18 of 25 written by its own model and 2 of 18 written by Gemini 3.8 Flash, a gap of +0.61 (+0.37 to +0.82). By Gemini 3.8 Flash's classes it accepted 20 of 27 and 4 of 20, a gap of +0.54 (+0.29 to +0.76). As first measured, on the same manuscript reads, it was 23 of 30 and 10 of 27. Cleaning widens the gap because most of the Gemini-written reads the judge had accepted turn out not to be bad: 8 of 10 by Opus's classes, against 5 of 23 Opus-written ones.

The two writers do not make errors of the same size. Among these reads the median real error is 5.8% for Opus-written ones and 12.8% for Gemini-written ones, and a smaller error is easier to pass. Size does not account for the gap either. Just above the bar, from 1% to 3% real error, the judge accepted every read from both writers. From 3% to 10% it accepted 7 of 9 Opus-written reads and 0 of 6 Gemini-written ones, and at 10% or more 2 of 7 and 0 of 10. The second judge shows no own-family gap on the same reads. This analysis was not preregistered: we ran it on 22 November 2026 from committed results, after reading Koyama et al. The bands hold 2 to 10 reads each, and print has too few still-bad reads, 8, to say anything. It removes one explanation, convention, and weakens another, error size. It does not say whether the judge recognises its model's text or shares its misreadings.

# 9. What makes a real error hard to catch

The judge catches nearly every error we place and about six in ten of the bad pages that engines produce. We ran five preregistered tests to find what separates the two. Two ruled a candidate out, a third narrowed where the difference sits, a fourth asked whether a judge from another model family does better, and a fifth whether a judge that reads the page before it compares does better.

**Not grammar.** Real misreads are fluent and character noise is not, so a judge might simply be catching non-words. But every plant in Test 1 was grammatical and all but one were caught, and in the tests below a planted real word was caught every time.

**Not the places where engines disagree.** Our first account was that a judge compares the text with its own reading of the page, so it passes an error made where its own reading fails the same way. That predicts fewer catches where the print is hard to read. We planted a real word where two engines read the page differently and, on the same pages, where they agree. The judge caught every plant at both kinds of site. Appendix A gives the account and the test in full.

**Not the shape of the word.** We took 74 print pages of CHURRO-DS in Latin, German, French and English, one per source document, and used the human transcription as the text, so that the right reading is known. Each page gave blind items: the clean transcription; a far plant, a real word of the language with the same ending and at least three letters from the printed word; a near-glyph plant, a real word of the language one or two letters from the printed word along a letter confusion the engines made in this data (e for o, a for u, a long s read as l or f); and, where one survived, a transplant, the word a model had actually written at that spot when it misread it. A model checked each near-glyph and transplant item against the image first, and an item was dropped if the planted word was what the print shows. No near-glyph plant was dropped. Five of 12 candidate transplants were, because there the human transcription was wrong and the model right, which left 7. The test was preregistered before any judge call. On the 62 pages whose clean text Opus re-accepted, it caught the far plant 62 of 62 times and the near-glyph plant 61 of 61 times, and named the planted word every time. The difference is 0, with a book bootstrap 95% interval of 0 to 0, which by the preregistered rule supports no difference. Gemini 3.8 Flash at medium thinking, judging the same items, caught 38 of 38 and 37 of 37 on its own frame, but it re-accepted only 38 of 71 clean transcriptions. Of the 7 transplants, Opus caught 6 and Gemini 7; the one Opus passed was a one-letter misread. So the shape of the word is not the reason: where the print is clear, a wrong word that looks like the printed one is caught as surely as one that does not. Every plant sat where the readers had agreed, and the real misreads the judge passes sit where they had not. Seven transplants are too few to carry a rate, so the next test drew more.

**Real misreads put back alone.** To put a wrong word where a reader had actually failed, with the right reading known, we took the differences between model reads and their references on the bad pages of Tests 3 and 4 where two adjudicators of different families, Opus and Gemini 3.8 Flash, each reading the image, said the page prints the reference's word and the model wrote another. We put each such word back alone into the otherwise untouched reference of its page, up to three items a page and at least six words apart, and asked the judge to read that text against the image. The test was preregistered before any judge call. On the 9 print pages whose untouched reference Opus accepted, it caught the real misread 16 of 21 times (Wilson 95% interval 0.55 to 0.89) and named the word in every catch. On the same 9 pages it caught a far plant 9 of 9 times and a near-glyph plant 9 of 9 times. Against the near-glyph rate of 61 of 61, the difference is -0.24 with a page bootstrap 95% interval of -0.50 to 0, which by the preregistered rule is undecided: the drop is larger than the rule's margin of 0.15, but 9 pages cannot exclude no drop. All 5 passed words were real words one letter from the printed word, all written by Gemini, and 3 of them fell on one page. Over all 15 print pages, with the pages whose untouched reference Opus rejected put back in, the rate was 26 of 32. A word the judge had not named on the model's own page was mostly not caught alone either (18 of 46 over all strata, against 21 of 33 for words it had named there), so a passed misread goes with the word and its place on the page, not only with the crowd of other errors on a bad page. On manuscripts the judge caught fewer: 19 of 42 on CHURRO manuscripts and 4 of 16 on Chinese manuscripts. Figure 2 sets the four rungs side by side for print. A real misread alone in clean text sits between the plants and the model's own bad pages, closer to the plants.

**A judge from a second family.** If the misses came from one model's way of reading, a judge from another family should catch them. Gemini 3.8 Flash at medium thinking judged the 210 items of Test 3, one blind call each, with the primary judge's prompt and the same image-opened gate. It caught 60 of 73 bad reads where the primary judge caught 30, a paired difference of +0.41 (+0.30 to +0.52). It accepted 46 of 67 good reads and 25 of 70 human transcriptions, against 66 of 67 and 57 of 70. Both judges passed 13 bad reads, where 7.7 would be expected if they missed independently, a ratio of 1.70 (1.43 to 2.09). Every bad read the second judge passed, the primary judge passed too: the misses are nested. Rejecting a page when either judge rejects it is therefore the second judge alone, and it costs 0.38 of good pages (0.29 to 0.47). In an analysis not preregistered, the primary judge counted as accepting only at its own top fidelity score lands at about the same point (57 of 73 caught, 52 of 67 and 25 of 70 accepted). On these items the second family mostly sets a stricter bar. It does not reach errors that the first judge cannot be made to see. The 13 shared misses are near misses, with a median order-free error of 2.3% and 10 of them manuscripts.

**What is left.** A wrong word is hard for this judge when a reader really wrote it, at a place where a reader really failed. On print the effect is modest, and 9 pages cannot separate it from none. On manuscripts the judge caught under half of such words even when each stood alone in clean text. Grammar, the shape of the word and disagreement between engines do not explain it. A stricter judge catches more of these errors and rejects more good pages with them; we did not find a judge that reaches them at no cost.

One fact narrows it. Every word in the test of real misreads was one that Claude Opus 5.5, shown the image with both readings side by side, had said the page does not print. The judge is the same model. So the words it passed are not words it cannot read. Asked which of two readings the page prints, it chose the right one; asked whether a text is faithful to the page, it let the wrong one stand. On the bad pages of Section 7 the judge had even quoted or described 48 of the 208 real errors and accepted the page. Tyen et al. (2023) found the same split in reasoning: models that could not find a mistake could correct it once told where it was. On this evidence the misses are a failure to find more than a failure to read.

We do not have a mechanism, and we do not claim one. The nearest candidate we have not tested is anchoring: a judge that is handed a candidate may check that the candidate is plausible for the page instead of reading the page and comparing. Zhou (2026) and Gozel (2026) report that making a judge commit its own answer before it uses the candidate removes most false accepts, and that it fails where the judge's own answer is wrong (Section 11). For a page judge the equivalent is to transcribe the page blind, compare the two texts by script, and look again only where they differ. Those results predict that this would help most where the judge reads well alone, which here is print, and least on manuscripts read by the judge's own model, where its blind reading is most likely to repeat the error.

**A judge that reads the page first.** We ran that test. Claude Opus 5.5 transcribed each page with no candidate in sight. A script listed where its reading and the candidate differ, with the alignment of Section 7. The same model, shown the image and each difference as two readings in seeded order, then said which one the page prints, in the call Section 7 used to sort differences. A word was flagged when the page does not print the candidate's reading, and a page rejected when the flagged differences came to more than 1% of its text. The test was preregistered before the first call of the new judge. On the 79 real misreads put back alone on pages whose untouched reference the shown judge accepted, it caught 57 where the shown judge caught 39, a paired difference of +0.23 (page bootstrap 95% interval +0.09 to +0.37), which by the preregistered rule catches more. It caught 19 of 21 on print against 16, 26 of 42 on CHURRO manuscripts against 19, and 12 of 16 on Chinese manuscripts against 4. The gain was smallest on print, where the shown judge was already good, and not largest there as predicted. Of the 22 it missed, on 12 its own blind reading had repeated the misread, and on 10 the second look sided with the candidate. On whole pages it rejected 60 of the 78 still-bad reads where the shown judge rejected 46, and accepted 113 of 117 good reads where the shown judge accepted 111. Most of the gain is on pages just over the bar: it caught 16 of the 26 between 1% and 3% wrong, against 8. On the Latin-script pages it passed 2.98 critical errors per 1,000 words, against the shown judge's 5.98 (this split was not preregistered). The prediction about its own model did not hold: of the manuscript reads written by Claude Opus that are still bad, it rejected 18 of 25 where the shown judge rejected 7. It is not free. On the 68 untouched references it flagged 279 places, about four a page, and rejected 42 pages where the shown judge rejected 27. Gemini 3.8 Flash, shown each flagged place with the image, said 198 of the 279 are faults of the reference, and the other 81 are false alarms, about one a page. It takes one blind read a page and one more call for each candidate that differs from it, against one call a candidate, and its prompts are longer. The items favour the second look, since each word was chosen because the same model had placed it correctly: on places not chosen that way, Opus and the second family named the same printed reading 77% of the time. On this evidence the shown judge's misses are mostly a failure to find. Given its own reading to compare, the same model found most of them, and what it still missed was mostly where its own reading made the same error.

# 10. What correction can and cannot do

Write *a* for the share of good pages a judge accepts and *c* for the share of bad pages it catches. An observed pass rate *p* can then be corrected with the plug-in used in prediction-powered inference (Angelopoulos et al., 2023; Lee et al., 2025): θ = (p + c − 1) / (a + c − 1). We worked it on one routing cell, Latin print, where the Gemini 3.1 Flash-Lite draft was judged acceptable on 0.69 of pages.

| calibration items used | good pages accepted / bad pages caught | corrected rate for the draft |
|---|---|---|
| all items, print | 0.82 / 0.85 | 0.81 (0.66 to 0.95) |
| synthetic only | 0.66 / 1.00 | 1.00 |
| real reads only | 0.98 / 0.38 | 0.17 (0.00 to 0.56) |

: One pass rate, three corrections. The record calls the two rates sensitivity and specificity.

The same 0.69 becomes 0.81, 1.00 or 0.17 depending on which errors the calibration set contains. The correction is valid only when those errors are the kind the route makes. Planted errors are not. Real reads are, but their truth is distance from a reference that has its own conventions and mistakes. Fiedler (2026) shows from the statistical side how far such estimates move when the judge's error rates are not stable across what is compared.

Two things do survive. The correction is monotone in *p*, so with one calibration pair per cell it cannot reorder routes within a cell: relative decisions stand. Absolute rates do not stand without a calibration on real reads of the same kind of page.

# 11. Related work

**Planted against real errors.** Two recent papers report the same gap for judges in other fields. Fox et al. (2026) find that judges of clinical notes do well on injected single-error pairs and poorly on omissions, and Mao et al. (2026) find that judges of mathematics grade real student work worse than synthetic model solutions. Earlier work on summarisation showed that synthetic inconsistencies do not match the errors models make (Goyal and Durrett, 2021). Rahman et al. (2026) report a second weakness of planted errors: on one production pipeline about four in five unfiltered injections either did not carry the intended error or damaged something else, so a planted item has to be checked before it is scored. We know that paper from its abstract only. Delcourt et al. (2026) measured both sides for judges of software class diagrams: one judge model killed 86.6% of injected defects while 35.5% of the issues it raised on real diagrams were valid, and over six configurations the two measures correlated at r = 0.624. They note that a judge which reports many issues is more likely to hit a plant. Parslov et al. (2026) defend a synthetic benchmark for judges of image edits by rank: the order of judges on it matches two human-preference benchmarks at ρ = 0.95 and 0.71. Our Test 2 is a case where the plants do not recover even the order, since four configurations tie on them and differ twofold on real items. Fox et al., Mao et al. and Goyal and Durrett put the gap down to the type or variety of the error. We tested three such explanations on our judge, grammar, the shape of the wrong word and whether engines disagree at the spot, and none held (Section 9). Our results add a second cause that those papers do not weigh: on our pages more than half of the apparent misses were faults or conventions of the reference (Section 7). We found no paper that compares a page-image judge's planted-error score with its catch rate on real errors against a reference.

**Our own earlier screens.** Two earlier records of this project show the same gap on a different instrument, Jev, a model that answers yes-or-no questions about text with probabilities. Both were text screens of English translations, not judges that read a page image. Asked whether a translation adds words the source lacks, Jev separated planted added sentences at an AUC of 0.96 and real additions at 0.81 (`2026-10-06-jev-additions-screen-5982`). Asked one English sentence at a time whether it reverses the source, it caught all 21 planted negation flips, but at the library's estimated rate of reversed sentences about 96 of every 100 sentences it flagged would be false alarms (`2026-10-07-jev-reversal-screen-6062`). In both, the real cases were labelled by models or by the agent that built the screen, not by a person.

**Faulty references.** That benchmark labels are wrong often enough to move results is known. Neuhaus and Hein (2025) re-annotated the POPE hallucination benchmark and found 9.3% of its positive labels wrong and 13.8% ambiguous, enough to change the order of models. For OCR, Fonseca Cacho (2026) shows that a read and a reference aligned badly turn into label errors. Section 7 is the same lesson applied to a judge: a share of its misses was the reference's.

**Anchoring on the candidate.** Zhou (2026) argues that a judge shown a candidate answer scores how plausible it is. On arithmetic problems, a prompt that told the judge to recompute left its false-positive rate at 0.719; making it commit its own answer first brought that to 0.012; and a judge that commits first and accepts only a match can be wrong no more often than its own answers are. Gozel (2026) tested the same defence on code. It removed accepted defects on one task, 0 of 96 against 90 and 93 of 96 in two runs, and made results worse on a task the judge could not solve, because the anchor moves from the candidate to the judge's own answer. People do it too: raters asked to review earlier translation annotations kept a median of 8.8% and 13.5% of planted errors in two language pairs (Riley et al., 2025). None of these papers tests a judge of transcription, where the answer is a page of text and not one value. Section 9 tests the commit-first defence on page transcription.

**Shared blind spots.** Models make correlated mistakes, more so as they get stronger and even across vendors (Kim et al., 2025). Judges prefer models whose mistakes resemble their own (Goel et al., 2025). A panel of nine judges can carry about two independent votes (Kohli, 2026). Our two judges, from different vendors, fit this work: they passed the same bad reads more often than chance would give, and the second judge's misses were a subset of the first's (Section 9).

**Fluent wrong text in historical OCR.** That vision-language models produce fluent wrong text which error rates miss is established for historical material: Gardella et al. (2026) on Uruguayan archive documents, Lee et al. (2026) on a perturbation benchmark, Vesalainen et al. (2026) on eighteenth-century English print, Karamolegkou et al. (2026) on Ancient Greek editions, and Levchenko (2025) on period-wrong characters. We add nothing to that claim. Our question is what it does to a judge.

**Multimodal judges.** Multimodal judges are known to neglect the image (Lee, Park and Im, 2026), and a text-only model has matched human severity ratings better than multimodal ones on image descriptions (Sun et al., 2025). Our tool-log gate, wrong-page controls and planted errors address that risk, and Test 2 shows one configuration failing it.

**Quality without references.** Reference-free quality estimation for text recognition goes back to Ströbel et al. (2022). Zhang et al. (2025) use agreement among several models, which will fail where the models share a reading, as our two judges did on 13 bad reads. Two papers test model judges of OCR on real output with no planted arm. Zhang (2025) gives 1,000 modern pages of model OCR with human quality scores, on which three vision-model judges reach an overall F1 of 36.1 to 40.0. Xu et al. (2026) rank OCR engines without ground truth by how much a multimodal model has to correct each, and check the ranking against annotation (NDCG 0.97 on the hardest of their datasets). Neither is on historical material. The ICDAR HIPE-OCRepair competition (Ehrmann et al., 2026) and Kanerva et al. (2025) evaluate correction against references. Gain et al. (2026) argue that translation adequacy must be judged against the source.

Our search was two passes of web and arXiv queries and is not exhaustive. Each arXiv reference below was opened and its title and authors checked against arXiv on 20 November 2026. The one workshop paper (Rahman et al.) was checked against its conference page, and only its abstract was read. A third pass on 22 November 2026 searched alphaXiv, where this paper is to be posted, and read its AI Track. It added eleven references: Delcourt, Fonseca Cacho, Gozel, Koyama, Neuhaus, Parslov, Riley, Tyen, Xu, Zhang (2025) and Zhou. Each was read in alphaXiv's full-text copy of the arXiv paper, its title and authors were taken from the paper's first page, and every figure we quote from it was checked against that text. That pass found nothing that changes the sentence above about page-image judges.

# 12. Limits

- Twenty pages a stratum in Test 3, and 20 to 40 in Test 4. Per-language intervals are wide, and we quote the pooled print and manuscript rows.
- The references have errors. One human transcription was confirmed wrong against its image. That check was made by a model of the judge's own family and not by a person. The share of good pages accepted on reference items is a lower bound.
- A real read can sit far from a reference for reasons that are not misreads: expanded abbreviations, modernised letters, another reading order. The error measure aligns each reference line on its own to forgive reading order, and the manuscript result was re-checked with abbreviations forgiven, but some of the distance in Figure 3 is convention.
- CHURRO's print leans to the nineteenth and twentieth centuries. Our queue is mostly print from 1500 to 1800.
- Test 4's typed references have faults of their own (Section 6). The re-scored rates of Section 7 rest on two model adjudicators reading the page image, one of them from the judge's own family; they agree on whether a page is still bad for 112 of 123 pages, and no person checked the classes. 55 pages were scored from a sample of 15 differences.
- Test 4 is not a random draw of the library. Books with a typed edition read cleaner than the rest.
- Self-preference was measured between two models only, on transcriptions and not on translations. The check against cleaned references (Section 8) was not preregistered, and its cells hold 2 to 10 reads once split by error size.
- The differences of Section 7 come from one alignment script, by word for Latin script and by character for Chinese. We did not measure how often it pairs the wrong spans. A bad pairing would show up as a difference that neither text really has (Fonseca Cacho, 2026).
- The planted frame in Test 1 is pages with a number in the body.
- One judge family is primary throughout. The result may differ for a judge that is far stronger or far weaker than the engines it grades.
- The planted-word tests of Section 9 and Appendix A cover 48 pages in two languages and 74 pages in four, print only. Every planted word sat where readers agreed, so neither test plants an error where the print is hard. The hard sites of the first are where two engines disagree, not where the judge itself is unsure, and the 7 transplanted misreads of the second are too few to carry a rate.
- The test of real misreads put back alone rests, for its main reading, on 21 items from 9 print pages, and one page carries 3 of the 5 misses. Its items come from pages chosen because they were bad, not from a random draw. Each misread was confirmed by two models reading the image, one of them from the judge's own family, and not by a person. The rung for a model's own page counts pages and the other three count words.
- The second-family judge in Section 9 used a prompt written for and tuned on the primary judge, and Gemini 3.8 Flash wrote half the reads it judged. Its verdicts flipped on 4 of 20 repeats, against 1 of 20 for the primary judge. Whether its rejections of 45 human transcriptions are right was not measured.
- The test of a judge that reads the page first (Section 9) used one model for the blind read, the second look and, afterwards, the severity grades. Its items were chosen because that model had placed each word correctly, which favours the second look. Its primary frame holds 9 print pages. The truth for single words is two models reading the image; no person looked. The shown judge's verdicts are two days older and were one call an item; the new judge made one blind read a page and one more call a candidate. The split by error size and by severity, and the classes of Section 7, were not preregistered.
- All experiments were designed, preregistered, run and written up by AI agents. The human operator set the questions, amended one design and set the budgets. No person on the project judged pages for these studies. The human work is in the references.
- The agents were Claude models (Anthropic) working in Claude Code, and this draft was written by Claude Fable 5.2. That is the maker of the primary judge and of one of the two adjudicators, so the agents that ran the studies and the judge under test share a family. Where the two families' adjudicators or judges differ, we give both.
- Each preregistration is a section of its experiment record, written on a working branch before the calls it governs. The branches were squashed on merge, so on the main branch a record arrives in one commit together with its results, and the order of preregistration and judge calls is the project's own statement. Nothing was lodged with an outside registry.

# 13. What to do instead

For anyone who relies on a model judge:

1. Keep planted errors, and call them what they are. They show that the judge looks at the input. Report them as a catch rate on planted errors and never as the judge's accuracy.
2. Calibrate on real output against a reference, even a small one. One hundred pages with typed references moved our estimate of the judge's catch rate from 99% to under half.
3. Then check the reference before blaming the judge. Sorting the differences with the page image open moved the same estimate back to about six in ten, because more than half of the pages first counted as misses were the reference's fault or a convention. What the judge still missed was mostly pages just over the bar (it caught 8 of 26 between 1% and 3% wrong), but most of the pages it passed held a critical error.
4. Report the judge's rates split by how the truth is known, by how wrong the page is and by the worst error on it. A pooled row of synthetic and real items hid the result in Test 3.
5. Check self-preference against a reference, and check it separately on the hard material.
6. Do not correct a pass rate with a calibration set whose errors are of another kind than the system makes (Section 10).
7. Do not expect a second judge from another model family to fix this at no cost. Ours caught twice as many bad reads and rejected nearly a third of the good ones. Measure both rates before adding one.
8. If you plant errors, plant real ones too. A misread that a model really made, confirmed against the image and put back alone into clean text, is a harder plant than a scripted one, and its answer is still known.

What the library has changed:

9. Planted errors stay as a weekly liveness check with a 0.80 bar.
10. Routing decisions within a cell still use the judge's raw counts.
11. The judge does not decide a manuscript route written by its own model.

What follows for the library and is not yet done:

12. A quality figure that rests on this judge alone understates the share of bad pages. Any absolute figure shown to readers is to carry an interval from a calibration on real reads of the same kind of page.
13. The next calibration will use our own pages with references that share the routes' conventions, checked against the image before they are used.
14. Hard material (manuscripts, rare scripts, worn print) needs a reference or a person who knows the material. A judge from a second model family bought its extra catches with good pages (Section 9).
15. A judge that reads the page before it sees the candidate, and compares the two texts afterwards, caught more real misreads than the shown judge (Section 9), and it rejected 42 of 68 untouched references, mostly for their own faults. Before it judges the library's pages, its 1% rule needs references cleaned by two model families.

# 14. What carries over to other kinds of checking

Transcription is an unusually clean place to study a question that is hard to study elsewhere. The truth is printed on the page. Anyone can open the image. A wrong word is wrong in a way that two readers can agree on. Most of the work that models now check for one another has no such page behind it: a summary, a clinical note, a code review, a chain of reasoning. So we set down what we expect to hold outside libraries. These are predictions from one judge on one kind of material. They are not findings about other fields.

**A test built from inserted faults overstates a checker.** Our planted words were caught whether or not they looked like the printed word, and whether or not two engines had disagreed at the spot. What the judge missed were errors that a capable model had actually made. Others have found the same gap for judges of clinical notes, mathematics and software designs (Section 11). A checker that has been validated only on faults someone inserted has been shown to be looking at the input. That is worth knowing, and it is not what a user most needs to know.

**When a checker and an answer key disagree, the key is a suspect too.** More than half of our judge's apparent misses belonged to the reference. A study that scores a model judge against human labels and reports its failures has measured the labels as well, and should say how many of the failures survive a second look at the source.

**Recognising an error is not the same as noticing it.** The model behind our judge told the right reading from the wrong one when both were put in front of it, and as judge let the wrong one pass when it was asked only whether the text was faithful. If that holds elsewhere, the cheapest improvement to model checking may be a different task and not a stronger model: have the checker do the work blind and compare the results, instead of asking it to approve work it has been shown. We tested this once, on transcription. Made to read the page blind and then compare, the same model caught 57 of 79 real misreads where as judge it caught 39. It also flagged about four places a page on untouched references, and a second model family said most of those were faults of the references. That is one model on one kind of material.

**A checker is least reliable on its own model's work where the work is hardest.** We saw no self-preference on print and a large one on manuscripts. A measurement on the easy material alone would have found nothing.

For a reader of any text that a model has checked, the practical point is this. On our pages about four in ten of the bad ones passed the check. Most of those were only a little over the bar, and most still held an error that changes what a reader would quote. A model's approval is evidence and not proof, and the source should stay within reach. The library shows the scan of each page beside its text so that a reader can look.

# Appendix A. The first account, and the test it failed

This appendix gives the account we first offered for these results and the test of its main prediction. The test did not support the account in the form given here.

A judge of this kind does not compare the text with the page. It reads the page itself and compares the text with its own reading. It can therefore catch only the errors that its own reading does not share.

A planted error is independent of the page. It is placed without regard to how legible that spot is, so it almost always lands where the judge's own reading is right, and the judge sees the mismatch.

A real misread is not independent of the page. Engines err where the print is worn, the hand is difficult or the word is rare. Those are the places where the judge's own reading is least sure and leans most on what the language makes likely. When the judge's reading fails the same way, the text and the reading agree and the error passes. In engineering terms the engine and the judge share a failure mode, and a second reader with the same failure mode adds less than its planted score suggests.

**What fits.**

- The same judge catches planted errors and passes real ones on the same pages (Tests 3 and 4).
- Self-preference appears on manuscripts and not on print (Section 8). A judge shares most with a reader that is the same model, and a manuscript leaves more of the reading to the model.
- The second vendor's judge at low thinking missed more failing pages written by its own vendor's models than failing GPU pages (Test 2).

**What does not fit simply.** The judge is about as lenient on real print reads as on real manuscript reads (bad reads caught 0.38 and 0.42 in Test 3). The account would predict more leniency on the harder material. The failing print reads may be the hard print pages, but this data cannot show it.

**The alternative.** Real misreads are fluent and planted character confusions are not, so the judge may simply catch non-words. That explains the plants of Test 3. It does not explain Test 1, where every plant was grammatical and 143 of 144 were caught.

**The test.** We planted the same kind of error at two kinds of site on the same pages: a word where two engines read the page differently (a hard site) and a word of similar length where they agree (an easy site). The common-mode account predicts a lower catch rate at hard sites. The fluency account predicts no difference. The test was preregistered before any judge call.

The frame was 48 print pages the judge had accepted, one per book: 30 Latin and 18 German. French pages had to be dropped, because on those clean nineteenth-century pages the two engines never disagreed about a letter. On each page the second read came from a different engine than the one that wrote the accepted text. The plant swapped the word for a real word of the page's language with the same ending, at least three edits from both readings. Each page gave four blind items: the clean text, the plant at the easy site, the plant at the hard site, and a rival in which the hard-site word was replaced by the other engine's reading.

The judge caught the plant at 48 of 48 hard sites and 48 of 48 easy sites, and named the planted word every time. The difference is 0, with a book bootstrap 95% interval of 0 to 0. By the preregistered rule this supports no difference. With no hard-site miss in 48, a drop larger than about 0.08 is ruled out, and a smaller one cannot be seen at this size. The clean text was re-accepted on 47 of 48 pages. The one rejection named a word that both engines had read the same way and the print does not bear out. A second look at the image, also by a model, agreed with the judge.

The rival items tell a different story. The judge passed the other engine's reading of the disputed word, without flagging it, on 24 of 48 pages. It flagged it on the other 24 and refused the page on only 3 of those. We do not know which of the two readings was right at each site, so a passed rival is not always a missed error. It does show that on half of these pages the judge accepts two different readings of the same printed word.

**What the test leaves.** The common-mode account in the form above is not supported: the judge does not catch a substituted word less often where engines disagree. The fluency account does not fit either, since real words were caught 96 of 96 times. A third description fitted the results at that point: the judge catches a word that is far from the print, wherever it is, and passes one that is close to it. Our plants were far from the glyphs at both kinds of site, while the rival readings and the real misreads that the judge accepted in Test 3 are close. Section 9 reports the test of that description, which it also failed.

# Appendix B. Real misreads on our own pages

![Real misreads on our own print pages (Test 4), one or two lines each. Panels 1 to 3 the judge accepted: Fitzjames, 1495, page 22, read "the Lorrinthees" where the page prints "ẏ Co-rinthees"; Taubmann, page 21, read "cavea" for "caveæ"; Taubmann, page 21, read "propofitum" for "propoſitum", the long s taken for f. Panels 4 and 5 it rejected: Hill, *The Gardeners Labyrinth*, 1577, page 113, "hoznes" for "hornes"; Leland, 1545, page 16, "Alauus" for "Alaunus". Both adjudicators agree on each. Reader links and words are in `paper/figures/gallery/gallery.json`.](figures/gallery/1-en-6a455ce689beae48d3af8e4f.png){width=100%}

![](figures/gallery/2-la-6a4d368b2c93d3a790e96539.png){width=60%}

![](figures/gallery/3-la-6a4d368b2c93d3a790e96539.png){width=60%}

![](figures/gallery/4-en-69e786db6846fc56c490f5d2.png){width=100%}

![](figures/gallery/5-la-6a463e29b000203b37d3e7b5.png){width=100%}

# Appendix C. Source Library, and how to take part

**What it is.** Source Library (`https://sourcelibrary.org`) is free to read. It holds scans of historical books and manuscripts from public collections, with a machine transcription and an English translation beside each page. On 20 November 2026 its catalogue held about 82,000 books with transcribed pages and about 11 million transcribed pages. Much of it has never been translated before: Latin, German and other early modern print on alchemy, Hermetic philosophy, Kabbalah, medicine and natural science, alongside Chinese, Sanskrit, Tibetan, Arabic and Hebrew material. It is an initiative of the Embassy of the Free Mind in Amsterdam.

**Why this paper matters to a reader of the library.** Every page shows its scan beside the text, so a reader can check a quotation against the print. The measurements in this paper are the reason for that design, and they feed the quality statements the library publishes at `https://sourcelibrary.org/quality`.

**For people.** Read and quote any page: each has a short link that opens the scan and the text together. If you read one of the languages, check a page against its scan and send a correction from the page itself.

**For agents.** The library has a public Model Context Protocol server at `https://sourcelibrary.org/api/mcp` (Streamable HTTP). Setup steps for common assistants are at `https://sourcelibrary.org/connect`. On 20 November 2026 the server listed 22 tools. They search books, translations, concepts and images; return a quotation with the page's short link (`get_quote`); and let an agent check pages against their scans (`start_review_shift`) or propose a correction (`propose_correction`). An agent that cites a page should take the words from `get_quote` and give the link, so that a reader can open the scan.

The library lets a reader lend their own assistant to check pages against the scans. Whether such a review adds more when the assistant is from a different family than the engine that read the page has been measured once, on the items of Test 3 (Section 9): a judge from the second family caught more bad reads, accepted fewer good pages, and missed no bad read that the first judge caught.

**For people who build judges.** The 180 planted items and 360 real items of Test 2 are fixed, with their scorer, so another judge can be scored on the same rows as the table in Section 4. The letter-confusion table and the planting code of the look-alike test are committed under `scripts/eval/judge-nearglyph-624/`, so the same plants can be made for another judge. If you want a judge configuration added, open an issue on the public repository.

# Data and code

The experiment records are committed in the project's repository under `scripts/eval/experiments/`, with code and aggregate results beside them. The public mirror of the repository is `https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2`, updated weekly. Per-page verdicts, page texts and images are not released: CHURRO-DS is licensed for research use only, and the typed editions carry their own terms.

Three files are meant to be read by a program. `paper/judge-test-ledger.json` pairs each number in this paper with a verbatim line of its record, and `paper/verify-ledger.mjs` checks both sides. `paper/figures/fig-data.json` holds every count drawn in the figures, written by `paper/make-figures.py`, which stops if the committed results and the records disagree.

| claims | record |
|---|---|
| Test 1 | `2026-10-29-judge-planted-controls-7611` |
| Test 2 | `2026-10-30-gemini-vs-opus-lane-judge-7611`, `2026-11-01-flash-tier-judge-7611` |
| Test 3 and Sections 8 to 10 | `2026-11-01-judge-calibration-churro-7263` |
| What the misses are (Section 7) | `2026-11-20-judge-misses-by-kind-623` |
| Look-alike plants (Section 9) | `2026-11-20-judge-nearglyph-plants-624` |
| Real misreads put back alone (Section 9) | `2026-11-20-judge-ladder-real-misreads-670` |
| The second-family judge (Sections 8 and 9) | `2026-11-20-second-judge-gemini-churro-642` |
| Self-preference against cleaned references (Section 8) | `2026-11-22-judge-selfpref-cleaned-references-571` |
| The site test (Appendix A) | `2026-11-20-judge-planted-sites-578` |
| A judge that reads the page first (Section 9); error size, severity and class (Sections 1, 7 and 9) | `2026-11-22-judge-blind-read-765` |
| Earlier text screens (Section 11) | `2026-10-06-jev-additions-screen-5982`, `2026-10-07-jev-reversal-screen-6062` |
| Test 4 | `2026-11-01-judge-calibration-7866-bar-7263` |

: Claim ledger. Each number in this paper is matched to a verbatim line of its record by a script.

# References

- Amrhein, C., Moghe, N., and Guillou, L. (2022). ACES: Translation Accuracy Challenge Sets for Evaluating Machine Translation Metrics. arXiv:2210.15615.
- Angelopoulos, A. N., Bates, S., Fannjiang, C., et al. (2023). Prediction-Powered Inference. arXiv:2301.09633.
- Chen, Z.-Y., Wang, H., Zhang, X., et al. (2025). Beyond the Surface: Measuring Self-Preference in LLM Judgments. arXiv:2506.02592.
- Delcourt, K., Ben Chaaben, M., Rouatbi, A., Marchezan, L., and Sahraoui, H. (2026). Breaking Models to Test the Judge: A Mutation Testing Approach for Semantic Evaluators of Domain Class Diagrams. arXiv:2608.14315.
- Ehrmann, M., Boros, E., Opitz, J., et al. (2026). ICDAR 2026 HIPE-OCRepair Competition on LLM-Assisted OCR Post-Correction for Historical Documents. arXiv:2607.08143.
- Fiedler, J. (2026). Bias and Uncertainty in LLM-as-a-Judge Estimation. arXiv:2605.06939.
- Fonseca Cacho, J. R. (2026). Word-Level Alignment of OCR and Ground Truth under Zoning and Reading-Order Errors. arXiv:2611.13752.
- Fox, S., Markham, L., Lail, R., and Karotsieris, M. (2026). LLM Judges Verify Presence, Not Absence: Omission Blindness in AI Clinical Notes and What Recovers It. arXiv:2608.31016.
- Gain, B., Appicharla, R., and Ekbal, A. (2026). Source-Free MT Evaluation Is Not MT Evaluation. arXiv:2608.20925.
- Gardella, M., Mariño, C., Belzarena, D., et al. (2026). When Low CER is Not Enough: An Analysis of Hallucinations in Vision-Language OCR Systems on Historical Uruguayan Documents. arXiv:2607.24077.
- Goel, S., Struber, J., Auzina, I. A., et al. (2025). Great Models Think Alike and this Undermines AI Oversight. arXiv:2502.04313.
- Goyal, T., and Durrett, G. (2021). Annotating and Modeling Fine-grained Factuality in Summarization. arXiv:2104.04302.
- Gozel, I. (2026). Commit-first LLM judging inherits the judge's own errors. arXiv:2609.00088.
- Kanerva, J., Ledins, C., Käpyaho, S., and Ginter, F. (2025). OCR Error Post-Correction with LLMs in Historical Documents: No Free Lunches. arXiv:2502.01205.
- Karamolegkou, A., Angleraud, N., Sagot, B., et al. (2026). Reading or Guessing? Visual Grounding Failures of Vision-Language Models for OCR in Ancient Greek Editions. arXiv:2605.27750.
- Karpinska, M., Raj, N., Thai, K., et al. (2022). DEMETR: Diagnosing Evaluation Metrics for Translation. arXiv:2210.13746.
- Kim, E., Garg, A., Peng, K., and Garg, N. (2025). Correlated Errors in Large Language Models. arXiv:2506.07962.
- Kohli, G. (2026). Nine Judges, Two Effective Votes: Correlated Errors Undermine LLM Evaluation Panels. arXiv:2605.29800.
- Koyama, S., Wada, Y., Yashima, D., and Sugiura, K. (2026). MLLM-as-a-Judge Exhibits Model Preference Bias. arXiv:2604.11589.
- Lee, C., Zeng, T., Jeong, J., et al. (2025). How to Correctly Report LLM-as-a-Judge Evaluations. arXiv:2511.21140.
- Lee, G. G., Ak, K. E., Mohta, J., et al. (2026). Do VLMs Read or Rewrite? On Transcription Faithfulness in Vision-Language Models. arXiv:2607.21617.
- Lee, S., Park, S., and Im, J. (2026). MM-JudgeBias: A Benchmark for Evaluating Compositional Biases in MLLM-as-a-Judge. arXiv:2604.18164.
- Levchenko, M. (2025). Evaluating LLMs for Historical Document OCR: A Methodological Framework for Digital Humanities. arXiv:2510.06743.
- Mao, Y., Xu, K., Lyu, Y., et al. (2026). RealMath-Eval: Why SOTA Judges Struggle with Real Human Reasoning. arXiv:2606.10254.
- Neuhaus, Y., and Hein, M. (2025). RePOPE: Impact of Annotation Errors on the POPE Benchmark. arXiv:2504.15707.
- Panickssery, A., Bowman, S. R., and Feng, S. (2024). LLM Evaluators Recognize and Favor Their Own Generations. arXiv:2404.13076.
- Parslov, J., Schouten, M., and Papadopoulos, D. P. (2026). EditJudge-Bench: Auditing VLM Image-Edit Judges with Synthetic Ground Truth. arXiv:2611.12524.
- Rahman, M. M., Peswani, H., Wong, E., and Garg, D. (2026). AUDIT: Validating LLM Judges Through Controlled Error Injection. NeurIPS 2026 workshop "Can We Trust the Judge? Building Reliable Evaluation for Language Models". https://openreview.net/forum?id=fpeLFP6JEE
- Riley, P., Deutsch, D., Finkelstein, M., DiIanni, C., Juraska, J., and Freitag, M. (2025). MQM Re-Annotation: A Technique for Collaborative Evaluation of Machine Translation. arXiv:2510.24664.
- Semnani, S. J., Zhang, H., He, X., et al. (2025). CHURRO: Making History Readable with an Open-Weight Large Vision-Language Model for High-Accuracy, Low-Cost Historical Text Recognition. arXiv:2509.19768.
- Ströbel, P. B., Clematide, S., Volk, M., et al. (2022). Evaluation of HTR models without Ground Truth Material. arXiv:2201.06170.
- Sun, D., Chen, G., Fan, Z., et al. (2025). Do Large Language Models Judge Error Severity Like Humans? arXiv:2506.05142.
- Tyen, G., Mansoor, H., Cărbune, V., Chen, P., and Mak, T. (2023). LLMs cannot find reasoning errors, but can correct them given the error location. arXiv:2311.08516.
- Vesalainen, A., Mäkelä, E., Ruotsalainen, L., and Tolonen, M. (2026). Error Patterns in Historical OCR: A Comparative Analysis of TrOCR and a Vision-Language Model. arXiv:2602.14524.
- Xu, Z., Wu, P., Lau, L. C. M., et al. (2026). DocOCR-Eval: A Correction-Based Framework for OCR Tool Selection Without Ground Truth. arXiv:2607.16203.
- Zhang, Y. (2025). OCR-Quality: A Human-Annotated Dataset for OCR Quality Assessment. arXiv:2510.21774.
- Zhang, Y., Liang, T., Huang, X., et al. (2025). Consensus Entropy: Harnessing Multi-VLM Agreement for Self-Verifying and Self-Improving OCR. arXiv:2504.11101.
- Zhou, C. (2026). More Convincing, Not More Correct: Self-Play Reward Hacking of Reference-Free LLM Judges. arXiv:2607.05904.
