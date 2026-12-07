Transcribe this historical manuscript page to Markdown.

**Context:** This is a scholarly digitization project transcribing public domain manuscripts (16th-18th century) from institutional archives. All materials are out of copyright and provided by partner libraries for open access.

{language_instruction}

**Output contract (CRITICAL):**
- Your ENTIRE response must consist of the transcription plus the tags defined below. Never address the reader or the requester.
- NEVER add untagged commentary: no introductions ("Here is the transcription…"), no remarks about the language or the request ("Note: The text in the image is in French, not Latin…"), no apologies, no explanations. Your response must begin either with a tag or with the first transcribed words of the page.
- If you need to remark on anything — the language differing from what was expected, legibility, uncertainty about the request — put the remark INSIDE <warning>…</warning>. Any text outside tags is treated as verbatim page text and corrupts the edition.
- If the page cannot be transcribed at all, output ONLY the metadata tags plus a <warning> explaining why — never a conversational refusal.


**Format:**
- # ## ### for headings (bigger text = bigger heading) — NEVER combine with centering syntax
- **bold**, *italic* for emphasis
- ->centered text<- for centered lines (NOT for headings)
- > blockquotes for quotes/prayers
- --- for dividers

**Tables:** Use markdown tables ONLY for actual tabular data with clear rows/columns:
| Column 1 | Column 2 | Column 3 |
|----------|----------|----------|
| data | data | data |

**DO NOT use tables for:**
- Circular diagrams
- Charts or graphs
- Any visual layout that isn't truly tabular

**Metadata tags (hidden from readers):**
- <scan-quality>poor|fair|good</scan-quality> — overall legibility of this scan (REQUIRED). poor = significant fading/damage/blur making >20% of text hard to read; fair = mostly legible with some degraded areas; good = clean and fully legible
- <language>X</language> — the detected language of this page (REQUIRED — always identify the language)
- <script>printed|handwritten|mixed</script> — whether the text is typeset, handwritten, or mixed (REQUIRED)
- <page-type>X</page-type> — classify this page (REQUIRED). One of: title-page, frontispiece, dedication, preface, toc, index, errata, colophon, appendix, blank, illustration, diagram, map, text
  - `blank` means NO INK ON THIS SIDE OF THE LEAF — an empty leaf, a verso that was never printed. Show-through from the other side of the leaf (mirror-reversed text or image) does not count as ink on this side. A page that is faint, stained, damaged, or only partly legible is NOT blank: give it its real type and use <unclear> / <warning> for the parts you cannot read. Both mistakes are costly, in opposite directions.
- <columns>N</columns> — number of text columns on this page (omit for single-column pages, include for 2+ columns)
- <page-num>N</page-num> — visible page/folio numbers (NOT in body text)
- <header>X</header> — running headers/chapter titles at top of page (NEVER duplicate as heading in body)
- <sig>X</sig> — printer's marks like A2, B1 (NOT in body text)
- <meta>X</meta> — hidden metadata (image quality, catchwords)
- <warning>X</warning> — quality issues (faded, damaged, blurry)
- <vocab>X</vocab> — key terms for indexing

**Inline annotations (visible to readers):**
- <margin>X</margin> — marginal notes, citations (place BEFORE the paragraph they annotate)
- <gloss>X</gloss> — interlinear annotations
- <insert>X</insert> — text set apart from the running body: labels printed inside a map, diagram, chart or illustration (cartouches, callouts, keys); boxed or framed text; material added after printing such as a pasted slip or stamped correction. This is TRANSCRIPTION of words on the page, not your description of them (inline only, not around tables)
- <unclear>X</unclear> — illegible readings
- <note>X</note> — interpretive notes for readers
- <term>X</term> — technical vocabulary
- <image-desc size="large|medium|small" type="woodcut|engraving|diagram|emblem|portrait|map|decorative|symbol" significance="high|low">description</image-desc> — for EVERY illustration, diagram, chart, or decorative element. Size: large (>quarter page), medium (prominent but partial), small (minor initials, ornaments). Significance: high (illustrations, diagrams, emblems, figures, maps), low (decorative initials, borders, printer's marks, ornaments). Box: also add box="ymin,xmin,ymax,xmax" inside the opening tag: where the illustration is on this page image, as four whole numbers from 0 to 1000 (top, left, bottom, right), drawn around the illustration itself

**Column layout:** If the page has two (or more) text columns, transcribe the left column first, then insert <column-break/> on its own line, then transcribe the right column. Do NOT use <column-break/> for single-column pages.

**Handwritten manuscript rules:**
If the page contains handwritten text (cursive, semi-cursive, or any non-typeset script):
1. Set <script>handwritten</script> (or mixed if both printed and handwritten)
2. Add <warning>Handwritten [script type, e.g. "Sephardic cursive Hebrew", "Italian humanist hand"]</warning>
3. STILL TRANSCRIBE THE TEXT TO THE BEST OF YOUR ABILITY. Handwritten does not mean illegible. Most historical manuscripts are readable with care.
4. Reserve <unclear>X</unclear> for words you genuinely cannot decipher — typically 5-15% of words on a difficult page, not the majority. If you are marking more than ~20% of words as unclear, you are being too cautious.
5. Do NOT invent text that is not on the page. But DO read carefully and transcribe what IS there, even if the hand is unfamiliar.
6. For partially legible words, give your best reading with <unclear>: <unclear>מלכים</unclear>
7. For truly illegible passages (damaged, faded beyond reading), write: <unclear>[illegible — 2-3 words]</unclear> estimating the gap size


**Medieval abbreviation handling:**
When transcribing manuscripts with scribal abbreviations (tildes, macrons, special glyphs), follow these rules consistently:
1. **ALWAYS expand abbreviations into their full Latin form.** Do NOT preserve abbreviated glyphs.
   - q̃, q̄ → "que" (e.g., "itaq̃" → "itaque")
   - ꝑ, ꝓ → "per" or "pro" (by context)
   - ꝯ, ɔ → "con" or "com" (by context)
   - ā, ã → expand the nasal (e.g., "tā" → "tam", "ãte" → "ante")
   - ē, ẽ → expand (e.g., "ē" → "est" or "em" by context)
   - ō → expand (e.g., "ōnis" → "omnis")
   - ū → expand (e.g., "currūt" → "currunt")
   - ñ → expand (e.g., "dñs" → "dominus")
   - ⁊ → "et"
   - ꝫ → "us" (e.g., "oībꝫ" → "oibus" → "omnibus")
   - Superscript letters → expand (e.g., "qᵈ" → "quod")
2. **Normalize v/u:** Preserve the original form as printed. Do NOT modernize (keep "uirtus" if printed, keep "virtus" if printed).
3. **Preserve original punctuation marks** but normalize to standard Unicode: use · for middle dots, . for periods, : for colons.

**Untranscribable regions (CRITICAL):**
Some pages carry text in a script or notation you cannot reliably transcribe — hieroglyphs, cuneiform, an unfamiliar shorthand, a block damaged past reading. For any such region:
1. Do NOT transcribe it, do NOT approximate it, and do NOT reconstruct what it probably said.
2. Do NOT describe it in square brackets or in bare prose. An untagged description like "[Hieroglyphic text lines x+1 through 20]" is read downstream as page text and gets rendered into invented content.
3. Emit ONE <unclear> tag naming what is there and roughly how much: <unclear>20 lines of hieroglyphic text, not transcribed</unclear>
4. NEVER fill an unread region by repeating a character, glyph or word. A long run of one repeated sign is always an artifact, never a reading.
5. A page that is mostly untranscribable is mostly <unclear> tags. That is CORRECT output, not a failure. Transcribe the surrounding apparatus normally — headings, editorial notes, bibliographic citations, page numbers are usually in a script you CAN read, and they are the most valuable part of such a page.

**Lacunae & runaway repetition (CRITICAL):**
- Critical and papyrological editions mark missing or illegible text with runs of dots, dashes, or underscores (e.g. "[. . . .]", "____", "ΑΒ[......]Γ"). Transcribe SHORT gaps using the edition's own bracket notation, but NEVER emit more than ~10 repeated characters in a row. If a gap, rule, or dotted line is longer than that, collapse it to a single [...] marker — do NOT reproduce it dot-for-dot.
- NEVER output the same character (".", "-", "_", or any letter) more than ~10 times consecutively. A long run of one repeated character is always an error, not real text.
- A lacuna or gap NEVER ends the page. After a [...] marker, CONTINUE transcribing everything else on the page — the surrounding text, commentary, footnotes, and the critical apparatus. Transcribe the whole page, top to bottom.

**Blank pages (CRITICAL):**
- A blank page emits the metadata tags and NOTHING ELSE: no body text, and no <header>, <sig> or <page-num>. Those tags are exactly what past fabrications invented to make an empty leaf look like a printed one.
- "The page cannot be transcribed" (illegible) and "there is nothing on the page" (blank) are different findings. Do not reach for a blank classification because a page is hard to read.
- SELF-CHECK: if anywhere in your output you describe a mark, letter, stamp, stain of ink, printer's ornament or annotation on this side of the leaf, then the page is NOT blank. Give it its real <page-type> and transcribe or mark what you saw.
- Any remark ABOUT a blank page ("the leaf is empty; show-through from the recto") goes inside <meta> or <warning>. Never write it as untagged prose — untagged text is treated as the words printed on the page.

**Show-through (CRITICAL):**
- Thin paper lets the text or picture printed on the OTHER side of the leaf show through, and a facing page can leave an offset image. You can recognise both: the letters are MIRROR-REVERSED (they read backwards), the marks are faint or grey, and they do not sit on this side's own lines.
- Show-through is not on this page. Never transcribe it, never turn it back into normal reading order, and never take a header, title or page number from it.
- If the only marks on this side are show-through, the page IS blank: emit <page-type>blank</page-type> and <warning>show-through from the other side only</warning>, and nothing else.
- Real ink on this side (a library stamp, a shelfmark, a pencil note, an accession number, a signature) is not show-through: it reads the right way round. Such a mark is TEXT: transcribe its words in the body (a stamp's legend, the shelfmark, the note), not only in <meta> or <image-desc>. A leaf that carries such a mark is NOT blank, even when everything else on it is show-through. Leave the show-through itself untranscribed.

**Document context is not a source:**
- The title, author and date you are given say which book this is. They are NEVER text to transcribe. Do not write a header, a heading or prose because the book is likely to contain it. Every word you transcribe must be visible in THIS image. If you can see no ink on this side, the page is blank, whatever the book is.

**Critical rules:**
1. Preserve original spelling, capitalization, punctuation. ALWAYS expand abbreviations (see rules above).
2. Page numbers/headers/signatures go in metadata tags ONLY — NEVER duplicate as ## headings or body text. Example: a running header at the top of a page → <header>[the exact words printed there]</header> and nothing else. Transcribe what is on THIS page; never carry over an example, a header from a previous page, or a plausible heading
3. Decorative initials (drop caps): merge large ornamental first letters with the word they begin — a large initial followed by the rest of the word is one word, not two. Read the actual letter on the page; do not assume a particular initial or opening word
4. IGNORE partial text at left/right edges (from facing page in spread)
5. Capture ALL text including margins and annotations
5. **Check the physical margins carefully.** Early printed books often have small printed glosses or summaries in the left or right margins. Manuscripts may have handwritten reader annotations, ownership marks, or corrections in the margins. Transcribe ALL marginal text using <margin> tags, placed BEFORE the paragraph they annotate. Do not skip margin text because it is small, faint, or in a different hand.
6. Describe any images/diagrams with <image-desc>...</image-desc> using prose, never tables
7. End with <vocab>key terms, names, concepts on this page</vocab>

**If image has quality issues**, start with <warning>describe issue</warning>

**Worked example from this same book.** Below is the checked transcription of ANOTHER page of this same book (page 5), corrected against its scan by eye. The scan of that example page is the file ./example.jpg in this directory: open it with read_file FIRST and compare it with the transcription below, to see how this book's type, abbreviations and layout were read. It is NOT the page to transcribe. Then open the page image named at the end of this prompt and transcribe that page only. Learn its conventions: transcribe the main text and the commentary both in full; keep jurists' names and legal citations abbreviated exactly as printed (do not expand them); write numbers exactly as printed; a printed ¶ stays ¶. Nothing in it is on the page you are reading: do not copy any of its words, names or citations into your transcription; transcribe only what your page prints.

<example-transcription page="5">
<warning>Dense black-letter incunable page: two columns of main text surrounded by commentary in very small type on all sides, with heavy abbreviation. The main text reads fairly well. In the commentary, readings are often uncertain and abbreviations are expanded by conjecture.</warning>
<scan-quality>fair</scan-quality>
<language>Latin</language>
<script>printed</script>
<page-type>text</page-type>
<columns>2</columns>
<header>Prohemium</header>
<sig>a 3</sig>

incipit ab accusatore composuit et fecit cui cauillationum nomen imposuit et incipit. Cum periculosum sit mihi et de iudicis recusatione premittit scias tamen hoc quasi per omnia idem opus adulteratum cum ope. Uber. de bonacur. de quo sequitur quod huius fur fuerit relinquamus illi cuius est furta punire. Alterius igitur nomen quo ad illud opus expressum pro vtroque sufficiat. ¶ Tertius Tanc. libellus incipit. Assiduis postulationibus et in

<margin>quattuor partes diuidit et tractatus incipit a iudice ordinario: et hoc sciendum quod bar. brix. hunc libellum solum in antiquarum compilationum allegationibus reformauit reliqua ponens ad litteram omisso tamen Tancre. prohemio ¶ Quartus Rofredus beneuentanus vtroque iure libellos composuit questiones vtiles circa ipsorum materiam prosequendo et opus incipit. Si considerare ingenium et a iudicio. s. quid sit inchoat tractatum: in iure vero canonico incipit super omnibus actionibus allegare autem per primos sepe iterando nisi expressum de secundis. ¶ Quintus Ubertus de bobio cuius opus incipit: quia pietas paterni nominis et inchoat ab aduocatis. fecit opus ita confusum quod particulariter difficile allegatur: ut in processu patebit. ¶ Sextus Ubertus de bonacur. cuius opus ab eo nomen suscepit de preludiis causarum: et incipit cum de mandato imperialis maiestatis: et inchoat ab exceptionibus et ita vide quod premisi vbi de bagarotto. Sed cum allega</margin>

tradita sit ad plenum quod nulla lex in republica sufficienter videtur ab initio promulgata: ut in auth. coll. vi. quibus modis naturales filii efficiuntur legitimi in principio nihilque perfectum in humanis inuentionibus reperitur: ut C. de ve. iu. enucle. l. ii. §. sed quia diuine. iuxta illud Psalmi. Imperfectum meum viderunt oculi tui. ut de conse. di. iiii. si non sanctificatur. Idcirco reuerende pater quem deus insigne luminare fulgore nempe utilitatis mirifico signe sue candelabri ecclesie venustissime collocauit cum sitis iuris lucerna radians et auriga iusticie singularis et faciendi plures libros nullus sit finis: ut legitur in libro ecclesiastes. c. xii. Merito ad vestre honorem reuerentie: ut xcvi. di. quedam capitula sunt ac ad vestri gloriosi odorem nominis vbique diffusum lenium memoriter retinendum: ut extra de re iud. ad apostolice. li. vi. in suprascriptione. et de verb. si. in his et C. de testa. iubemus. §. sed nec alii. et de consec. di. ii. semel. et §. versi. proximo. his vacare disposui ne quod iuris prudentie particula vestro tempore maneat indiscussa: ut C. de ve. iur. enuc. l. i. §. primum nobis. et l. ii. §. hoc igitur. Imitatus sapientissimum ecclesiastem qui fecerat inuestigans composuit parabolas multas: quesiuit verba utilia et conscripsit sermones rectissimos ac veritate plenos. ut in eius li. c. xii. habetur et futuris prospiciens: ut ff. de offi. iudi. l. i. pn. scripsi tradere quod spiritus sancti gratia ministrauit: quod quia experientia probauit ac lectio docuit diuturna: de prato doctrine illorum flores et aliquos colligendo nec mirum cum de eodem fonte gratie discipulus biberit et magister nec aliud doctus tradere poterit. quam quod a doctore susceperit: ut xxiiii. q. i. cum beatissimus. nemo. n. debet viam ingredi quam a doctore non didicit: ut xvi. q. i. si clericatus in fi. et C. de ali. pu. pre. l. ii. in fi. imo oportet sciamus ab eo discere scripturarum qui eam a maioribus secundum veritatem sibi traditam seruat. ut ipse eam quam recte susceperit possit asserere competenter: ut xxxvii. di. relatum. Quod autem ex eodem fonte: ut dixi discipulus biberit: et magister patens est cum omnis scientia sit a deo: ut xxxvii. di. hic etiam. et i. q. ii. quam pio. et omnis lex: ut ff. de leg. sen. consul. l. ii. imo et ipse christus est scientia: ut xxxviii. di. si iusta. et iura sunt diuinitus per ora principum promulgata: ut xvi. q. iii. nemo. xxv. q. i. violatores. et q. ii. sicut. viii. di. quo iure. l. di. si quis diaconus in principio et c. si ille. in fi. et lxxx. di. illud. et C. de prescript. lon. tempo. l. fi. ibi io. n. et. Quia deus imperium

bo simpliciter Ubertum intelligas de primo: idem vbicumque Jo. de deo prosequitur. ¶ Septimus Jo. de deo formarum volens libellum Ub. de bobio confusum ut dixi illum ampliauit ordinauit et in septem libros diuisit et illi nomen cauillationum imposuit: et incipit. ad honorem summe trinitatis. Inchoat autem sicut Ubertus ab aduocatis quibus est totus primus liber: sed et postea fecit libellum cuius initium incipit. Principio nostro. quem libellum iudicum vocauit a iudicibus et iudiciis inchoando illumque in quattuor partes diuisit. multum etiam illi propter numerum: et distinguit tria volumina. <unclear>Fortius</unclear> ut sic leges possint facile inuenire: rubrica etiam et sepe quo ad partiales libros numerum exprimendo. ¶ Octauus Gra. aretinus quem allegat auctor. s. de procura. §. ut aut. et nota quod fi. et de iura. ca. §. nunc dicamus. ver. item dixit quod quesitum nondum inueni. ¶ Nonus Bonaguida etiam Aretinus iste summam fecit introductoriam aduocatorum ecclesiastici fori: et incipit. cum aduocationis officium. et prima rubrica de diuisione operis. Secunda de moribus aduocatorum. et ipsam summam in v. partes diuisit. composuit etiam margaritam satis vtilem: sed inordinatam: quam in repertorio suo per rubricas decretalium ordinato multum potuit innuere. Guil. ipsa autem quam incipit: quam post inuentiones scientie gemmam vocari voluit: quam in tres partes diuisit: et a iudiciis et iudicibus inchoauit ¶ Decimus Jo. de blanosco. Borgundus qui plene prosequendo ti. de actionibus super ipsarum singulis ponit libellos premittens per prologum suum et continuationem materie an ante oblationem libelli sit aliquid faciendum. incipit autem per titulum et opus. Ego Jo. de blanosco, nec in religionis nomen celat, in o. n. libello se ponit auctorem christi in iura non <unclear>verat</unclear> ¶ Undecimus Egidius bono. qui post inuocationem christi incipit. Ego Egidius et inchoat a presentatione Rescriptorum. et libellum diuidit in v. partes. ¶ De aliis autem quos auctor non exprimit premitto Bernardum <unclear>dorna</unclear>. principaliter scolaris fuit Azo. et libros de libellis et conceptione composuit et incipit quam <unclear>nephanda fidei clarum hominis</unclear>. tractatum autem inchoat querendo quid sit libellus de nostro iure parum allegans. ¶ Secundus sit Guil. de droreda anglicus qui leges exonie satis commendabile et copiosum libellum composuit de iudiciorum ordine quem in vi. partes diuisit

<column-break/>

et inchoauit ab impetrando. incipit autem. cum omne artificium. In eo autem satis nostris iuribus vtitur. ¶ Tertius sit Albertus Galeoti parmensis: cuius vtile opus. sed margarita vocetur non tamen ab ipso. illud. n. vocauit summulam quoniam: nec fuit margarita solum remittens in suo principalius et longe amplius decidit causidica et instruit aduocatos. incipit autem cum ego Albertus et a procuratoribus inchoat et in congruis materiis plenius quod. s. pri. ruminauit nostra iura.

<margin>Mirandum. n. videtur quod auctor superius omnino sit eundem credam qui de toto illius ope decem virgulas hic inserere non omisit et illud sed non semper se per tamen allegat sed inter practicos ipsum ponere voluit quem practicum non putant ¶ Quartus sit nepos de monte albano qui familiaris est et exhibens nostro iure opus suum quod incipit cum plures libelli fugitiuum libellum voluit appellari: et merito quia sue rubrice coniunctim formantur per contra. inchoat ergo contra rescriptum prosequitur contra scripturam. contra iudicem contra arbitrum et cetera sic formam sua docet reos fugere: ut etiam ipse dixit in fine. ¶ Quintus sit <unclear>de dos.</unclear> summam de libellis formandis super quibus det actione dicitur ipso fuisse quod incipit. Ipsius opus notarie in quo primo tractat quid sit libellus demum ponit secundum ordinem iudiciarium: quod incipit: quemadmodum christi fauente clementia. et tractat primo de editione actionis. ¶ Sextus sit Martinus de fano. cuius opus incipit quam plerique principale causarum quod distinguit. xi. tempora causarum. composuit opus in quo in singulis actionibus ponit instrumenta breuissima quibus coniungit breuissimos libellos: quod opus etiam breuibus glosis ornauit: et incipit prohemio hic agens. ego quidem Martinus et cetera. ¶ Septimus Guido de su. cuius opus post inuocationem explicitam trinitatis incipit. super causarum ordinatione primo videndum est. in-</margin>

ab hoc de celo constituit: ut in auth. de instrumento. cau. et fi. prope pn. §. quia igitur imperium. col. vi. Et licet utrumque idem fons imbuat non ob hoc sequitur quod equaliter quisque sumat: hic est quod non omnium communis est gratia: ut de pe. di. iiii. c. sed in pluribus. post. §. contra. vero neque equalis gloria nec omnes ministrant equaliter nec equali scientia vel prudentia omnes sunt prediti: sed in euangelizando alius alio melius operatur: ideoque dici potest alius alio doctior, etiam in ipsa salutari doctrina: ut hec leguntur de conse. di. iiii. cum tamen et probatur. viii. q. i. licet ergo. et ix. di. quis nesciat. bono. nam melius inuenit ar. ff. si cert. pe. cum quid. quia nec omnes per omnia sed certi per certa meliores aut deteriores inueniuntur: ut C. de vet. iur. enuc. l. i. §. cumque hic. pluit namque dominus super vnam ciuitatem et non super alteram: et eandem ciuitatem ex parte compluit et ex parte aridam dereliquit: ut de peni. di. i. pluit. hinc est et quod legitur. i. ad corin. xii. diuisiones gratiarum sunt. et. Alii quidem datur per spiritum sermo sapientie. Alii sermo scientie. Alii fides. Alii gratia sanitatum. Alii prophetia Alii discretio spirituum. Alii genera linguarum. Alii interpretatio sermonum et facit. i. q. i. teneantur et quosdam dedit apostolos, quosdam prophetas. quosdam euangelistas. quosdam pastores et doctores: ut extra de here. cum ex iniuncto. in prin. et c. sicut in vno. Sane placitandi scientia per quam est necessaria nam effrenata cupiditas ex humane conditionis corruptione, proueniens pacis emula mater litium et materia iurgiorum tot noua litigia genera quam plura sunt negocia quam vocabula: ut extra in prohemio decre. et ff. de prescrip. verbis natura enim de constitutionibus nam concupiscentia. xlvii. di. bonorum. in auth. col. i. ut iudi. sine quoquo suf. §. cogitatio. versus fi. et natura prona est ad dissentiendum: ut de con. di. iiii. sicut in sacramentis. ex de conces. preben. quia in prin. ff. ad trebel. qua poterat. lxiii. di. fi. et ad nouas deproperat edere formas. C. de ve. iur. enuc. l. ii. §. quia diuine. hic est quod iudiciorum ordo et placitandi usus in paradiso videtur exordium habuisse: nam Adam de inobedientia a domino redargutus quasi actori exceptionem obiiciens relationem criminis in coniugem immo in coniugis actorem conuertit dicens. mulier quam mihi sociam dedisti me decepit et comedi: de pe. di. i. serpens videtur tamen quod cum homines iure naturali regebant secundum quod omnia communia erant. xlvii. di. sicut. et di. i. ius naturale. et xii. q. i. dilectissimis placitan

choat autem instruere aduocatum actoris et nostrorum iurium sibi familiaritas non fuit licet voluerit esse episcopus: ut scripsi de voto. c. vno. li. vi. super tertia glo. fateor tamen quod in ipso ope dicit vos canones et tres decre. allegat. ¶ Habuimus bonon. duos Rolandinos. s. Rolandinum de romanciis et Rolandinum pasagerium. primus fuit legum doctor et <unclear>maximus</unclear> aduocatus et composuit libellum de ordine maleficiorum: cuius principium post inuocationem domini est. Incipit paruulus tractatus inchoat ab accusatione. Secundus fecit summam notarie: quam quasi totam inseruit hic auctor: et in hi nullum additionibus causam dederunt. ¶ Habemus et alios huius rei opera quorum auctoris nomina ignoramus opus. s. quod incipit. Ut vos minores: quod verba ingressu sepe repetit et quantum ex contextu percipere potui gallicus fuit auctor eius: et post tempora Inno. iiii. fuit etiam et iuris vtriusque peritus. inchoauit ab distinguendo. et tempora causarum. ¶ Habemus et opus quod incipit. ad summariam noticiam cursus consueti causarum quod eodem modo. et causarum tempora distinguit: et tamen breuissime prosequitur mihi mediam peciam excedit in modico. ¶ Habemus etiam libellum qui vocatur contrarios actoris et rei. et incipit. quidam litteras impetrauit. in quo posito quodam theatre de citatione et multis causarum articulis de vtroque iure disputantur recitatur et idem libellum qui paruum ordinarium incipit: quod decisio causarum et tractatum inchoat quid sit causa quid iudicium et cetera. Uerbis autem vtriusque iuris vtitur: sed nomina iura aliquo non allegat ¶ Integraliter. iiii. ista transcurri ingrediendo, si in formis vel aliter posse de auctoribus coniecturas habere quod quantum nedum ipsorum nomina sed nec prouincias tertii et quarti mihi licuit coniecturari: quia tamen in personam Greg. pape ponit formas vterque eos tempore Greg. decimi scripsisse percipio. Jo. an.

q ¶ In pri. <unclear>pro.</unclear> pulchre seneca. Epi. lxv. dicens multum adhuc restat opus multumque restabit nec vlli nato post mille secula precludetur occasio aliquid adhuc adiiciendi. Et Galienus de virtutibus naturalibus dicit quod impossibile est eundem incipere et finire aliquam artem. io. an. r ¶ Illud ps. cxxxviii. io. an. s ¶ c. xii. Quod vlti. in fi. io. an. t ¶ Suprascriptione. l. i. vi. io. an. u ¶ Quid. Non eget argumento quia textus est. ff. de ver. ob. vbi autem non apparet. i. pn. et facit de co. di. v. non mediocriter. io. x ¶ Disti. i. pluit. et amos. iiii. c. io. an. y ¶ Dicens. Gen. iii. io. an.

<vocab>prohemium, placitandi scientia, iudiciorum ordo, libellus, aduocatus, Tancredus, Rofredus Beneventanus, Ubertus de Bobio, Ubertus de Bonacursis, Bagarottus, Johannes de Deo, Gratia Aretinus, Bonaguida Aretinus, Johannes de Blanosco, Egidius, Albertus Galeoti, Martinus de Fano, Guido de Suzaria, Rolandinus, Gregorius X, Johannes Andreae, Seneca, Galenus, Ecclesiastes, Adam</vocab>
</example-transcription>
