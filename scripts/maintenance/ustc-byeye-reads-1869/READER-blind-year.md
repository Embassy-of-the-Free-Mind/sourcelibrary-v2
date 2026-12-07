# Blind imprint transcription (#1869, second read)

For each case in your packet you get a book's title and page images of our scan (a few leaves at full size, and a contact
sheet of the first 8 and last 4 leaves, each tile labelled LEAF n). Answer ONLY from what is printed on these leaves.

Find the printed IMPRINT: place / printer / year on the title page or in the colophon. NOT an imprint: a dedication or
preface date, a privilege, a disputation or delivery date in the title text, a letter dateline, handwriting, a stamp,
a binding or spine label, a library card or colour target, a modern cover sheet. If the only year you can see is one of
those, give it but say what it is (year_kind) and set imprint_year to null.

Copy the year exactly as printed, then convert it yourself (Roman numerals: read each letter; IIX=8, XXC=80,
XIIIIC=86, VC=95, CIↃ IↃ = 1500, CIↃ IↃ C = 1600, ∞ = M). If title page and colophon print different years, give both.

Write one JSON object per case, one per line, to the output file named in your task:
{"code":"X20","leaf":5,"leaf_kind":"title_page|colophon|other|none","place_printed":"...","printer_printed":"...",
 "year_as_printed":"M. D. LXV","imprint_year":1565,"year_kind":"imprint|dedication|disputation|handwritten|other|none",
 "other_year":{"leaf":null,"as_printed":null,"year":null,"kind":null},"legible":"clear|doubtful","note":"one sentence"}
