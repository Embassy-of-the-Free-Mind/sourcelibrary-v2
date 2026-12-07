#!/usr/bin/env python3
"""#1030 step 1: the typed-edition source register, scripts/eval/typed-editions/sources.json.

PRIOR ART: v2#5935 (the source list this starts from); scripts/eval/typed-refs-6012/ (DTA, CAMENA,
EEBO-TCP); the experiment files named per source below. None of them is a register: each covers its
own sources. This merges static facts about each source with what the survey measured
(SCRATCH/stats.json from build.py, SCRATCH/confirm/*.jsonl from confirm.py).

    python3 -I register.py SCRATCH

Licence fields are what each project states on its site or repository as of 2026-11-25.
`licence_checked: false` marks a licence recalled rather than read on the source's own page
this run: read it there before publishing anything derived from that source. Private scoring
(CER of our pages against the edition, on our servers, publishing only numbers, ids and offsets)
is what #1030 needs; publishing edition text is out of scope everywhere.
"""
import json, os, sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))

# status: surveyed = catalogue matched + text check on a sample in this job;
#         prior = already aligned by an earlier issue (rows imported into matches.jsonl);
#         prior-cited = aligned earlier, rows not imported (see `prior`);
#         not-surveyed = listed, not matched this run (reason in `note`); unreachable = refused twice.
# #1043: the TCP licences, read on the TCP's own pages (sha256 of the HTML) and in the headers of the texts used.
TCP_LICENCE_CHECK = {
 "eebo-tcp": {
  "read_on": "2026-11-26",
  "issue": "#1043",
  "pages": [
   {
    "url": "https://www.textpartnership.net/pages/eebo-tcp.html",
    "sha256_html": "9552ed15f2cd45b21351c86aa5d3805f620c4d2f48e802594617b60c3e892d3d",
    "note": "textcreationpartnership.org now redirects here (the TCP editors' companion site)"
   }
  ],
  "quotes": [
   "The 25,368 texts in EEBO-TCP Phase I, initially available only to institutions that contributed to their creation, were released to the general public on January 1, 2015, and are therefore currently available for access, distribution, use, or reuse by anyone.",
   "Since 2020, the total number of books available in Phase II came to 34,963."
  ],
  "headers": "the TEI header <availability> of each text used: 67 Phase I and 22 Phase II texts carry the CC0 1.0 dedication; 1 Phase I header still carries the pre-2015 partner-only statement, which the release above supersedes (as #6012 found)",
  "verdict": "Phase I and Phase II both public (CC0 in the headers). Internal scoring allowed; nothing is redistributed by #1043 (ids, offsets and hashes only)."
 },
 "ecco-tcp": {
  "read_on": "2026-11-26",
  "issue": "#1043",
  "pages": [
   {
    "url": "https://www.textpartnership.net/pages/ecco-tcp.html",
    "sha256_html": "a1c242f2637fc653fe6f52ed8e298527aa391c9490513471a992a7c5ea371a66"
   }
  ],
  "quotes": [
   "Because there are no longer any restrictions on how the ECCO-TCP texts may be used and shared, users have made this data and metadata available in various forms and formats around the Web."
  ],
  "headers": "all 30 texts used (GitHub TEI P5): \"This Phase I text is available for reuse, according to the terms of Creative Commons 0 1.0 Universal.\"",
  "verdict": "CC0. Internal scoring allowed; nothing is redistributed by #1043."
 },
 "evans-tcp": {
  "read_on": "2026-11-26",
  "issue": "#1043",
  "pages": [
   {
    "url": "https://www.textpartnership.net/pages/evans-tcp.html",
    "sha256_html": "4687f2b4900bea1f3ce79ddce2c8bcfefaf4de6d24e7dff9efd97ca06e2a4582"
   }
  ],
  "quotes": [
   "Evans-TCP keyed and encoded 4,977 early American texts, which are available online to the public at large through either interactive search or (as with the other TCP collections) bulk download."
  ],
  "headers": "all 12 texts used (GitHub TEI P5): \"This Phase I text is available for reuse, according to the terms of Creative Commons 0 1.0 Universal.\"",
  "verdict": "CC0 (per text header; the site page states public access, not the licence). Internal scoring allowed; nothing is redistributed by #1043."
 }
}

S = [
    # --- Chinese / Japanese / Korean ---
    dict(id='kanripo', name='Kanseki Repository (Kanripo)', url='https://github.com/kanripo', languages=['zh'],
         size='~9,000 texts (KR1–KR6), many with several witnesses (WYG = Siku Quanshu Wenyuange)', licence='CC BY-SA 4.0 (per repository)', licence_checked=False,
         redistribution=True, private_scoring=True, access='git (one repository per text)', match_fields=['work id (KRxxxx)', 'title', 'author', 'witness/edition branch'],
         page_markers='yes: <pb> per leaf side of the witness (WYG = our Siku scans)', status='prior',
         prior=['v2#5935', 'v2#5600', '#7503', 'scripts/eval/experiments/2026-11-25-typed-gt-845.md'],
         note='Same edition only for the WYG witness against our Siku Quanshu scans; other books carry a Kanripo work_id (same work).'),
    dict(id='cbeta', name='CBETA', url='https://github.com/cbeta-git/xml-p5', languages=['zh'], size='Taishō + Xuzangjing + others, ~4,900 texts',
         licence='CC BY-NC-SA 3.0 TW', licence_checked=False, redistribution='non-commercial', private_scoring=True, access='git (TEI P5)',
         match_fields=['Taishō number', 'title', 'translator'], page_markers='yes: Taishō page/register/line (lb n=)', status='prior',
         prior=['v2#5566', 'v2#6101 (54 books, CBETA print)', 'v2#5935']),
    dict(id='ctext', name='Chinese Text Project', url='https://ctext.org', languages=['zh'], size='~30,000 titles (most uncorrected OCR in the wiki)',
         licence='site terms: no bulk download; API with key and daily limit', licence_checked=False, redistribution=False, private_scoring='by API only',
         access='API (key)', match_fields=['title', 'author', 'dynasty', 'edition scan id'], page_markers='yes for wiki texts tied to a scan', status='not-surveyed',
         note='Terms forbid bulk download; Kanripo covers the same canon openly. Only the hand-corrected texts are ground truth.'),
    dict(id='sat', name='SAT Daizōkyō Text Database (Taishō)', url='https://21dzk.l.u-tokyo.ac.jp/SAT/', languages=['zh'], size='Taishō 85 vols',
         licence='free to use, no bulk redistribution', licence_checked=False, redistribution=False, private_scoring=True, access='web',
         match_fields=['Taishō number'], page_markers='yes: page/register/line', status='not-surveyed', note='Same text as CBETA for the Taishō; CBETA is the git copy.'),
    dict(id='itkc', name='Korean Classics DB (ITKC)', url='https://db.itkc.or.kr', languages=['zh', 'ko'], size='Korean literary collections (文集), Annals, translations',
         licence='KOGL / site terms', licence_checked=False, redistribution='check', private_scoring=True, access='web + Open API',
         match_fields=['title', 'author', 'collection id'], page_markers='some (leaf numbers of the base print)', status='prior-cited',
         prior=['scripts/eval/experiments/2026-11-25-typed-gt-845.md']),
    dict(id='abc-kbj', name='ABC 한국불교전서 (Dongguk)', url='https://kabc.dongguk.edu', languages=['zh', 'ko'], size='Korean Buddhist canon (H numbers)',
         licence='site terms', licence_checked=False, redistribution='check', private_scoring=True, access='web', match_fields=['H number', 'title'],
         page_markers='yes: vol/page of 韓國佛教全書', status='not-surveyed', note='Our Korean books: 382; none matched to H numbers yet.'),
    dict(id='wikisource-ja', name='Japanese Wikisource', url='https://ja.wikisource.org', languages=['ja', 'zh'], size='~10K pages', licence='CC BY-SA 4.0 / PD',
         licence_checked=False, redistribution=True, private_scoring=True, access='MediaWiki API', match_fields=['title', 'author'], page_markers='rarely (few Index pages)',
         status='prior-cited', prior=['scripts/eval/experiments/2026-11-25-typed-gt-845.md (zh/ja Wikisource pages)']),
    dict(id='aozora', name='Aozora Bunko', url='https://www.aozora.gr.jp', languages=['ja'], size='~17,000 works', licence='works PD in Japan; input free to reuse',
         licence_checked=False, redistribution=True, private_scoring=True, access='CSV catalogue + git (aozorabunko/aozorabunko)',
         match_fields=['title', 'author', 'base edition (底本) with publisher/year'], page_markers='no', status='not-surveyed',
         note='Mostly Meiji–Shōwa literature in modern typesetting; our 516 Japanese books are mostly older prints and MSS. Low expected yield.'),
    dict(id='j-texts', name='J-TEXTS 日本文学電子図書館', url='http://www.j-texts.com', languages=['ja'], size='~1,000 classical works', licence='site terms',
         licence_checked=False, redistribution='check', private_scoring=True, access='web', match_fields=['title'], page_markers='no', status='not-surveyed'),
    dict(id='nijl', name='NIJL (国文学研究資料館) datasets', url='https://codh.rois.ac.jp/pmjt/', languages=['ja'], size='kuzushiji datasets, ~3,000 books of images, partial transcriptions',
         licence='CC BY-SA 4.0', licence_checked=False, redistribution=True, private_scoring=True, access='bulk download',
         match_fields=['NIJL book id', 'title'], page_markers='yes (per image, character boxes)', status='not-surveyed',
         note='Character-level transcriptions of the same images where our book is a NIJL scan: the one kuzushiji reference.'),
    # --- Tibetan ---
    dict(id='esukhia-openpecha', name='Esukhia / OpenPecha e-texts (Derge Kangyur, Tengyur)', url='https://github.com/OpenPecha', languages=['bo'],
         size='Derge Kangyur + Tengyur, thousands of OpenPecha pechas', licence='CC0 (most OpenPecha) / per repo', licence_checked=False, redistribution=True,
         private_scoring=True, access='git', match_fields=['Toh number', 'BDRC work/instance id'], page_markers='yes: folio + side (Derge)', status='prior-cited',
         prior=['v2#5497', 'v2#5829', 'v2#4523 (100 Kangyur books)', 'v2#5665']),
    dict(id='bdrc-etexts', name='BDRC e-texts', url='https://www.bdrc.io', languages=['bo'], size='~20K volumes of e-text (much of it OCR)', licence='per collection',
         licence_checked=False, redistribution='check', private_scoring=True, access='API / OpenPecha export', match_fields=['BDRC W/I ids'],
         page_markers='yes (per image)', status='not-surveyed', note='Only the hand-keyed collections (ACIP, Esukhia) are ground truth.'),
    # --- Hebrew ---
    dict(id='sefaria', name='Sefaria', url='https://www.sefaria.org', languages=['he', 'arc'], size='~6,600 texts in the table of contents',
         licence='per version: CC0, CC BY, PD, some CC BY-NC', licence_checked=False, redistribution='per version', private_scoring=True,
         access='API (index, texts) + download/version merged.txt + git Sefaria-Export', match_fields=['title (en, he)', 'categories', 'version title names the print'],
         page_markers='no for most; Talmud by daf (Vilna)', status='surveyed', prior=['v2#5560 (6 books)', '2026-11-22 collate-opus-sefaria']),
    # --- Pali / Sanskrit / Indic ---
    dict(id='vri', name='VRI Chaṭṭha Saṅgāyana (CSCD)', url='https://tipitaka.org', languages=['pi'], size='Tipiṭaka + commentaries',
         licence='free distribution (VRI)', licence_checked=False, redistribution=True, private_scoring=True, access='bulk XML (tipitaka.org / GitHub mirrors)',
         match_fields=['nikāya/book'], page_markers='yes: Myanmar/PTS/VRI page numbers', status='prior', prior=['v2#5935']),
    dict(id='suttacentral', name='SuttaCentral (bilara-data)', url='https://github.com/suttacentral/bilara-data', languages=['pi', 'sa', 'zh', 'bo'],
         size='Pali canon segmented + parallels', licence='CC0', licence_checked=False, redistribution=True, private_scoring=True, access='git (JSON)',
         match_fields=['sutta id'], page_markers='PTS page refs in some texts', status='not-surveyed', note='Root text is the Mahāsaṅgīti = VRI lineage; VRI already covers our Pali.'),
    dict(id='gretil', name='GRETIL', url='https://gretil.sub.uni-goettingen.de', languages=['sa'], size='~1,600 TEI files (Sanskrit), plus Pali, Prakrit, Tamil links',
         licence='most files "for reference only"; free for research', licence_checked=False, redistribution=False, private_scoring=True,
         access='bulk TEI download (index page gretil.html)', match_fields=['work title', 'author', 'input-by / base edition in header'],
         page_markers='rarely; verse numbers', status='surveyed', prior=['#5488', 'Whish147 GRETIL pilot'],
         note='Texts are romanized (IAST); the text check transliterates our Devanagari OCR and compares letter 12-grams.'),
    dict(id='dcs', name='Digital Corpus of Sanskrit (DCS)', url='https://github.com/OliverHellwig/sanskrit', languages=['sa'], size='~650K sentences, lemmatised',
         licence='CC BY 4.0', licence_checked=False, redistribution=True, private_scoring=True, access='git (CoNLL-U)', match_fields=['text name'], page_markers='no',
         status='not-surveyed', note='Overlaps GRETIL texts (Hellwig input); sentence-level, no page markers.'),
    # --- Arabic / Persian ---
    dict(id='openiti', name='OpenITI', url='https://openiti.org', languages=['ar', 'fa'], size='~10,000 texts (primary versions)', licence='CC BY-NC-SA 4.0 (corpus release)',
         licence_checked=False, redistribution='non-commercial', private_scoring=True, access='metadata TSV + raw GitHub (per version)',
         match_fields=['author (ar/lat)', 'title (ar/lat)', 'death date AH', 'ed_info names the print'], page_markers='yes: PageV##P### of the base print', status='surveyed',
         note='Many versions are uncorrected OCR (flagged in metadata); only corrected ones are ground truth.'),
    dict(id='ganjoor', name='Ganjoor', url='https://ganjoor.net', languages=['fa'], size='~200 poets', licence='site/API, content PD; code GPL', licence_checked=False,
         redistribution=True, private_scoring=True, access='API', match_fields=['poet', 'book'], page_markers='no', status='prior-cited',
         prior=['v2#5525 (21 books)', 'scripts/eval/experiments/2026-11-25-typed-gt-845.md']),
    dict(id='dbi', name='Digital Bibliotheca Islamica / al-Maktaba al-Shamela', url='https://shamela.ws', languages=['ar'], size='~8,000 books',
         licence='unstated', licence_checked=False, redistribution=False, private_scoring='check', access='app download', match_fields=['title', 'author', 'print edition'],
         page_markers='yes: page numbers of the print', status='not-surveyed', note='OpenITI ingests Shamela; matching OpenITI covers it.'),
    # --- Greek / Latin ---
    dict(id='perseus', name='Perseus canonical-greekLit / canonical-latinLit', url='https://github.com/PerseusDL', languages=['grc', 'la', 'en'],
         size='~2,800 work folders, ~8,000 editions and translations', licence='CC BY-SA 4.0', licence_checked=True, redistribution=True, private_scoring=True,
         access='git (TEI, CTS metadata __cts__.xml)', match_fields=['CTS urn', 'author (groupname)', 'work title', 'edition description (editor, place, year)'],
         page_markers='no (citation units: book/chapter/section)', status='surveyed'),
    dict(id='first1k-greek', name='First1KGreek (Open Greek and Latin)', url='https://github.com/OpenGreekAndLatin/First1KGreek', languages=['grc', 'la'],
         size='~300 authors, Greek 1st–3rd c. CE editions', licence='CC BY-SA 4.0', licence_checked=True, redistribution=True, private_scoring=True,
         access='git (TEI, CTS)', match_fields=['CTS urn', 'author', 'title', 'edition description'], page_markers='some files carry <pb> of the base edition', status='surveyed'),
    # #1026 (Derek 2026-11-25): Byzantine/patristic Greek. Registered, not surveyed; the last three are priors only, never fetched.
    dict(id='diorisis', name='Diorisis Ancient Greek Corpus', url='https://doi.org/10.6084/m9.figshare.6187256', languages=['grc'], size='820 texts, Homer to 5th c. CE, lemmatised', licence='CC BY-SA 4.0 (texts drawn from Perseus and other open corpora)', licence_checked=False, redistribution=True, private_scoring=True, access='download (XML)', match_fields=['author', 'title', 'TLG number'], page_markers='no', status='not-surveyed', note='#1026 scope (Derek 2026-11-25). Texts largely re-encode Perseus/Bibliotheca Augustana, so they add few editions; useful for later and Christian authors Perseus lacks.'),
    dict(id='papyri-info', name='papyri.info DDbDP (Duke Databank of Documentary Papyri)', url='https://papyri.info', languages=['grc'], size='~70,000 documentary texts', licence='CC BY 3.0', licence_checked=False, redistribution=True, private_scoring=True, access='git (idp.data, EpiDoc TEI)', match_fields=['edition siglum (P.Oxy. vol/no)', 'TM number'], page_markers='line numbers of the papyrus, not of a print', status='not-surveyed', note='#1026 scope. Matches only our printed papyrus editions (P.Oxy. and similar), page by text number.'),
    dict(id='open-septuagint', name='Septuagint, open texts (Swete 1909 on Wikisource / Internet Archive; CATSS for study)', url='https://el.wikisource.org', languages=['grc'], size='whole LXX', licence='Swete: public domain; Rahlfs 1935 and CATSS: restricted (not used)', licence_checked=False, redistribution='Swete only', private_scoring=True, access='MediaWiki API / IA text', match_fields=['book', 'chapter:verse', 'edition (Swete, Sixtine, Aldine)'], page_markers='Swete page numbers in the IA scan', status='not-surveyed', note='#1026 scope. Our printed Bibles differ in base text (Sixtine 1587 against Vaticanus): score same-edition only.'),
    dict(id='sblgnt', name='SBL Greek New Testament', url='https://github.com/LogosBible/SBLGNT', languages=['grc'], size='27 books', licence='CC BY 4.0 (relicensed; check the repository LICENSE)', licence_checked=False, redistribution=True, private_scoring=True, access='git (plain text, by verse)', match_fields=['book', 'chapter:verse'], page_markers='no', status='not-surveyed', note='#1026 scope. A modern critical text: early printed NTs (Textus Receptus) differ by edition, so it is a work match, not an edition match.'),
    dict(id='tlg', name='Thesaurus Linguae Graecae', url='https://stephanus.tlg.uci.edu', languages=['grc'], size='~110M words', licence='subscription; no redistribution', licence_checked=True, redistribution=False, private_scoring=False, access='none (never fetched)', match_fields=['TLG author/work number'], page_markers='edition page refs in the canon', status='not-surveyed', note='#1026 scope: prior only. Used to name the work and edition a page belongs to, never fetched or scored against.'),
    dict(id='doml', name='Dumbarton Oaks Medieval Library (Greek series)', url='https://www.doaks.org/resources/publications/doaks-online-publications/doml', languages=['grc'], size='~60 Greek volumes', licence='in copyright', licence_checked=True, redistribution=False, private_scoring=False, access='none (never fetched)', match_fields=['author', 'work'], page_markers='no', status='not-surveyed', note='#1026 scope: prior only.'),
    dict(id='ccsg', name='Corpus Christianorum Series Graeca', url='https://www.brepols.net', languages=['grc'], size='~90 volumes', licence='in copyright', licence_checked=True, redistribution=False, private_scoring=False, access='none (never fetched)', match_fields=['author', 'work', 'CPG number'], page_markers='no', status='not-surveyed', note='#1026 scope: prior only.'),
    dict(id='latin-library', name='The Latin Library', url='https://www.thelatinlibrary.com', languages=['la'], size='~2,000 HTML files',
         licence='unstated', licence_checked=False, redistribution='check', private_scoring=True, access='web (HTML, no catalogue)', match_fields=['author', 'title (file name)'],
         page_markers='no', status='not-surveyed', note='No catalogue or edition statement; base editions unknown. Corpus Corporum and Perseus cover the classical canon with provenance.'),
    dict(id='corpus-corporum', name='Corpus Corporum (Zürich)', url='https://mlat.uzh.ch', languages=['la'], size='~150M words; includes PL (Migne) and medieval Latin',
         licence='per collection', licence_checked=False, redistribution='check', private_scoring=True, access='web + TEI downloads', match_fields=['author', 'title', 'PL volume'],
         page_markers='PL column numbers for Migne', status='not-surveyed', note='The Migne PL texts carry column numbers: worth a survey against our PL volumes.'),
    dict(id='camena', name='CAMENA (Neo-Latin, Mannheim)', url='https://github.com/nevenjovanovic/camena-neolatinlit', languages=['la'], size='~1,500 early-modern Latin prints',
         licence='free for research (GitHub mirror)', licence_checked=False, redistribution='check', private_scoring=True, access='git (TEI)', match_fields=['author', 'title', 'year'],
         page_markers='yes: <pb> of the print', status='prior', prior=['v2#6012', 'v2#5126']),
    # --- European vernaculars ---
    dict(id='wikisource', name='Wikisource (la, de, fr, en, it, es, nl, el)', url='https://wikisource.org', languages=['la', 'de', 'fr', 'en', 'it', 'es', 'nl', 'el'],
         size='Index pages (proofread scans): Wikidata P1957 + every Index page on 8 wikis', licence='CC BY-SA 4.0 / PD', licence_checked=False, redistribution=True,
         private_scoring=True, access='MediaWiki API (needs a UA with contact URL; 429 otherwise)', match_fields=['scan file name (often an IA id)', 'Wikidata title/author/date'],
         page_markers='yes: one Page: per scan image', status='surveyed', prior=['v2#4523 (Wikisource reference error)'],
         note='Many Index pages have no transcribed pages: 11 of 40 sampled.'),
    dict(id='gutenberg', name='Project Gutenberg', url='https://www.gutenberg.org', languages=['en', 'de', 'fr', 'la', 'it', 'es', 'nl'], size='~75,000 e-books',
         licence='PD in the US + PG licence', licence_checked=False, redistribution=True, private_scoring=True, access='catalogue CSV + mirror (gutenberg.pglaf.org; gutenberg.org was down)',
         match_fields=['title', 'author'], page_markers='no; edition rarely stated', status='surveyed'),
    dict(id='dta', name='Deutsches Textarchiv', url='https://www.deutschestextarchiv.de', languages=['de'], size='~1,500 prints 1600–1900 (core) + extensions',
         licence='CC BY-SA 4.0 (core)', licence_checked=False, redistribution=True, private_scoring=True, access='bulk TEI', match_fields=['author', 'title', 'year', 'scan source'],
         page_markers='yes: <pb> with facsimile number', status='prior', prior=['v2#6012', 'v2#5126', 'v2#4925']),
    dict(id='eebo-tcp', name='EEBO-TCP', url='https://github.com/textcreationpartnership', languages=['en', 'la'], size='~60,000 texts (Phase I + II)', licence='CC0 (Phase I released 2015-01-01; Phase II released 2020)',
         licence_checked=True, licence_check=TCP_LICENCE_CHECK['eebo-tcp'], redistribution=True, private_scoring=True, access='git (one repo per text) + TCP.csv', match_fields=['STC/Wing number', 'author', 'title', 'date'],
         page_markers='yes: <pb> per image of the EEBO (UMI) scan', status='surveyed', prior=['v2#6012', 'v2#5488 (52 books)']),
    dict(id='ecco-tcp', name='ECCO-TCP', url='https://github.com/textcreationpartnership', languages=['en'], size='~2,500 texts', licence='CC0', licence_checked=True, licence_check=TCP_LICENCE_CHECK['ecco-tcp'],
         redistribution=True, private_scoring=True, access='git', match_fields=['ESTC', 'author', 'title', 'date'], page_markers='yes: <pb>', status='surveyed'),
    dict(id='evans-tcp', name='Evans-TCP', url='https://github.com/textcreationpartnership', languages=['en'], size='~5,000 texts', licence='CC0', licence_checked=True, licence_check=TCP_LICENCE_CHECK['evans-tcp'],
         redistribution=True, private_scoring=True, access='git', match_fields=['Evans number', 'author', 'title', 'date'], page_markers='yes: <pb>', status='surveyed'),
    dict(id='gallica-text', name='Gallica plein texte (human-keyed only)', url='https://gallica.bnf.fr', languages=['fr', 'la'], size='a minority of documents are keyed ("mode texte" ≥ 99.9%)',
         licence='free non-commercial reuse (BnF terms)', licence_checked=False, redistribution='non-commercial', private_scoring=True, access='Gallica API (texteBrut) per ark',
         match_fields=['ark id (same scan)', 'title', 'author', 'date'], page_markers='yes: per view (f1, f2...)', status='not-surveyed',
         note='Needs our ark-id holdings joined to the keyed-text flag; OCR text is not ground truth. Next survey candidate for French.'),
    # --- Other scripts ---
    dict(id='syriac-corpus', name='Digital Syriac Corpus', url='https://syriaccorpus.org', languages=['syc'], size='~600 texts', licence='CC BY 4.0 (most)',
         licence_checked=False, redistribution=True, private_scoring=True, access='git (srophe/syriac-corpus, TEI)', match_fields=['title', 'author', 'base edition'],
         page_markers='some (<pb> of the base edition)', status='not-surveyed', note='Our 578 Syriac books are mostly manuscripts; editions may match the few prints.'),
    dict(id='armenian', name='Armenian (Digital Library of Armenian Literature / ArmCorpus)', url='http://www.digilib.am', languages=['hy'], size='unknown',
         licence='unstated', licence_checked=False, redistribution='check', private_scoring='check', access='web', match_fields=['title', 'author'], page_markers='no',
         status='not-surveyed', note='No open corpus with edition provenance found this run.'),
    dict(id='betamasaheft', name="Beta maṣāḥǝft (Ge'ez)", url='https://betamasaheft.eu', languages=['gez'], size='~2,000 works, some texts', licence='CC BY-SA 4.0',
         licence_checked=False, redistribution=True, private_scoring=True, access='git (BetaMasaheft) + API', match_fields=['work id (LIT)', 'manuscript id'],
         page_markers='folio refs for transcribed manuscripts', status='not-surveyed'),
    dict(id='coptic-scriptorium', name='Coptic Scriptorium', url='https://copticscriptorium.org', languages=['cop'], size='~60 documents', licence='CC BY 4.0',
         licence_checked=False, redistribution=True, private_scoring=True, access='git (CopticScriptorium/corpora)', match_fields=['manuscript siglum', 'work'],
         page_markers='yes: manuscript page/column', status='prior-cited', prior=['v2#5778 (7 books)']),
    dict(id='ocs', name='Old Church Slavonic (TOROT / Corpus Cyrillo-Methodianum)', url='https://torottreebank.github.io', languages=['cu'], size='Codex Marianus, Suprasliensis, ...',
         licence='CC BY-NC-SA 3.0', licence_checked=False, redistribution='non-commercial', private_scoring=True, access='git (PROIEL XML)', match_fields=['manuscript'],
         page_markers='folio refs', status='not-surveyed'),
    dict(id='nahuatl', name='Nahuatl (e.g. Online Nahuatl Dictionary texts, Axolotl corpus)', url='https://github.com/ElotlMX/axolotl', languages=['nah'], size='small',
         licence='per text', licence_checked=False, redistribution='check', private_scoring=True, access='git / web', match_fields=['title'], page_markers='no',
         status='not-surveyed'),
    # --- In-house ---
    dict(id='hand-gt', name='Hand-keyed ground truth (this repo)', url='scripts/eval/ground-truth/', languages=['la', 'de', 'en', 'grc', 'he', 'ar', 'zh'],
         size='55 pages', licence='ours', licence_checked=True, redistribution=True, private_scoring=True, access='repo', match_fields=['book_id', 'page'],
         page_markers='per page', status='prior-cited', prior=['scripts/eval/ground-truth/*.json', 'v2#7966 (115 human-typed pages)']),
]


def main(scratch):
    stats = json.load(open(f'{scratch}/stats.json'))
    conf = defaultdict(Counter)
    for fn in os.listdir(f'{scratch}/confirm'):
        if fn.endswith('.jsonl'):
            for l in open(f'{scratch}/confirm/{fn}'):
                r = json.loads(l)
                conf[r['source']][r['verdict']] += 1
    out = []
    for s in S:
        st = stats.get(s['id'])
        if st:
            s['survey'] = {
                'books_matched': st['books'], 'same_edition': st.get('conf:same-edition', 0), 'same_work': st.get('conf:same-work', 0),
                'pages_of_matched_books': st['pages'], 'page_alignable_books': st.get('page_alignable_books', 0),
                'books_live': st.get('status:live', 0), 'books_held': st.get('status:held', 0), 'books_hidden': st.get('status:hidden', 0),
                'already_aligned': st.get('verified:aligned', 0),
            }
        c = conf.get(s['id'])
        if c:
            judged = c['confirmed'] + c['not-found']
            s['text_check'] = {
                **dict(c), 'judged': judged, 'precision': round(c['confirmed'] / judged, 2) if judged else None,
                'rule': 'our stored OCR, 8 interior pages per book; a page is found at containment >= 0.2 of its 4-grams (Sanskrit: letter 12-grams); '
                        'a book is confirmed at >= 2 pages or half its pages. "not-found" includes a different translation or volume of the same work.',
            }
        out.append(s)
    meta = {'as_of': '2026-11-25', 'issue': '#1030', 'built_by': 'scripts/eval/typed-editions/register.py', 'match_table': 'scripts/eval/typed-editions/matches.jsonl',
            'counting': 'books with pages (pages_count > 0); live = visible && pages_count > 0; held and hidden reported separately (visibility-and-stats.md)'}
    json.dump({'meta': meta, 'sources': out}, open(f'{HERE}/sources.json', 'w'), indent=1, ensure_ascii=False)
    print(len(out), 'sources;', sum(1 for s in out if 'survey' in s), 'with matches;', sum(1 for s in out if 'text_check' in s), 'text-checked')


if __name__ == '__main__':
    main(sys.argv[1])
