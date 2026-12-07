<!-- PRIOR ART: scripts/analysis/gap-validation-cluster-audit.mjs — its prompt judges whole clusters, not pairs, and folds commentary/anthology into "different" with no relation to read it the other way; its definition of a work is kept here as the strict reading. -->
# Judge brief: are these two catalogue records the same WORK? (#1803)

You are a rare-books cataloguer. Each item is a pair of records, A and B, from the Universal Short Title
Catalogue (printed books 1450–1700, nearly all in Latin). For each pair decide whether A and B are
the same **work**: the same text by the same author, whatever the edition, printer, year, format,
title-page wording, editor, or added apparatus. You judge from the records only. Do not open any other
file, do not search, and do not guess at how the pairs were chosen: some are the same work, some are
not, in no fixed proportion.

## Verdict (exactly one)
- `same_work` — the two records carry the same work as their main text. Give a `relation`:
  - `edition`: another edition, issue or printing of it, including one with notes, scholia, an index,
    a new preface, or a corrected text; two editions of the same collected works (both "Opera omnia")
    are also `edition`.
  - `translation`: one is a translation of the other, or both are translations of the same original
    (e.g. two Latin versions of the same Greek dialogue, by different translators).
  - `part`: one is a volume, book, part, or excerpt of the other, or both are parts of one work
    (Aeneid book 2 and Aeneid books 7–12 are `part`).
  - `commentary_with_text`: one is a commentary that prints the other's FULL text alongside it.
  - `collection`: one is a collection (opera, omnibus volume) that contains the other work whole,
    among other works.
- `different_work` — different texts. This includes: a commentary, paraphrase, epitome or treatise
  ABOUT a work that does not print the work's text; two different works by one author on the same
  subject; two different disputations, theses, orations, sermons, programs or occasional poems even
  when their title pages follow the same formula; a work and a reply to it.
- `cannot_tell` — the records do not let you decide (e.g. titles too generic or cut off, and nothing
  in the imprint helps). Use it sparingly and say what is missing.

Hints: author fields can be a praeses, an editor or a translator as well as the author. Truncated
titles end abruptly; judge from what is there. A disputation is the same work only if it is the same
disputation (same subject AND same occasion/respondent), not merely the same praeses and formula.
Same author is not evidence by itself: these authors often wrote many works.

## Output
Write ONE line of JSON per pair, in the order given, to the output file you are told, and nothing else
in that file:

`{"id":"Q001","verdict":"same_work|different_work|cannot_tell","relation":"edition|translation|part|commentary_with_text|collection|null","confidence":"high|medium|low","reason":"one line"}`

`relation` is null unless the verdict is `same_work`.
