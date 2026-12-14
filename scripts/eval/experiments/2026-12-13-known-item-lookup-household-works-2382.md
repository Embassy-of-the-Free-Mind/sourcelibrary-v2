---
stage: pipeline
measure: accuracy
languages: []
scripts: []
canons: []
n_books: 78
n_pages: 0
verdict: "Asked for a work by author and title, the new lookup's first book is that work for 41 of the 44 Household Book works we hold with text (93%); the 2026-12-12 finder reached 27 (61%) and the search box's first hit was the work for 38 (86%). On the 32 works with no public copy it offered a book for none; search returned a book for every one."
status: adopted
decision: "GET /api/works/find and the MCP tool find_work answer 'which held book is this work' (#2382)."
feeds: [surface]
landed: "src/lib/known-item.ts"
issue: [2382]
---
<!-- PRIOR ART: none in this log scores a lookup by work. 2026-11-04-chinese-library-three-audiences.md ran check_duplicate on Chinese titles for holdings, not for the book to read; scripts/articles/find-our-page.mjs scores a quotation's page. -->
## 2026-12-13 · Given an author and a work, is the first book returned that work? (v3#2382)

**Why.** The first Household Book quoted 229 passages from outside sites. For 44 of its 99 works we hold a transcribed copy; writers searched, got another book or nothing, and concluded we did not hold the work.

**Test set.** `scripts/eval/known-item-2382/testset.json`: the 44 works #2382 lists as held with text, and the 34 it lists as not held, as a negative control. Each row has the author and title as the book's source list wrote them, hand-written alternate titles, one locator and one quoted line.

**Label.** One reader (the session that built the lookup) judged the first book returned, from the catalogue record and, where the title was in doubt, the title page. The lookup's own match score is not used. A book that prints the work with a commentary counts as the work. A book not judged is reported as unjudged, not as a hit.

**Runner.** `npx tsx --env-file=.env.production.local scripts/eval/known-item-2382/run.ts` (add `--no-aka` to drop the alternate titles).

### Held with text, n = 44: is the first book the same work?

| | same work | |
|---|---|---|
| Finder of 2026-12-12 (`find-our-page.mjs`), as labelled on #2382 | 27 (61%) | at least one quotation matched at 0.75 or more on a book by the same author |
| Search box, `GET /api/search?q=<author work>`, first book, 2026-12-13 | 38 (86%) | same reader's label |
| `findKnownItem`, with alternate titles | 41 (93%) | |
| `findKnownItem`, title as written only | 41 (93%) | the first book differs on one row (禮記), both are the work |

The three misses:
- **Therigatha.** The first book is catalogued "Psalms of the Early Buddhists, II: Psalms of the Sisters" (`69b99d401f30176bf4d36e47`), but its title page is Psalms of the Brethren, the Theragatha. The record's title is wrong. The real Sisters volume is unpublished and has no text. Without the English title the lookup answers `related_only` (the Pali commentary), which is right.
- **金石錄 under 李清照.** The book is catalogued under 趙明誠 and is not public. She wrote its afterword.
- **Pickthall, Meaning of the Glorious Koran.** That translation is not held; other Quran translations are. The lookup says not held.

The search box's six misses: 袁氏世範, Erasmus De pueris, Therigatha, 孝經, 金石錄, Pickthall.

For 26 of the 42 rows that returned a book, the quoted line was also found on a page of the matched books at 0.75 or more. This is not a page-accuracy figure: pages were not opened.

### Not held, n = 34: does it hand over a book?

| | a book offered as the work |
|---|---|
| Search box, first hit | 34 of 34 (a ranker always returns something; 3 of those are in fact the work: Ghazali twice, Hyegyong) |
| `findKnownItem` | 0 of 32 where no public copy of the work exists |

What the lookup answered on the 34:
- 26 `not_held`, and true.
- 1 `not_held` that is false: Hyegyong, *Hanjungnok*, is held as "Memoirs of Lady Hyegyŏng". Asked with that title in `also_known_as` it is found; asked without, the answer lists her five books under `by_same_author` and says the work may be one of them.
- 2 `held_with_text`, and true: volume 1 of Ghazali's *Ihya* is held. The books quoted (12 and 22) are not in it, and the quoted lines were correctly not found.
- 3 `held_not_public`, and true: Glückel's *Denkwürdigkeiten*, *Le manuel de Dhuoda*, and volume 3 of the *Athenaeum* are held unpublished with no text. The first two were mislabelled as not held on #2382.
- 1 `held_not_public` that is false: Gaius, *Institutiones*. The unpublished record is Justinian's *Institutiones* with Gaius as catalogued author. It is counted, never shown.
- 1 `related_only`: 左傳. Only works about it are held, and they are listed as related.

**Limits.** 78 works from one book's source list, labelled by one reader who also wrote the lookup; the rules were tuned on these rows, so the 93% is a fit, not a forecast. The works lean classical, Chinese and early modern. The page where a part starts is returned only when the book has a chapter list (29,049 of 87,758 books with text), and those pages were not checked against the scans.

**Replicated?** No. A second book's source list, labelled before the lookup is run on it, would be the test.

**Artifact.** `scripts/eval/known-item-2382/` (test set with labels, runner).
