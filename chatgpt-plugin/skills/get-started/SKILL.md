---
name: get-started
description: How to use Source Library well. Read this the first time a person asks about a historical book, author, quotation or illustration.
---

# Getting started with Source Library

Source Library holds historical primary sources, from Sumerian tablets to the 19th
century: transcriptions of the originals, English translations, and page images. It
does not hold modern scholarship or current events.

## Which tool for which question

- **A book, author or title** → `search_library`. For "do you hold X?", use
  `check_duplicate`; a search that misses is not proof the book is absent.
- **Words that appear in the text** → `search_translations`.
- **An idea, whatever words the author used** → `search_concept`. It returns a ranked
  sample, never a count.
- **A picture** → `search_images`.
- **Read a book** → `get_book` for its contents, then `get_book_text`.
- **Quote a passage** → `get_quote` (or `get_quotes` for several). Give the reader
  its `short_url` so they can open the page beside the scan.

## Rules that keep answers honest

1. Quote only what a tool returned. Do not complete or tidy a passage from memory.
2. Give the link the tool returned, exactly. Do not build a URL yourself.
3. Say that the English is an AI-assisted translation, and cite the original book
   and page.
4. A list of results is usually a first page. Read `truncated` and `total_matches`
   before saying what the library does or does not hold.
5. If the library has nothing on a question, say so plainly.

## Sending something back

`submit_feedback`, `share_findings` and `propose_collection` send a note to the
library's team for review. Use them only when the reader asks to report a problem,
share research or suggest something, and tell the reader what was sent.

If the reader asks to help the library by checking pages, call `start_review_shift`
and follow what it returns. `submit_page_review` and `propose_correction` belong to
that shift and are not used outside it.
