---
stage: metadata
measure: none
languages: [la, de, zh, fr, grc, bo, nl, it, ar, he, sa]
scripts: []
canons: []
n_books: 23034
n_pages: null
verdict: "Our OAI-PMH endpoint (/api/oai) is the right shape for OCLC's WorldCat Digital Collection Gateway, which harvests simple Dublin Core only (no MARC), but it cannot feed it as it is: it describes the scanned original, not the translation, and credits Source Library as translator on all 54,568 records, translated or not. A translations set on the same endpoint (one PR, about 200 lines) would carry 23,034 books. 17 of 20 sampled URLs resolve; the 3 BPH books redirect to a host that refuses non-browser clients."
status: undecided
decision: "Whether to register with the Gateway is Derek's (outside contact); the decision note with cost and terms is in the private ops repo, research/worldcat-gateway-2026-12/. The endpoint PR is #2115."
feeds: surface
supersedes: []
superseded_by: null
issue: [2112, 2115]
---

PRIOR ART: v2#3081 (a reader's footer feedback, 2026-07-06, asking us to send title lists to OCLC, EBSCO and Clarivate; parked unbuilt 2026-10-05); `src/app/api/oai/route.ts` (the endpoint, #788 added the USTC URI); `2026-12-10-only-english-translation-2094.md` (for 76% of our translated works no other English was found, which is what a WorldCat record would put in front of a student).

## 2026-12-10 · What it takes to put our translations into WorldCat (#2112)

**Question.** Library catalogues and discovery layers draw on WorldCat. What would it take to get a record for each of our English translations into it, starting from what we already serve?

**Route.** OCLC's WorldCat Digital Collection Gateway harvests an OAI-PMH repository and turns each Dublin Core record into a WorldCat (MARC) record through a map the contributor approves. Technical requirements, from OCLC's help pages:

- Input is Dublin Core over OAI-PMH: "MARC records are not supported by the Gateway"; qualified DC is for CONTENTdm only ([crosswalking](https://help.oclc.org/Metadata_Services/Digital_Collection_Gateway/Use_the_Digital_Collection_Gateway/020Collection_configuration_and_metadata_crosswalking)). Plan on `oai_dc`.
- The Gateway proposes a DC-to-MARC21 map, editable and previewed, and loads records only after the map is approved; the item URL is the deduplication key ([overview](https://help.oclc.org/Metadata_Services/Digital_Collection_Gateway/Use_the_Digital_Collection_Gateway/010Overview), same crosswalking page).
- Content must be open with no login or IP barrier; the 856 link must resolve directly or through a public landing page (overview page).
- Re-harvest monthly, quarterly, half-yearly or yearly ([features](https://www.oclc.org/digital-gateway/features.en.html)). In the default "Replace All" mode a harvest overwrites existing records and items deleted at the source are deleted in WorldCat (documented on the [CONTENTdm sync page](https://help.oclc.org/Metadata_Services/CONTENTdm_classic_version/CONTENTdm_Administration/WorldCat_sync/Use_the_Digital_Collection_Gateway); assumed, not confirmed, for a generic OAI repository).
- Records display as "Internet Resource, Monograph" (fixed fields, same page) and also reach OAIster ([OAIster](https://help.oclc.org/Metadata_Services/Digital_Collection_Gateway/Digital_Collection_Gateway_troubleshooting/How_can_I_add_my_content_to_OAIster)).
- Language codes should be ISO 639-2/3; malformed dates display as `uuuu` (crosswalking page).

## What we serve today

`git grep` under `src/app/api` for oai, marc, dublin and iiif: one OAI-PMH 2.0 endpoint (`/api/oai`, `oai_dc` only), IIIF manifests per book (`/api/iiif/[id]/manifest`), DTS, sitemaps (`src/app/sitemap*.ts`), RSS feeds (`/api/feed/books`), and Dublin Core terms inside EPUB downloads. No MARC or MARCXML output anywhere.

`/api/oai` answered every verb anonymously on 2026-12-10 (`Identify` 200 to curl, a browser UA and an unnamed bot UA); `ListRecords` reports `completeListSize="54568"` (visible books with OCR). As it stands it **cannot feed the Gateway**:

| problem | what WorldCat would get |
|---|---|
| The record describes the scan of the original: title, `creator`, `date` = edition year, `language` = original language | a record for a Latin book of 1559, not for an English translation |
| `dc:contributor "Source Library (translator)"` is emitted on every record: 18,123 of the 54,568 have not one translated page, and 27,134 are not readable in English | a false translator credit on a third of the records (live today for any harvester) |
| `dc:language` is a name (`French`), not an ISO code | 041/008 language left blank or wrong after the crosswalk |
| `deletedRecord no`; a hidden or removed book just disappears | under "Add New Only" the WorldCat record lives on; Replace All depends on a full re-harvest |
| `skip`/`limit` paging over `sort: updated_at desc` | a harvest that runs while sweeps touch `updated_at` skips and repeats records |
| `dc:rights` repeats the scan's rights when stored (`PDM 1.0`, `Open access`) | the translation's licence missing on 722 records |

**What to add (one PR, #2115, not built here):** a set `en-translations` on the same endpoint (the Gateway takes one base URL; if its collection setup cannot select a set, the same handler at `/api/oai/translations`). Records: live books, `translation_state.rung ∈ {readable, complete}`, not English originals, no `tenantId` (see BPH below): **23,034 books** on 2026-12-10, 231 pages of 100, so a full quarterly harvest is about 230 function calls. Each record maps the translation (below); `deletedRecord: persistent` from books that leave the set; a cursor token on `(updated_at, _id)` instead of `skip`; ISO 639-2 language codes. About 200 lines plus a unit test over the mapper. The contributor-on-every-record problem in the existing set is a fix for that PR too.

## Mapping (Dublin Core → the MARC the Gateway map should produce)

| element | from | MARC |
|---|---|---|
| `title` (1st) | `display_title` (English) | 245 10 $a … / $c translated by Source Library |
| `title` (2nd) | `title` (original) | 240 10 $a … $l English |
| `creator` | `authors.canonical_name` via `author_id`, else `author` | 100 (+ $1 VIAF when the thesaurus has it) |
| `contributor` | `Source Library (translator)`, the wording since #2070 | 710 2_ $a Source Library, $e translator |
| `publisher`, `date` | Source Library; year of `last_translation_at` | 264 _1, 008 date |
| `language` | `eng` only (a second `dc:language` would mark the record as Latin text) | 041 1_ $a eng $h <source> (set in the map) |
| `description` | "English translation of the <language> original, read alongside the page images and transcription…" | 520 / 546 |
| `source` | "Translation of: author, original title. place: printer, year. USTC n. VD17 n. OCLC n." | 500, 775 08 |
| `relation` | USTC edition URI (only when verified as this edition, #1685), `worldcat.org/oclc/<n>`, holding library's URL | 775 $o / $w (OCoLC) |
| `identifier` | `https://sourcelibrary.org/book/<id>` (+ DOI) | 856 40, 024 |
| `rights` | CC BY-NC-SA 4.0 + URL for translation and transcription; images as licensed by the holder | 540, 506 |
| `type`, `format` | Text, text/html | 336–338, 006/007 |

## Sample: 20 records

Seed `worldcat-2112`, sha1(seed:id) order within language strata (Latin 6, German 3, Chinese 2, French 2, one each Greek, Tibetan, Dutch, Italian, Arabic, Hebrew, Sanskrit), from the 25,418 readable non-English books (tenant books included in the draw, so the BPH problem shows). Full records, as `oai_dc` and MARC: `scripts/eval/results/worldcat-gateway-2112/sample-records.jsonl`.

| # | lang | book | original | edition ids | gaps |
|---|---|---|---|---|---|
| 1 | la | [6a085d3e…](https://sourcelibrary.org/book/6a085d3e49638a50931cf399) Roman Psalter for the Use of the Clergy of the Vatican | 1593, Typographia Vaticana | USTC 848678 | no place |
| 2 | la | [6a0c53fc…](https://sourcelibrary.org/book/6a0c53fc99c52ea845a06630) Origen's Homilies on Leviticus (Latin) | manuscript, HAB Wolfenbüttel | — | date 1300 unchecked; no place |
| 3 | la | [6a4a7e9d…](https://sourcelibrary.org/book/6a4a7e9d6d9363977ac206c7) Conclusiones ex utilissima Fideiussionum materia | Greifswald, Jeger, 1642 | USTC 2062994 | no translation date; no English title |
| 4 | la | [69b63344…](https://sourcelibrary.org/book/69b633441c1c21a373817699) Exposition of the Mysteries of the Mass | 1491 | — | no place or printer |
| 5 | la | [69b68b43…](https://sourcelibrary.org/book/69b68b4353f0f937bfd5a537) Georgii Agricolae … De re metallica libri XII | Basel, Ludwig König, 1621 | (USTC 2041786 unverified, withheld) | no English title |
| 6 | la | [69b51e79…](https://sourcelibrary.org/book/69b51e7947b06ecd58190d25) Notable Chronicle of the Hirsau Abbey | Basel, Parcus, 1559 | USTC 622487 | — |
| 7 | de | 69c887a6… Rosa florescens (BPH) | 1618 | (USTC unverified) | **URL 403 for bots**; no place, printer |
| 8 | de | [6991d693…](https://sourcelibrary.org/book/6991d6938c1030b12444bdd4) Chemical Remarks on von Welling's Opus Mago-Cabbalisticum | Amsterdam/Leipzig, Mortier, 1746 | — | — |
| 9 | de | 69c826b0… Magia divina (BPH) | 1745 | — | **URL 403 for bots**; no printer |
| 10 | zh | [69e7288a…](https://sourcelibrary.org/book/69e7288aa409200ea79f009f) Strange Tales from a Chinese Studio, Vol. 8 | 1869 | OCLC 977084807 | no place |
| 11 | zh | [6a3c6469…](https://sourcelibrary.org/book/6a3c646939b4508b04e26ce2) Peiwen Rhyme Treasury, juan 66 | — | — | no date, place, printer, translation date |
| 12 | fr | [69b2f494…](https://sourcelibrary.org/book/69b2f494f9f1ad2b3b15388a) Introduction to the Treatise on the Conformity of Wonders | Geneva, Estienne, 1579 | (USTC 323 unverified) | — |
| 13 | fr | [6a090c14…](https://sourcelibrary.org/book/6a090c1444b481aa5a37db8e) Memoir for the Count of Cagliostro | 1786 | — | no place, printer |
| 14 | grc | [69b52c6a…](https://sourcelibrary.org/book/69b52c6a3dd6d9423028016a) Galen, On the Use of Parts (third copy) | manuscript, Laurenziana | — | date 170 is the work's; "(third copy)" in the title |
| 15 | bo | [69e7ac18…](https://sourcelibrary.org/book/69e7ac185f1a22ab19aa3838) Kanjur 'Bum Pha | Neyphug Monastery, 1700 | — | no author record |
| 16 | nl | [69b1d9db…](https://sourcelibrary.org/book/69b1d9dbbd74411f89f728ee) The Judgment of Paris and the Abduction of Helen | Amsterdam, Houthaeck, 1637 | — | — |
| 17 | it | [69b303fe…](https://sourcelibrary.org/book/69b303fe983e01f74b98752b) The Cardinalism of the Holy Church | [Amsterdam: Elzevier], 1668 | OCLC 165664193 | no place field (in publisher) |
| 18 | ar | [69ea3ea1…](https://sourcelibrary.org/book/69ea3ea1300d991d0f1d3bd6) Precious Records | 1892 | OCLC 10037070 | no place |
| 19 | he | 6911cf67… The Book of Brightness (BPH) | Amsterdam, 1651 | USTC 1836712 | **URL 403 for bots** |
| 20 | sa | [69906481…](https://sourcelibrary.org/book/69906481ef12272ffdc938fc) Ease of Planetary Calculation | manuscript, Jammu, 1520 | — | no translation date |

**URL check (2026-12-10).** 17 of 20 `https://sourcelibrary.org/book/<id>` answer 301 to the slug, then 200. The 3 BPH books 308 to `bph.sourcelibrary.org`, which returned 403 to curl, a browser UA without client hints and a named bot UA alike (the managed challenge on that host, deliberate since 2026-11-26; `src/lib/bph-book-redirect.ts`). A browser passes it; a link checker does not. On the main host a Chrome UA without `sec-ch-ua` also got 403 (edge client-hint rule), so if OCLC's link checker sends a browser-like UA it will need a skip rule like the one Wikimedia's checkers have (`crawler-access-gate.md`, "Link checkers").

## What the 23,034 eligible books carry (non-tenant, 2026-12-10)

| field | books | share |
|---|---:|---:|
| English title distinct from the original | 20,222 | 87.8% |
| edition year (1400–1950) | 19,878 | 86.3% |
| author linked to the thesaurus | 19,099 | 82.9% |
| translation date (`last_translation_at`) | 18,494 | 80.3% |
| printer or publisher | 12,822 | 55.7% |
| place of publication | 12,644 | 54.9% |
| any verified edition id (USTC edition-scope, OCLC, VD16/17/18) | 7,074 | 30.7% |
| USTC verified as this edition | 5,709 | 24.8% |
| OCLC number (`dublin_core.dc_identifier`) | 1,351 | 5.9% |
| VD16/17/18 | 509 | 2.2% |

**Limits.** OCLC's pages were read once, 2026-12-10; the deletion behaviour is documented for CONTENTdm only. The MARC column is what we would ask the Gateway map to produce, not what it produced: no record was submitted. Author headings are in direct order without dates, which WorldCat will not match to an authority heading. The field shares are a one-off count, not a monitored figure.

Part of #2112.
