---
stage: metadata
measure: [none]
languages: [ja, zh, ar, sa]
scripts: [Jpan, Hani, Arab, Deva]
canons: []
n_books: 0
n_pages: 10
verdict: "Twelve candidate catalogues for paper C's next frames, scored on the same tests as the USTC frames. The next two should be the NIJL Kokusho Database (Japanese) and the Mingshi yiwenzhi (Chinese). NIJL is the only open catalogue that is complete in intent, one row per work, says printed or manuscript, and is free to reuse. All 513,798 works were fetched; a seeded sample of 1,000 shows the limits: 32.9% carry any date, 18.5% have a printed edition, and 2.3% [1.5-3.4] are printed and dated 1400-1700, about 11,800 works [7,900-17,600]. The Mingshi yiwenzhi has 4,714 Ming titles (the class totals say 4,633), all in the window by dynasty, none dated by year. It fixes the Siku frame's flaw that it is a selection. Kashf al-zunun, 14,903 headwords and 34.5% with a death date, is the Arabic frame to build after these two. GAL needs a vision read. PANDiT needs a login, so it stopped there. The NLC census, the Zhongguo guji zongmu, the NCC and CESS can be used for their terms only."
status: informational
feeds: figure
decision: "No write to any store. Recommend the NIJL printed works 1400-1700 and the Mingshi yiwenzhi as paper C's next frames. Neither needs a model call to build. Kashf al-zunun comes next, as the first Arabic frame."
superseded_by: null
issue: [1310, 954]
---
## 2026-11-29 · Which non-European catalogues can be paper C's next census frames? (#1310)

<!-- PRIOR ART: scripts/works-catalog/ (ingest-openiti.mjs read the same OpenITI metadata in June; no NIJL, Kashf or Mingshi reader exists) and scripts/analysis/sanskrit-census-1304/ (the Aufrecht page-image frame; its vision-read verdict is reused for GAL). -->

**Why.** Paper C's six European frames come from USTC. USTC is complete in intent (every printed edition it can find), dated by imprint, printed-only, machine-readable, and its editions cluster into works (the #786 split factor). The Siku Zongmu (#784) is a curated selection. Aufrecht (#1304) is about 1% dated. Neither passes the same tests. This note fetches the candidate catalogues and scores each one, so the next frames are chosen on evidence. The comparison with the USTC denominators (`2026-11-28-denominator-composition-1303.md`) is in the last section.

**Method.** Each source was fetched one request at a time, at least 1.2 s apart, with an honest User-Agent; no source refused a request. Raw downloads stay on gex45 in `/root/data/catalog-frames/<source>/`. Frames were parsed only from public-domain or openly licensed sources, by regex and a table, with no model calls. The one exception is GAL, where 3 leaves were read by eye. Copyrighted catalogues were checked for availability and terms only. Committed in `scripts/analysis/eval-data/catalog-frames-1310/`: `manifest.json` (per source: URL, terms, date, bytes, records, fields, stats) and the frames `nijl-kokusho-works.jsonl.gz`, `mingshi-yiwenzhi.jsonl.gz`, `kashf-zunun-entries.jsonl.gz` and `openiti-works.jsonl.gz`. The Siku frame stays in `siku-census-784/`. Scripts are in `scripts/analysis/catalog-frames-1310/`.

### Scorecard

| Catalogue | Complete or selected | Dated | Unit | 1400-1700 | Machine-readable | Licence | Calls for a 1,000-work frame |
|---|---|---|---|---|---|---|---|
| **NIJL Kokusho DB** (ja) | complete in intent: 国書総目録 plus NIJL's own holdings; 513,798 works | 25.0% by the work's year field; 32.9% [30.1-35.9] by work or edition year (sample of 1,000) | work, with its editions and copies | 6.0% [4.7-7.6] of works; printed and in the window 2.3% [1.5-3.4] ≈ 11,800 works | yes (JSON API) | free use with credit (terms §6) | 0 (the era table converts dates; ~1,000 free detail requests) |
| **Siku Zongmu, copied + 存目** (zh) | selected (the editors' choice; 存目 is the rejected half) | 92.1% by dynasty, 0% by year | work (提要) | Ming 41% of 10,254 (存目 53%) | yes (already parsed, #784) | public domain; Wikisource CC BY-SA | 0 (exists) |
| **Mingshi yiwenzhi** (zh) | complete in intent for Ming authors (Qing compilers' list) | 100% by dynasty (Ming), 0% by year | work, with juan count | all (1368-1644) | yes (Wikisource wikitext) | public domain; Wikisource CC BY-SA | 0 (parsed: 4,714 titles) |
| NLC 古籍普查 database (zh) | complete census of holdings: 991,408 records, 341 institutions | not published | holding copy | unknown | search interface only, no export | no terms page | not buildable |
| Zhongguo guji zongmu (zh) | complete union catalogue (2009-13) | yes, in print | edition | yes | no (print) | copyright | not buildable without a licence |
| OpenITI metadata (ar) | selected (texts that have been digitised): 8,880 works | 100% by author death AH | work (URI) | 14.2% (death 803-1112 AH) | yes | CC BY-NC-SA 4.0 | 0 |
| **Kashf al-ẓunūn** (ar) | complete in intent (what Kâtib Çelebi knew, to c. 1657) | 34.5% by author death | work (headword; commentaries inside) | 9.9% of all, 28.7% of dated | yes (OpenITI text) | public-domain text; OpenITI CC BY-NC-SA | 0 for headwords (~20 to check the death-date regex) |
| Flügel, Lexicon bibliographicum (ar/la) | same as Kashf | same | same | same | OCR (Google scans) | public domain | not needed: the OpenITI text replaces it |
| Brockelmann GAL 1898-1902 (ar) | complete in intent for surviving MSS known in 1900 | ~2/3 of authors on a read register page | author with numbered works | not measured | OCR unusable for dates; needs a vision read | public domain (Supplements © Brill) | ~100 page reads (~11 works a page) |
| PANDiT (sa) | aggregated, selected | — | work | — | export behind a login | CC BY-NC-SA | **stopped: login (Cloudflare 403)** |
| New Catalogus Catalogorum (sa) | complete in intent; reaches sa- by vol. 38 (2015) | sparse | work | — | scans on IA (user uploads) | © Univ. of Madras / NMM | terms only |
| Pingree CESS (sa) | selected by subject (exact sciences); authors a-v | most authors dated | author | — | scans (IA, AWDL) | CC BY-NC-ND 3.0 | terms only |

### 1. Japanese: the NIJL Kokusho Database

The site's work search runs on a JSON API: `api/workAdvanceSearch?searchkbn=advance&keyword=&page=N`. An empty query lists every work, 100 a page, and `api/workDetail/{wid}` adds the editions. Terms page §6 says the data NIJL made, bibliographic and authority records (著作・著者), may be used freely ("ご自由にお使いいただけます") with credit to 国書データベース. There is no login, and robots.txt allows everything. All 5,138 pages were fetched over about 5 hours with no errors, giving 513,798 unique work IDs. CODH and NIJL also publish image datasets, but no bulk catalogue export was found, so the API is the bulk route.

- **Works**: 513,798. 385,785 (75%) come from the 国書総目録 (`kokusho=K`), and the rest are NIJL additions (Meiji books, new finds). 247,677 works have held copies in the database (929,311 copies). Most of the others are 国書総目録 works whose holdings exist only as a text field (`kokushoshozai`, e.g. "【版】京大，東大…"), which only the detail record returns.
- **Dated**: the list's year field is an era string, e.g. 元禄七刊 (Genroku 7, printed). `nijl_era.py` converts it with a table of 250 Japanese eras and the historical periods. 25.0% of works carry a year, 26.7% at least an era or a period. The year is mostly a printing year (33,593), a preface (9,971), a performance (7,629) or a colophon (4,306); 81,453 years give no basis. By century of the work's year: 1400s 2,024; 1500s 3,088; 1600s 15,342; 1700s 46,952; 1800s 55,405. Japanese printing for sale starts around 1600, so the 1400-1700 window is mostly the 17th century.
- **Printed vs manuscript**: in the full list, 80,696 works have a printed held copy (刊), 182,218 have a manuscript (写) and 15,602 have both. Counting the 国書総目録 holdings text too, the sample of 1,000 gives 18.5% [16.2-21.0] of works printed and 76.4% [73.7-78.9] manuscript.
- **Window**: in the sample (seed 1310), 6.0% [4.7-7.6] of works have a work or edition year in 1400-1700, and 2.3% [1.5-3.4] of works are printed and dated in the window. Over 513,798 works, that is about 11,800 printed works [7,900-17,600]. In the full list, 4,626 works have a printed held copy and a work year in 1400-1700. That is a floor, because it misses 国書総目録-only printed works.
  - *Correction, 2026-12-03 (#1326):* the 11,800 read `syear` alone. NIJL stores a copy's date as a range, and a copy dated only 「江戸」 is `syear` 1603 to `eyear` 1868, so every undated Edo print counted as 1603. Taking a copy's year only when its range is 20 years or less, a stratified sample of 8,900 detail records puts the frame at about 7,900 works [7,600-8,200] (6,300 [5,900-6,600] by held printed copies alone). See `2026-12-03-japanese-census-1326.md`.
- **Kanbun vs Japanese**: not recorded. `shubetsu` is J (和書, 502,373), C (漢籍, Chinese books, 4,902) or A (Meiji and Western, 6,523). Kanbun by Japanese authors sits under J. Genre keywords with 漢 (漢詩, 漢学, …) are on 20,951 works (4.1%), which is a floor.
- **Fit to USTC**: complete in intent, one row per work, the same kind of printed flag, and free to reuse. Unlike USTC, two thirds of works are undated, and a work's date can be composition, preface or printing. A frame should therefore be drawn from works with a printed edition dated by its own year (`syear` in the detail record), not by the work's year.

### 2. Chinese

**Siku Zongmu with 存目.** The frame is already in `siku-census-784/zongmu-frame.json`: 10,254 提要, of which 3,489 were copied into the Siku and 6,765 are 存目. 92.1% name a dynasty (copied 92.8%, 存目 92.1%). Ming authors are 18.8% of the copied works and 52.8% of the 存目, 4,229 in all. It is still a selection: what reached the editors, and what they chose to copy or only describe.

**明史·藝文志.** Juan 96-99 come from zh.wikisource as raw wikitext, and `mingshi-yiwenzhi.py` parses them into title, juan count, author, 部 and 類. It finds 4,714 titles where the class totals state 4,633 部 (101.7%), across 35 classes. Four classes come out more than 5 over (書 104 against 88, 禮 118/107, 歷數 65/31, 藝術 122/116), where some notes parse as titles; 別集 comes out under (1,158/1,188). Every entry is by a Ming author, so the whole frame is dated by dynasty and falls inside the window, with no years. It is complete in intent for Ming writing as the Qing compilers knew it, but it is not a print register: it lists works, printed or not.

**NLC 全国古籍普查登记基本数据库** (http://202.96.31.78/xlsworkbench/publish): 991,408 records and 9,498,068 volumes (册) from 341 institutions (site banner, 2026-04-22). Each record is a holding copy. The site has a search interface, but no export, no API and no terms page, so it was not harvested. **中國古籍總目** (2009-13) is copyrighted print, and no open data was found.

### 3. Arabic

**OpenITI.** The kitab-metadata-automation output (2026-11-28) lists 8,880 works by 3,387 authors. That is the same file, at nearly the same count (~8.9K), that `scripts/works-catalog/ingest-openiti.mjs` read in June; Zenodo release 2025.1.9 is CC BY-NC-SA 4.0. Every URI starts with the author's death year AH, so every work is dated, by author death. 1,263 works (14.2%) are by authors who died 803-1112 AH (about 1400-1700). It covers texts someone has digitised, not a register of works, so it is a selected frame.

**Kashf al-ẓunūn** (OpenITI `1067HajjiKhalifa.KashfZunun.JK000468-ara1`). `kashf-entries.py` splits the text on its headings into 14,903 headwords. Flügel's numbering ends at about 14,997 in vol. 6, so the split matches. 5,139 headwords (34.5%) give a death date ("المتوفى سنة N"); 1,477 of those died 803-1112 AH, which is 9.9% of all headwords and 28.7% of the dated ones. 1,507 headwords list commentaries inside the entry, so there are more works than headwords. Flügel's Latin edition (1835-58, 7 vols) is on IA as Google scans (NOT_IN_COPYRIGHT, `lexiconbibliogr00-08elgoog`) and as DLI scans. The OpenITI text makes it unnecessary for building the frame.

**Brockelmann GAL, 1898-1902** (IA `geschichtederar01brocgoog`, 1,275 leaves, public domain). Ten leaves were drawn with seed 1310. Two are the title index and one is narrative prose. Three register leaves (696, 821, 952) were read by eye: 12 author entries, 8 with an explicit death date, about 33 works. A regex over the IA text found 10 entries and 4 deaths on the same leaves, and on others the OCR garbles the dates ("1^^45,1035"). Text parsing will not do; the frame needs a vision read, as Aufrecht did (#1304). The unit is an author with numbered works, about 4 authors and 11 works a register page, so a 1,000-work frame takes about 90-100 page reads. The Supplementbände (1937-42, Brill) are in copyright: terms only.

### 4. Sanskrit

**PANDiT**: Cloudflare returned 403 to all three scripted requests, and the export needs a signed-in browser session (`scripts/works-catalog/README.md`). **Stopped per the brief (login).** **New Catalogus Catalogorum**: vols 1-38 are on IA as user uploads labelled CC0, but the copyright is the University of Madras / NMM. Vol. 38 (2015) runs from samāṃsaśrāddhanirṇaya to sārahālāhala, and about 42 volumes existed by 2019: terms only. **CESS** (Pingree, APS 1970-94): Series A vols 1-5 are on IA (`PingreeCESS`, CC BY-NC-ND 3.0) and in NYU ISAW's AWDL. It covers authors a-v (ś ṣ s h were never published) and the exact sciences only. The unit is an author, with dates: terms only.

### Recommendation: the next two frames

The USTC frames (`2026-11-28-denominator-composition-1303.md`) are measured on three things: every edition printed in the language, a work as the unit, and an imprint date on nearly every record. Their denominators include 4-18% translations into the language and 39-64% ephemera. Against those tests:

1. **NIJL Kokusho, printed works 1400-1700** (about 11,800 works [7,900-17,600]). It is the only candidate that is complete in intent, one row per work, says printed or manuscript, and is free to reuse. Draw the census sample from works with a printed copy dated by its own year (`syear`) in 1400-1700, and record kanbun vs Japanese per work during the census, because the catalogue does not. Building the frame costs no model calls, only free detail requests. Expect a 17th-century-heavy frame with many commercial genres (俳諧, 咄本, 往来物). Like USTC's ephemera, those may need the #1303 composition split.
2. **Mingshi yiwenzhi** (4,714 works). It is complete in intent for one dynasty, wholly inside the window, already parsed, and public domain. Set against the Siku frame, it shows how much the editors' selection moved the Chinese share. Its limits are dynasty-level dates (1368-1644, not 1400-1700) and no printed/manuscript distinction.

**Next after those: Kashf al-ẓunūn** as the first Arabic frame. It is complete in intent, one row per work, machine-readable and free to parse. But only 34.5% of entries are dated (by author death), and the printing distinction does not apply: almost nothing in Arabic was printed before 1700. It is a works frame like Siku, not a print frame like USTC. GAL would date more authors but needs about 100 vision reads. The Sanskrit candidates fail on access (PANDiT login, NCC copyright) or on selection (CESS), so Aufrecht (#1304) stays the Sanskrit route.

**Limits.** NIJL shares come from a sample of 1,000 (Wilson 95%). The era table is accurate to about ±1 year at era boundaries. "Dated" means different things in different catalogues: an imprint year (USTC, NIJL `syear`), a dynasty (Siku, Mingshi) or an author's death (OpenITI, Kashf). The scorecard keeps them apart, and they should not be compared as one number. The Mingshi parse overcounts by 1.7%, and the four classes that come out over have not been cleaned.
