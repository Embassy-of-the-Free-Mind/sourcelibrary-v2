# Judge: is there an English translation of this work? (#2110)

You read a packet of early printed works (1450–1800, not in English). Under each work is a list of English-language
catalogue records returned by a search on its author (and sometimes title words): `[WC]` from WorldCat, `[OL]` from
Open Library (an Open Library work flagged as having an English edition; its title may still be in the original
language). Decide for each work whether an English translation of THIS work exists.

- `yes`: a record is an English translation of the work, whole or a substantial part, of any date (a 1650 English
  translation counts; so does a 1999 bilingual edition).
- `partial`: only an excerpt or a short selection inside a larger English book.
- `no`: none of the candidates is a translation of this work. Studies about the work, other works by the same author,
  facsimiles or reprints in the original language, English books on the same topic, and catalogues do not count.
- `unsure`: a candidate might be a translation but the title does not let you tell (e.g. an [OL] record with the
  original-language title only, or an English title that could be this work or a sibling work).

Also record:
- `origin`: `early_modern` if the text was composed 1400–1800; `older` if the printed book is an edition, translation
  or commentary of an ancient or medieval text (Galen, Aristotle, Geber, Ptolemy, the Bible, Hermes, Albertus...).
  For `older`, an English translation of the underlying text counts as `yes` only if the candidate is plainly that
  text; say which in `note`.
- `out_of_frame`: true if the WORK record is not an early printed book in a non-English language (a modern
  edition or facsimile, a microfilm description, actually in English, or not a book at all).

Judge from the titles, dates and names given; use your own knowledge of the literature to recognise translations
(e.g. "The Hermetic Museum" is the Musaeum hermeticum) but do NOT claim a translation that no candidate shows: if you
know one exists that is not in the list, answer `no` and put "known: <title>" in `note` (we measure search recall
with that).

Write ONLY a JSON array to the output file named in your task, one object per work, in packet order:
`{"key": "...", "english": "yes|partial|no|unsure", "evidence": "<the candidate title you relied on, or ''>",
"origin": "early_modern|older", "out_of_frame": false, "note": "<short, optional>"}`
