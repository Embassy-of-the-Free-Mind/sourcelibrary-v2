---
stage: pipeline
measure: accuracy
languages: []
scripts: []
canons: []
n_books: 46059
n_pages: 0
verdict: "NOT SHOWN. On 626 held-back readers with three or more books, the best profile method (the reader's interests, books read by the same readers and overall readership, merged) put the hidden next work in its first 20 for 15.8%, against 13.6% for the same most-read list given to everyone: +2.2 points, 95% interval -0.5 to 5.0. A profile from the meaning of the books alone scored 9.7%. Two readers share 88% of the most-read list, 20% of the merged one and under 1% of the interests-only one."
status: undecided
decision: "No stored reader profile is built on this result. The next step is a letter test: one batch, half with the most-read books and half with picks made for the reader at send time, compared on clicks through to a book at day 7. That measures what the backtest cannot: whether a reader opens a book they would not have met anyway."
feeds: [surface]
issue: [2366]
---
<!-- PRIOR ART: none in this log: no earlier entry ranks books for a reader. .claude/docs/embeddings-opportunities.md ranks "recommendations" 15th of 15 on a 0.21% click rate measured on related rails elsewhere; this is the first measurement on our own readers. -->
## 2026-12-13 · Does a per-reader profile predict a reader's next book better than "most read"? (v3#2366)

**Why.** Every member gets the same letter and the homepage shows a reader only what they already opened. #2366 proposes one derived profile per reader, built from what they read, download, like and search. Before building a store, a nightly job and three surfaces on it, this asks whether the profile carries information about what a reader opens next.

## Written before the test half was read (issue #2366, 2026-12-13)

**Readers.** Every account with three or more live books in `reading_history` that have a book vector, outside partner reading rooms. Left out: 12 staff accounts, 1 account with more than 150 books. 1,282 readers at the final run (the store is live, so counts move by a few between runs), split in two by a hash of the account id: 619 for choosing settings (when they were chosen), 662 held back.

**Test.** The reader's most recently opened book is hidden. Each method sees the earlier books and ranks the 46,059 live books that have a vector (the other 25,703 live books have none; 25,462 of those are `held` and not yet read). Every method's list follows the same rule: nothing the reader has opened, one scan per work, at most two books per author. A method scores when the hidden book's work is in its first 10 or 20.

**Headline set.** Readers whose hidden book is a work they had not opened before (626 of the 662): a second scan of a work already read is near by construction.

**Rule.** The profile is built only if the best profile method beats the best simple method on "work in the first 20" by more than the spread between readers (a paired bootstrap interval that excludes zero). Otherwise letters use the simple method and the profile stops at describing readers in words.

**Known bias, not corrected.** Readers find their next book through what the site shows them. That favours "most read" and anything that imitates the related-books rail.

## Results (held-back half, run once, settings fixed on the other half)

Hidden book is a work the reader had not opened, n = 626:

| method | work in first 10 | work in first 20 | its author in first 20 | share of the list two readers have in common |
|---|---|---|---|---|
| most read, same for everyone | 9.1% | 13.6% | 21.6% | 88.4% |
| most read in the reader's top tradition | 6.4% | 8.9% | 17.4% | 24.7% |
| nearest in meaning to the last book | 5.8% | 7.7% | 17.3% | 0.4% |
| one centre of all books read | 6.2% | 9.6% | 20.1% | 1.9% |
| several interests (up to three centres) | 7.8% | 9.7% | 18.7% | 0.7% |
| several interests, with downloads and likes | 8.0% | 11.5% | 20.6% | 0.7% |
| read by the same readers (lift, support 2) | 5.9% | 8.3% | 15.5% | 4.5% |
| several interests + same readers | 7.8% | 12.6% | 22.4% | 1.8% |
| **several interests + same readers + most read** | **9.6%** | **15.8%** | **25.7%** | 19.7% |

Best profile method against best simple method, work in the first 20: **+2.2 points, 95% interval −0.5 to 5.0.** The rule is not met.

Where the hidden book was read for five pages or more, not only opened (n = 374): 17.9% against 14.7%. Readers with six or more books (n = 276): 15.2% against 11.2%. Readers with three to five (n = 350): 16.3% against 15.4%. No interval was computed for these three; they are descriptions, not results.

On the half used for settings the same comparison gave +3.5 points (1.0 to 6.2). The held-back half is the result.

"Read by the same readers" returned fewer than 20 books for 249 of the 626 readers: too few books are shared by two or more readers for it to stand alone.

## Limits found on review (after the run; none changes the verdict)

- **The method compared is the best of nine on the held-back half itself.** Picking the winner on the data it is scored on flatters it. It was also the best on the settings half, and the result is "not shown" either way.
- **Readership and co-reading are counted over all dates**, including reads made after the hidden one. That favours "most read" and "same readers".
- **Merged lists are not put through the one-per-work rule a second time**, so a merged list can hold two scans of one work. That can only cost the merged methods places.
- **A downloaded or liked book the reader never opened can be offered back** by the "downloads and likes" method: only opened books are left out of a list.

## What it says

1. **What a reader opens next is mostly what the site shows.** One list of 20 works, the same for everyone, holds the next work of one reader in seven. That is the homepage and the rails being measured, not taste.
2. **Meaning alone finds a reader's subject but not their next click.** Its lists are almost entirely different from reader to reader (under 1% in common) and hold the next work for one reader in ten. The backtest cannot say whether the other nine would have opened one of those books had they been shown it.
3. **Adding the meaning-based and same-reader signals to "most read" did not hurt and may help** (+2.2, interval reaching zero), most where the reader has six or more books or the next book was really read.
4. **Downloads and likes add a little** wherever they were tried (9.7% to 11.5%).

## What follows

- No `reader_profiles` store, nightly job or homepage band on this evidence.
- The letter test in the `decision` above. It needs picks at send time for one batch, which this script's methods already produce; it needs no stored profile.
- Describing readers in words (traditions, languages, authors, what they wrote about themselves at sign-up) does not depend on this result and goes ahead under #2366.

## Reproduce

`node --env-file=.env.production.local scripts/eval/reader-picks-2366/backtest.mjs --cache <dir outside the repo> --half test --out <file>`. Read-only; prints and writes counts only, no account ids. Result: `scripts/eval/results/reader-picks-2366/2026-12-13-test.json`. No model ran and nothing was spent.
