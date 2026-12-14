# Judge: do we already hold this work, and is it in scope? (#2110, queue pass 2)

Each block is one work proposed for import into Source Library (a library of early printed books on alchemy,
Hermetism, Cabala, Rosicrucians, magic and astrology). Under it: books we already hold (hidden ones included) whose
author matches its surname or whose title matches two of its title words, and what the automatic holdings check said.

For each work decide:
- `held`: `true` if one of OUR BOOKS is the same work in any edition, printing or issue (spelling, title-page wording,
  date and catalogued author may differ: "Grasse" vs "Grasshoff", a later edition, a German version catalogued under
  its Latin title). A different work by the same author is `false`. A collection we hold that CONTAINS this work whole
  is `true`; say which in `note`. `false` when nothing listed is this work.
- `in_scope`: `true` if it is a printed book of 1450–1800 (not a manuscript, not a modern facsimile) whose content is
  alchemy/chymistry, Hermetism, Cabala, Rosicrucianism, magic or the occult (incl. witchcraft, divination, chiromancy,
  natural magic), or astrology (incl. astrological almanacs and prognostications). `false` for: manuscripts,
  joke/satirical almanacs, plain calendars and devotional calendars, sermons on comets or omens that are theology,
  conjuring tricks, general medicine, mathematics or theology tagged by accident.
- `english_from`: `true` if the title says it is translated FROM English (then it is not untranslated).

Write ONLY a JSON array to the output file named in your task, one object per block in order:
`{"rank": "<number after R>", "held": true|false, "held_id": "<our book id or ''>", "in_scope": true|false,
"english_from": false, "note": "<short>"}`
