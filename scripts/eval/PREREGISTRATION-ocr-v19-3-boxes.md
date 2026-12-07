# Pre-registration: OCR prompt v19.3 (written as "v19.2"; see Amendment 1) (v19.1 + a picture box on `<image-desc>`)

PRIOR ART: PREREGISTRATION-ocr-v19-1-stamps.md (the A-vs-A floor and sign-test rule this copies); #433's 60-page box test (box quality, not text); `scripts/batch/cli-ocr.mjs read --prompt-file --fresh` (#8567), which reads and writes nothing. The ocr-v19-ab.mjs runner sends the paid Batch API and takes no prompt file, so it is not used (subscription only, v3#601).

Written 2026-11-20, **before any v19.2 read**. Derek adopted #433 on 2026-11-20 ("adopt it"). This run answers the one question #433 left open before the live prompt changes: **does the box sentence change the transcription?**

## Change
`prompts/ocr/standard-ocr-v19-2-candidate.md` = v19.1 (md5 9d8f959e) with one sentence added to the `<image-desc>` bullet (line 52): give `box="ymin,xmin,ymax,xmax"`, 0-1000, around the illustration itself. Nothing else changes.

## Pages
48 live pages, one per book, drawn at random (seed 601) from visible books whose page has agy-written OCR (`ocr.model` gemini-3.8-flash*). 24 pages whose stored read holds an `<image-desc>` (pictures) and 24 whose stored read holds none and is not `blank` (text).

## Arms (agy, gemini-3.8-flash-low, the lane's route; one page per call; `--fresh`)
| arm | prompt |
|---|---|
| `A`  | v19.1 (file copy of the live row) |
| `A2` | v19.1 again: the repeat-read noise floor |
| `B`  | v19.2 |

## Measure
Per page, the body text with every tag removed (`<image-desc>`, `<page-type>`, `<meta>`, `<warning>`, notes), whitespace folded. `d(X,Y)` = character edit distance / max length.
- **Floor:** `d(A, A2)` per page.
- **Change:** `d(A, B)` per page.

## Decision rule
v19.2 is **not worse on text** (promote) when both hold:
1. **Sign test:** pages where `d(A,B) > d(A,A2) + 0.01` are not more than pages where `d(A,B) < d(A,A2) − 0.01` with p < 0.05 (one-sided sign test on the non-tied pages).
2. **Blank calls:** B's count of pages read as `blank` or empty is at most A's count + 1 (out of 48).

Failed reads (CLI error, cut reply) are re-read once; a page any arm fails twice is dropped from all arms and reported.

Also reported (diagnostic, not part of the rule): the share of B's `<image-desc>` tags with a valid box; the count of `<image-desc>` tags per arm; 10 B boxes opened as crops by eye.

## Budget
144 agy calls on the subscription pools, $0. No `prompts` row, no page write.

## Amendments
### Amendment 1 (2026-11-20, after the run, naming only)
The candidate was written to `prompts/ocr/standard-ocr-v19-2-candidate.md`, which already held a different v19.2 candidate (#8346: v19.1 + musical-score and table page types, not promoted). Review caught it before merge. The measured file is unchanged (md5 56736568) and now lives at `standard-ocr-v19-3-candidate.md` as **v19.3**; main's v19.2 file is restored as it was. "v19.2" in the text above means this box prompt. No read or score changed.
