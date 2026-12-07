# By-eye span check (typed-gt-845, #845/#851)

Each dossier /root/jobs/typed-gt-845/work/eye/<page_id>.txt holds: the page IMAGE path (and for CJK a CROP path — the
cropped leaf the OCR saw), a typed EDITION's text: 400 chars of context BEFORE the span, the SPAN an automatic aligner
cut as "the text this page prints", 400 chars AFTER; then every OCR READ of the page (they are mostly right but may
skip or invent lines).

For each page assigned to you:
1. Open the image with the Read tool (CROP if given, else IMAGE). Look at it yourself: find the page's FIRST and
   LAST lines of main text (CJK: columns read right-to-left, top-to-bottom; Persian: lines right-to-left, top to
   bottom; for multi-column verse, the first and last hemistich of the page's main block).
2. Decide whether the edition SPAN is the same text as the page's main text (same passage of the same work, allowing
   variant characters / orthography / small printer differences).
3. Check the span's START and END against the page: does the span begin exactly at the page's first main-text
   letters and end exactly at the last? If it starts too late / too early or ends too early / too late, give the
   corrected boundary as an EXACT substring copied from the dossier's edition text (BEFORE/SPAN/AFTER): `new_head` =
   the first 8-15 characters of the corrected span, `new_tail` = the last 8-15 characters. They must be copied
   character for character from the edition text so a script can find them.
4. Note what the page prints that the edition lacks or vice-versa (running head, page number, catchword, interlinear
   commentary, marginal glosses, a missing/extra couplet, line-order differences, gloss in small characters,
   kana/hangul reading marks (口訣/okurigana), variant character classes).
5. Verdict: `accept` (span is right as is), `adjust` (same text, boundaries fixed by new_head/new_tail), or `reject`
   (not the same text; or the page is mostly commentary/gloss the edition lacks so CER would measure the edition,
   not the OCR; or the edition differs so much — >~15% of lines added/missing/reordered — that CER would be
   dominated by edition differences). Say why in one or two sentences.

Do not trust the reads for the boundaries; the image decides. Do not write anything except your output file.

Output: a JSON array, one object per page, to the output file you are given:
{"page_id":..., "verdict":"accept|adjust|reject", "new_head":null|"...", "new_tail":null|"...",
 "page_first_line":"<what you see, first ~10 chars>", "page_last_line":"<last ~10 chars>",
 "edition_diffs":"<short list>", "reason":"<1-2 sentences>"}
