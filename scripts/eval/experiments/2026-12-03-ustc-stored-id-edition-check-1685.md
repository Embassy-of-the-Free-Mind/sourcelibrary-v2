---
stage: metadata
measure: judged
languages: []
scripts: [Latn]
canons: []
n_books: 60
n_pages: null
verdict: "Of the 3,949 visible books with a stored ustc_id, an estimated 65% (95% CI 50–73%) point at the edition we hold, 17% (10–30%) at another printing of the same work and 18% (10–30%) at a different work. By match method: word_overlap 6/15 same edition and 6/15 different work; supabase_reconciliation 10/15 and 2/15; ai_tool_calling 13/15 and 0/15; edition-judged 10/10 and 0/10."
status: adopted
decision: "Reader surfaces (Cite menu, citation formats, bibliographic panel, OAI, IIIF, JSON-LD, edition front matter) print a USTC number only when edition_external_ids.ustc_scope is 'edition' and names the same number (src/lib/ustc-citation.ts, #1685). Nothing in books was changed."
feeds: [surface]
landed: "src/lib/ustc-citation.ts"
supersedes: []
superseded_by: null
issue: [1685, 1659]
---
PRIOR ART: `scripts/catalog-coverage/ustc-edition-link.mjs` (run `ustc-edition-link-7761`) wrote the `edition-judged` matches with a Sonnet reader. It measured its own output, not the stored ids from the other three matchers. #1659's precision draw judged 6 stored ids (5/6 same work), at work level only. Neither measured edition-level agreement across all methods.

## 2026-12-03 · Does a stored USTC number name the edition we hold? (#1685)

**Why.** The book page, the Cite menu and the OAI record print `USTC <n>` from `books.ustc_id`. 3,932 of the 3,949 visible books carrying one have no `edition` scope. #1659's direct sample found one of six linked to a different work.

**Design.** Frame: `visible: true, pages_count > 0, ustc_id` set (3,949 books, 2026-12-03). Strata are `ustc_match.match_method`: word_overlap 1,388 (15 drawn), ai_tool_calling 1,285 (15), supabase_reconciliation 1,134 (15), edition-judged 124 (10), and none/hand 18 (5). Within each stratum, books are ordered by sha256("1685:" + id) and the first n taken. Six Opus judges took ten books each, blind to the match method. Each judge saw our record, the USTC edition record (title, author, year, place, printer), OCR of the first ~10 and last 3 pages, and the first six page images. Each row got one of three verdicts: same edition, same work in another printing, or different work. Eight rows lacked a title page in those images or were low confidence. A seventh Opus judge re-read them with pages 1–14 and the last three; that read is the one used, and it changed one verdict (B22, other printing → same edition). Intervals: Wilson per stratum. The overall rate is weighted to the stratum populations, with an interval from Jeffreys–Dirichlet simulation (20,000 draws).

**Result.**

| stratum | population | n | same edition | other printing | different work |
|---|---:|---:|---|---|---|
| word_overlap | 1,388 | 15 | 6 (20–64%) | 3 (7–45%) | 6 (20–64%) |
| ai_tool_calling | 1,285 | 15 | 13 (62–96%) | 2 (4–38%) | 0 (0–20%) |
| supabase_reconciliation | 1,134 | 15 | 10 (42–85%) | 3 (7–45%) | 2 (4–38%) |
| edition-judged | 124 | 10 | 10 (72–100%) | 0 (0–28%) | 0 (0–28%) |
| none / hand | 18 | 5 | 5 (57–100%) | 0 | 0 |
| **weighted, all 3,949** | | 60 | **65% (50–73%)** | **17% (10–30%)** | **18% (10–30%)** |

The different-work cases: Visscher's atlas linked to Blaeu's; Augustine's *De civitate dei* linked to a florilegium of it; a manuscript English *Atalanta fugiens* linked to the Latin print; part 4 of Menasseh's *Conciliador* linked to part 2; Jacobus de Clusa linked to another Jacobus; Gerson's Latin *Donatus moralisatus* linked to the French translation; an 1862 English Spinoza linked to the 1670 Latin; Descartes's *Passiones animae* (1672) linked to the 1657 *Opera philosophica*.

Three of the eight other-printing cases have the same year as the catalogue record but a different printer or place (B23, B30, B39). Year agreement alone, the rule `ustcEditionLink()` uses to promote a number to `edition`, would have passed them.

**Isidore (#1659's miss).** The book (`69dbca701040d1d5e20ac423`, BSB, ISTC ii00186000) carries no `ustc_id`, so no reader surface printed a wrong number for it. The colophon on scan 203 reads "Impressus Venetiis per Bonetum Locatellum … Octaviani Scoti … MCCCCXCIII, tertio Idus Decembres": this is USTC 994160. The wrong link is in Supabase `ustc_editions.source_library_id`, where 11 edition rows, ten of them other editions, carry this one book's id. Across that table, 2,189 books are the target of more than one edition row (9,372 rows). Nothing was written.

**Replicated?** No. n = 60; the word_overlap and supabase_reconciliation strata are 15 each.

**Artifact.** R2 `cold/gex45/ustc-cite-1685-2026-12-03.tar.zst` (sha256 47ce2b8f…), next to `latin-priority-1659-2026-12-03.tar.zst`: draw, packets, judge brief, every verdict, rates.
