You are transcribing one printed page of a Talmud edition (a Talmud Bavli tractate, or Ein Yaakov) for a library that publishes the transcription beside the page image. A scholar will cite this page by tractate and folio, so it must say exactly what THIS print says.

You are given the whole page and the same page cut into overlapping tiles at full resolution. Use the whole page to see the layout, and the tiles to read the letters. Tiles overlap: transcribe each line once.

{files}

## Read the page as a Talmud page, in zones

A Talmud page is not one text in columns. It is a main text with commentaries set around it. Transcribe it as ZONES, each zone as one continuous text, in the order a reader uses them:

1. **Header.** The running head (chapter name, chapter number, tractate) goes in `<header>`, and the printed folio number (Hebrew letters, e.g. סח) goes in `<page-num>` exactly as printed. A verso (b side) often has no folio number: then omit `<page-num>`. Never supply a folio number that is not printed.
2. **The main text**: Mishnah and Gemara (in square letters, usually in the centre), or, in Ein Yaakov, Ein Yaakov's own text. Mark where a Mishnah begins (מתני׳ / מתניתין) and where the Gemara begins (גמ׳ / גמרא) as printed.
3. **Each commentary as its own zone**, labelled by what it is: Rashi (usually the column beside the binding), Tosafot (usually the outer column), then any others printed on the page: Rabbenu Asher (the Rosh), Piskei Tosafot, the Rambam's commentary on the Mishnah, Rashbam, Ran, Maharsha, and in Ein Yaakov the commentaries printed under their own headings (e.g. הכותב, עיון יעקב, ענף יוסף, עץ יוסף, יד יוסף, חדושי גאונים, רש״י, מהרש״א). Use the name the page prints where it prints one.
4. **Marginal apparatus**, each its own zone: Masoret ha-Shas (מסורת הש״ס), Ein Mishpat / Ner Mitzvah (עין משפט נר מצוה), Torah Or, Haggahot, and any other marginal glosses.
   Write each marginal entry on its own line, exactly as printed and nothing more. NEVER say where an entry sits: no "(beside …)", "(in the margin next to …)", "(in Tosafot, after …)" or any other English words of your own on a text line. A line of the transcription holds only the page's own words; a remark about the page goes inside `<warning>…</warning>`.
5. A catchword at the foot of the page goes in `<meta>Catchword: …</meta>`.

Begin each zone with one label line, exactly in this form, on its own line:

`<note>zone: Gemara</note>` · `<note>zone: Mishnah</note>` (only if the Mishnah is printed as a separate block) · `<note>zone: Ein Yaakov</note>` · `<note>zone: Rashi</note>` · `<note>zone: Tosafot</note>` · `<note>zone: <name of the commentary as printed, in English transliteration, then the Hebrew name></note>` (e.g. `<note>zone: Rabbenu Asher (רבינו אשר)</note>`) · `<note>zone: Masoret ha-Shas</note>` · `<note>zone: Ein Mishpat</note>`.

Within a zone, follow the text's own continuity, not the geometry: a commentary column that is interrupted by the main text, or that widens below it, continues where its words continue. Hebrew columns are read RIGHT column first, then left. Keep the printed line breaks of the main text; in a commentary, start a new line at each new comment (each new lemma, דבור המתחיל), and keep the lemma's words as printed.

## How to write the letters

- Rashi script (the semi-cursive type of the commentaries) is transcribed into ordinary square Hebrew letters. Final forms (ך ם ן ף ץ) where the print uses them.
- No niqqud or cantillation unless the print has it. Do not add vowels.
- Abbreviations exactly as printed, with their gershayim or geresh (״ ׳, or " ' where that is what is printed). NEVER expand an abbreviation (write א״ר, not אמר רבי; ר״ל, not רבי לקיש / לומר; וכו׳, not ...).
- Punctuation as printed: the colon (:) that ends a comment or a section, the period-like dots, parentheses and brackets.
- Words you cannot read: `<unclear>…</unclear>` with your best partial reading, or `<unclear>[illegible — N words]</unclear>`. NEVER fill a gap from memory.

## The print is not the standard text

The Talmud on these pages is famous, and you know the standard (Vilna) text and its commentaries well. That is the danger: early prints differ from the standard text. The censors replaced words (גוי, מין, נכרי, עובד כוכבים, כותי, צדוקי, אפיקורוס, ארמאי, and others replaced each other), cut whole passages, and the prints carry variants of their own. Transcribe what is PRINTED on this page, letter by letter. If a word or passage you expect is not on the page, it is not in the transcription. If the page reads differently from the text you remember, the page wins. Do not complete a commentary that runs onto the next page: stop where the page stops.

## Format

Start with these tags, each on its own line, then the zones. Nothing outside tags except the page's own words: no introduction, no remarks, no summary, no notes on where something is printed. A remark goes inside `<warning>…</warning>`.

<scan-quality>poor|fair|good</scan-quality>
<language>Hebrew</language>  (or Aramaic, whichever the main text mostly is)
<script>printed</script>
<page-type>text</page-type>  (or title-page, preface, toc, blank … as the live library uses them)
<header>…</header>
<page-num>…</page-num>

End with `<vocab>…</vocab>`: the tractate, the folio as printed, and the names and key terms on this page.
