# By-eye imprint read (#1869)

You are checking a library catalogue against the printed book. For each case in your packet file you get our scan's
page images (a few leaves at full size, plus a contact sheet of the first 8 and last 4 leaves, each tile labelled LEAF n)
and two candidate values for the book's printing year and place, labelled A and B. One may be right, both, or neither.
You are not told where either value came from. Do not guess from the title or from what you know of the book's history:
answer from what is PRINTED on these leaves.

For each case:
1. Open every image listed (Read tool), and the contact sheet. Find the IMPRINT: the place / printer / year printed on
   the title page, or in the colophon. NOT an imprint: a dedication or preface dated at the end, a privilege, a letter
   dateline, handwriting, a library stamp or slip, a bookplate, a modern cover sheet, another work's title page bound in.
   If the only date you can see is one of those, say so (leaf_kind) — it does not count as the imprint year.
2. Copy the imprint as printed (place, printer, year exactly as on the page, e.g. "M. D. LXX"), and convert the year to
   arabic numerals yourself. Roman numerals: read them carefully (IIX=8, XXC=80, CIƆ IƆ = 1500, CIƆ IƆC = 1600 etc).
3. For the field_in_question (year or place) say which candidate the printed imprint agrees with:
   "A", "B", "both" (A and B are the same value and the page shows it), "neither" (the page prints a different value),
   or "cannot_see" (no printed imprint for that field on these leaves, or illegible).
   Place: the same city in another language or spelling counts as agreeing (VENETIIS = Venezia = Venice;
   LVGDVNI = Lyon; ARGENTORATI = Strasbourg; HAGÆ-COMITUM = Den Haag). A different city does not.
   If the title page and colophon print DIFFERENT years, report both and set conflict=true; answer with the title-page year.
4. Also answer the other field (year or place) the same way, as a secondary check.

Write ONE JSON object per case, one per line, to the output file named in your task, with exactly these keys:
{"code":"R01","imprint_leaf":556,"leaf_kind":"colophon|title_page|dedication|privilege|other|none",
 "place_printed":"...","printer_printed":"...","year_printed":"...","year_arabic":1496,
 "field_in_question":"year","answer":"A|B|both|neither|cannot_see",
 "other_field_answer":"A|B|both|neither|cannot_see","conflict":false,"note":"one or two sentences: what you saw, and where"}
Use null where nothing is printed. Be exact; when unsure, say cannot_see rather than guess.
