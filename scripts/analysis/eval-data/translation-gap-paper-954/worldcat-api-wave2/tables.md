### WorldCat check of the blind spot, both waves (#954, #1217), 2026-11-27

Wave 2 (#1217): 1,070 works (1,000 every instrument called untranslated, 70 known translations), none of them in wave 1. 2,911 WorldCat queries answered with HTTP 200 (three author queries the server answered with 500 on every try were replaced by a narrower stand-in). One work, FR372 (French), has a blank title and no author, so nothing could be searched; it stays in the sample as searched with no records. 881 works returned at least one record (40,321 records); a Sonnet screen kept a candidate for 97; Opus, with web search, judged each of those. Controls and negatives were shuffled together and judged without their labels. Wave 1 (#954, 270 works) is in `../worldcat-api/`, unchanged.

Origin of a find: N written in the frame edition's language; V the frame edition is itself a translation from a third language; E it is a translation from English; X not this work after all. Only N counts against the paper's headline.

Wave 1:

| language | controls | found | negatives | found | N / V / E / X | uncertain |
|---|---|---|---|---|---|---|
| latin | 20 | 11 | 100 | 0 | 0 / 0 / 0 / 0 | 1 |
| german | 5 | 5 | 25 | 0 | 0 / 0 / 0 / 0 | 0 |
| french | 5 | 4 | 25 | 1 | 0 / 1 / 0 / 0 | 2 |
| italian | 5 | 5 | 25 | 0 | 0 / 0 / 0 / 0 | 0 |
| dutch | 5 | 2 | 25 | 2 | 1 / 0 / 1 / 0 | 0 |
| chinese | 5 | 2 | 25 | 0 | 0 / 0 / 0 / 0 | 2 |
| **all** | 45 | 29 | 225 | 3 | 1 / 1 / 1 / 0 | 5 |

Wave 2:

| language | controls | found | negatives | found | N / V / E / X | uncertain |
|---|---|---|---|---|---|---|
| latin | 9 | 5 | 100 | 1 | 0 / 1 / 0 / 0 | 0 |
| german | 3 | 3 | 175 | 0 | 0 / 0 / 0 / 0 | 3 |
| french | 24 | 18 | 175 | 2 | 2 / 0 / 0 / 0 | 1 |
| italian | 13 | 12 | 175 | 1 | 1 / 0 / 0 / 0 | 2 |
| dutch | 5 | 2 | 175 | 0 | 0 / 0 / 0 / 0 | 1 |
| spanish | 16 | 13 | 200 | 1 | 1 / 0 / 0 / 0 | 2 |
| **all** | 70 | 53 | 1000 | 5 | 4 / 1 / 0 / 0 | 9 |

Frame languages (latin, german, french, italian, dutch, spanish), WorldCat alone. Chinese is in wave 1 only and in none of these lines.

**Wave 1.** WorldCat recall on known translations: 27 of 40, 67.5% [52.0–79.9]. Origin-N hidden rate: 1 of 200, 0.50% [0.09–2.78]. Corrected for recall: point 0.74%, upper bound 5.34%.

**Wave 2.** WorldCat recall on known translations: 53 of 70, 75.7% [64.5–84.2]. Origin-N hidden rate: 4 of 1,000, 0.40% [0.16–1.02]. Corrected for recall: point 0.53%, upper bound 1.59%.

**Pooled.** WorldCat recall on known translations: 80 of 110, 72.7% [63.7–80.2]. Origin-N hidden rate: 5 of 1,200, 0.42% [0.18–0.97]. Corrected for recall: point 0.57%, upper bound 1.52%.

**Pooled, weighted by language.** The pooled sample has 200 negatives in each language; the frame's untranslated works are latin 39.2%, german 21.5%, french 14.0%, italian 9.6%, dutch 7.0%, spanish 8.7%. Weighted by those shares the origin-N hidden rate is 0.27% [0.08–0.91] (Wilson on Kish's effective n = 828). Corrected for the pooled recall: point 0.37%, upper bound 1.43%.

Unrounded, for headline-scenarios.py: weighted corrected point 0.3661%, upper bound 1.4346%.

The paper uses the weighted figures, because it multiplies the rate by the frame's untranslated works, where the languages are not equal. The recall stays pooled and unweighted: the controls are every known translation the panel confirmed, 8 to 29 per language, too few to weight.

**Complete or substantial finds only** (the headline counts a work translated whole or in a substantial part; IT533 and FR096 are excerpts): 3 of 1,200, 0.25% [0.09–0.73]; weighted 0.15% [0.03–0.73], corrected point 0.20%, upper bound 1.14%. The paper's rows count every origin-N find, excerpts included, so they lean high.

**Every uncertain verdict counted as an origin-N find** (12 in the frame languages, the opposite of the rule above): weighted 1.21% [0.66–2.21], corrected point 1.67%, upper bound 3.47%.

Every correction assumes WorldCat finds hidden translations as often as it found the known ones, and counts an uncertain verdict as not found. Wave 1's figures with the OpenAlex and Crossref probe (34 of 45 found by either) are in `../worldcat-api/tables.md` and are not pooled here.

Negatives with a translated or uncertain verdict:

- DU712 (wave 1, dutch), translated, origin N, complete, book: Anonymous translator ('A. Marsh, typogr.', attributed to Aphra Behn), The Ten Pleasures of Marriage (London, 1682) with its second part The Confession of the New Married Couple (1683); reprinted privately for William Godwin, Inc. in 1933 and by the Navarre Society in 1922 https://www.dbnl.org/tekst/_jaa008199601_01/_jaa008199601_01_0002.php
- G590 (wave 1, latin), uncertain: Anonymous (English version of a text attributed to Philips van Marnix van Sint-Aldegonde), 'The holy bull, and crusado of Rome', London: John Wolfe, 1588 (first printed at Middelburg by Richard Schilders), STC 12354
- ZH0342 (wave 1, chinese), uncertain, complete, book: Peter Acker, Liu Chuxuan (1147-1203) and his Commentary on the Daoist Scripture Huangdi yinfu jing, Harrassowitz (Asien- und Afrika-Studien der Humboldt-Universität zu Berlin 23), 2006 https://www.harrassowitz-verlag.de/title_3315.ahtml
- DU562 (wave 1, dutch), translated, origin E, complete, book: George Fox (original author, not a translator), 'To all magistrates and people in Christendom, and elsewhere: to turn from the persecuting mind...', [London], 1676 (Wing; EEBO-TCP B23158). This is the English source text that the 1679 German (Amsterdam) version translates. https://distantreader.org/stacks/earlyprint/txt/B23158.txt
- FR839 (wave 1, french), uncertain: Guadalupe Translations, 'The regulations of the Abbey of Our Lady of La Trappe in the form of constitutions', 1999 (contents unverified) https://search.worldcat.org/oclc/297186666
- FR089 (wave 1, french), uncertain: If the work is Ames's Medulla: The marrow of sacred divinity, translated anonymously from the Latin, London: Edward Griffin for Henry Overton (1642) / for John Rothwell (1643). Not shown to be this work. https://www.grubstreetproject.net/publications/R38609
- FR458 (wave 1, french), translated, origin V, excerpt, other: Roy J. Deferrari (tr.), The Sources of Catholic Dogma (English Denzinger), entry 'Errors (5) of Cornelius Jansen … condemned in the Constitution Cum occasione', Dz 1092–1096; Herder 1957, Loreto Publications reprint ©2002 https://www.clerus.org/bibliaclerusonline/EN/dxe.htm
- ZH0872 (wave 1, chinese), uncertain:
- IT554 (wave 2, italian), uncertain: T.S. (identified as Thomas Sydserf or Thomas Salusbury), Arnaldo, or, The injur'd lover. An excellent new romance, London: printed for Thomas Dring, 1660 (Wing B5241); its Italian source was not identified https://www.treccani.it/enciclopedia/girolamo-brusoni_(Dizionario-Biografico)/
- IT533 (wave 2, italian), translated, origin N, excerpt, article: Anne Borelli and Maria Pastore Passaro (trans.), 'Ruth and Micheas, Sermon XXVIII, "The Art of Dying Well": All Souls' Day, 2 November 1496', pp. 33-56 in Selected Writings of Girolamo Savonarola: Religion and Politics, 1490-1498, ed. Donald Beebe (Yale University Press, 2006) https://archive.org/stream/SelectedWritingsOfGirolamoSavonarola--ReligionAndPolitics149014982006/Selected%20Writings%20of%20Girolamo%20Savonarola%E2%80%94Religion%20and%20Politics,%201490-1498%20(2006)_djvu.txt
- FR915 (wave 2, french), uncertain: Anonymous translator, 'A remonstrance of the princes, to the French King. Dated the fourth of February' (signed Caesar de Vendosme, Henry de Lorraine Duke of Mayenne, Henry de la Tour Duke of Bouillon), printed in a London compilation for William Barret that opens with 'The French King's Declaration against the Dukes of Vendosme and Mayenne', 1617 https://distantreader.org/stacks/earlyprint/txt/A06365.txt
- FR096 (wave 2, french), translated, origin N, excerpt, article: Norman R. Shapiro (trans.), a Deshoulières selection in French Women Poets of Nine Centuries: The Distaff and the Pen, Johns Hopkins University Press, 2008 (bilingual anthology) https://sanmin.com.tw/product/index/002014034
- G199 (wave 2, latin), translated, origin V, complete, book: Swift Edgar (ed., with Angela M. Kinney), The Vulgate Bible: Douay-Rheims Translation (Challoner revision), Dumbarton Oaks Medieval Library, Harvard University Press, 2010-2013, 6 vols., Latin and English on facing pages https://openlibrary.org/books/OL25022862M
- FR060 (wave 2, french), translated, origin N, complete, book: Anonymous translator, 'Tarif, or A Bill of Rates, containing the Distribution of the Classes, and the Regulation of the Assessments of the General Poll-Tax', printed inside 'The French King's declaration for settling the general poll-tax: together with his edict ordering all communities...', London: Printed for Richard Baldwin, 1695 (Wing L3107 / ESTC R5373) https://dn720404.ca.archive.org/0/items/bim_early-english-books-1641-1700_the-french-kings-declar_louis-xiv-king-of-franc_1695/bim_early-english-books-1641-1700_the-french-kings-declar_louis-xiv-king-of-franc_1695_djvu.txt
- DU931 (wave 2, dutch), uncertain, excerpt, book: Ruben Buys (ed.; translator not named on the publisher page), 'Visions of Virtue: Prose, Poetry, and Printmaking by Dirck Volckertsz Coornhert (1522-1590)', Songs & Poems section p. 223 (Songs 14, 18, 22, 23, 30), Verloren (Bibliotheca Dissidentium Neerlandicorum), 2025 https://verloren.nl/Webshop/Detail/eid/94064
- GE438 (wave 2, german), uncertain: Possible only: V. Bušek, essay "Comenius' 'Sorrowful'", in Comenius, ed. Vratislav Bušek, translated from Czech by Káča Poláčková-Henley (New York: Czechoslovak Society of Arts and Sciences in America, 1972), 184 pp. Not shown to contain translated text. https://openlibrary.org/books/OL5310850M
- IT688 (wave 2, italian), uncertain:
- GE298 (wave 2, german), uncertain: Anonymous, 'A brief rehearsal & description of the coronation of Prince Maximilian' (1565), Scolar Press facsimile, 1971: whether it translates this German work was not verified
- SP073 (wave 2, spanish), uncertain: Anonymous translator, 'Rule and Testament of our Seraphic Father St. Francis: with the constitutions of the Capuchin Friars Minor', Palmer, 1875 (not opened; the catalogue record returned 403) https://www.capdox.capuchin.org.au/?p=4961
- SP019 (wave 2, spanish), translated, origin N, complete, book: Anonymous translator, 'The theater of Iaponia's constancy... Also, a briefe relation of the many, and wonderfull miracles... by the merits and intercession of S. Ignatius... at Munebrega a towne in Spayne, in the moneths of Aprill and May, of the yeare 1623. Both faithfully translated out of Spanish originalls, lately printed at Madrid' (Saint-Omer, 1624; 47 pp.). Facsimile reprint in English Recusant Literature 1558-1640 vol. 118, Scolar Press, Menston, 1972, bound with works by Broughton and Pendryck. https://ndlsearch.ndl.go.jp/books/R100000002-I000003101070
- GE842 (wave 2, german), uncertain: Anonymous English version: 'An almanacke and prognosticatyon, for the yeare of our Lorde, M.D.LI. Practised by Simon Heuringius and Ludowike Bogard', Worcester: John Oswen, [1551], 32 pp., STC 464.3 (EEBO/UMI 1999 reproduction) https://wellcomecollection.org/works/h4key6ef
- SP897 (wave 2, spanish), uncertain: Louis of Granada, tr. Edmond Ceslas McEniry, O.P., 'God Cares for You', College Book Company, Columbus, Ohio, 1944 (later facsimile reprints by Kessinger). None of the pages I could open names the Spanish work it was translated from.
