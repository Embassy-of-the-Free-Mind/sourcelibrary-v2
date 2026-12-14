// PRIOR ART: scripts/workers/pipeline-orchestrator.mjs Phase 1.6 — this is its prompt and its write rules, moved
// here so the agy catalogue lane (scripts/workers/catalogue-agy-lane.mjs) and the orchestrator use one copy.
// src/lib/metadata-enrichment.ts is the admin route's single-book version (vision on the title page); it writes
// the same fields but from an image, so its prompt does not fit a text-only CLI call.
/**
 * catalogue-classify — the "Catalogue details" step: from a book's first OCR pages, read its language, author,
 * year, subjects, a short description, an English title and the dates of the work behind the edition.
 *
 * buildClassifyPrompt(book, ocrSamples) → the prompt text (the model answers ONE JSON object).
 * buildCatalogueUpdates(book, parsed, { model, pagesChecked, now }) → { updates, changes, confidence }, the
 *   `$set` for `books`. Fields are only FILLED (never replaced) at medium or high confidence; `ai_metadata` is
 *   always written, so a book is asked once.
 *
 * The English title (#493 follow-up, 2026-11-18). Importers copy the original-language title into
 * `display_title`, so "set display_title if missing" never fired on them: a Latin book read as catalogued and
 * kept its Latin title in the English reader. `needsEnglishTitle` treats a display_title equal to the title as
 * missing. A display_title a person set (field_provenance.display_title from anything but ai_enrichment) is
 * never overwritten.
 */

export const MAX_METADATA_OCR_PAGES = 25;
export const MAX_TEXT_PER_PAGE = 2000;

export const METADATA_CATEGORIES = Object.freeze([
  'alchemy', 'hermeticism', 'jewish-kabbalah', 'christian-cabala', 'neoplatonism',
  'rosicrucianism', 'freemasonry', 'natural-philosophy', 'astrology', 'natural-magic',
  'ritual-magic', 'theurgy', 'mysticism', 'theology', 'medicine', 'gnosticism',
  'theosophy', 'pythagoreanism', 'divination', 'ars-notoria', 'paracelsian',
  'spiritual-alchemy', 'christian-mysticism', 'prisca-theologia', 'florentine-platonism',
  'astronomy', 'mathematics', 'botany', 'chemistry', 'geography', 'history',
  'law', 'literature', 'linguistics', 'music', 'architecture', 'art',
  'military', 'politics', 'philosophy',
  'sufism', 'vedanta', 'buddhism', 'daoism', 'biblical-studies',
]);

// ── Out of scope (#1925): a modern book with no historical-source interest, FLAGGED for a person to review. Never a
// hide: buildCatalogueUpdates stores it as ai_metadata.out_of_scope and nothing reads it to change what readers see.
// Asked only when a caller passes { outOfScope: true }, so the orchestrator's Phase 1.6 prompt is unchanged.
export const OUT_OF_SCOPE_FIELDS = `,
  "out_of_scope": <true or false>,
  "out_of_scope_reason": "<one short sentence when true, else null>"`;
export const OUT_OF_SCOPE_RULE = `- out_of_scope: true for a book of the modern self-improvement and popular-occult market rather than a historical source: New Thought (of any date, the movement began about 1880), mind-cure, self-help, success or prosperity literature, popular psychology, a modern popular spiritual or occult manual, or a 20th-century popular reprint with no scholarly apparatus. false for anything printed before 1800, for a modern critical edition, translation or study of a historical text, and for primary works of the 19th-century traditions themselves (Theosophy, Spiritualism, Hermetic and Rosicrucian orders). When unsure, false.`;

// Lane-only rule (#1925 pilot: 7 of 50 Haiku descriptions talked about the scan or the summary, e.g. "The OCR text is
// fragmentary", "the match should be checked"). A description is public copy about the book.
export const DESCRIBE_BOOK_RULE = `- The description is shown to readers as the book's description. Describe the BOOK only: never mention the OCR, the scan, the transcription, the pages or summary you were given, or any doubt about them. If you cannot describe the book from what you have, set confidence to low.`;

const norm = (s) => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const isEnglish = (lang) => /^(english|en|eng)$/i.test(String(lang ?? '').trim());

/**
 * The model's English title is mostly the stored title's words: the stored title is already English (a book of
 * Egyptian hymns catalogued as "Hymns to Amun-Re"), so it is kept rather than swapped for a near-copy.
 */
export function sameWords(a, b) {
  const wa = new Set(norm(a).split(' ').filter(Boolean)), wb = new Set(norm(b).split(' ').filter(Boolean));
  if (!wa.size || !wb.size) return false;
  let both = 0;
  for (const w of wa) if (wb.has(w)) both++;
  return both / Math.min(wa.size, wb.size) >= 0.6;
}

/** True when a non-English book shows no English title: display_title empty, or a copy of the original title. */
export function needsEnglishTitle(book) {
  if (isEnglish(book?.language)) return false;
  const prov = book?.field_provenance?.display_title;
  if (prov && prov.source && prov.source !== 'ai_enrichment') return false; // a person chose it
  const dt = norm(book?.display_title);
  return !dt || dt === norm(book?.title);
}

/** Mongo filter for the same test, over `books` (language not English, display_title missing or equal to title). */
export const NEEDS_ENGLISH_TITLE_FILTER = Object.freeze({
  language: { $nin: ['English', 'english', 'en', 'eng'] },
  $or: [
    { 'field_provenance.display_title.source': { $exists: false } },
    { 'field_provenance.display_title.source': 'ai_enrichment' },
  ],
  $expr: { $or: [{ $eq: [{ $ifNull: ['$display_title', ''] }, ''] }, { $eq: ['$display_title', '$title'] }] },
});

/** The first pages' OCR, cut to size, in the shape the prompt takes. */
export function ocrSamplesFrom(pages) {
  return pages.map((p) => ({ pageNumber: p.page_number, text: (p.ocr?.data || '').substring(0, MAX_TEXT_PER_PAGE) }));
}

export function buildClassifyPrompt(book, ocrSamples, { outOfScope = false, describeBookOnly = false } = {}) {
  const ocrSection = `\n\nHere is the OCR text from ${ocrSamples.length} pages of this book:\n\n` +
    ocrSamples.map((s) => `--- Page ${s.pageNumber} ---\n${s.text}`).join('\n\n');
  return `You are a rare books librarian and translation scholar examining transcribed text from a historical book.

Book metadata:
- Title: "${book.title || book.display_title || 'Unknown'}"
- Author: ${book.author || 'Unknown'}
- Current language field: ${book.language || 'Unknown'}
- Published: ${book.published || 'Unknown'}
- Year: ${book.year || 'Unknown'}
${ocrSection}

Based on this text and metadata, classify the book. Respond with JSON only — no markdown fences, no explanation.

{
  "language": "<primary language of the text>",
  "author": "<detected author name from title page. null if not identifiable>",
  "secondary_languages": ["<any other languages present>"],
  "script": "<writing system: Latin alphabet, Fraktur, Greek, Chinese characters, Hebrew, Arabic, Devanagari, etc.>",
  "categories": ["<1-4 subject tags from EXACTLY this list: ${METADATA_CATEGORIES.join(', ')}>"],
  "estimated_year": "<best estimate of publication year as number. null if impossible>",
  "estimated_century": "<e.g. '17th century' — fallback if exact year unclear>",
  "description": "<1-2 sentence scholarly description. No em-dashes (—). No filler: no 'delves into', 'rich tapestry', 'profound', 'pivotal', 'meticulous', 'intricate', 'vibrant', 'interplay', 'showcases', 'landscape of', 'a testament to', 'not only X but also Y'.>",
  "display_title": "<Clear English title. Must be ENTIRELY in English — no foreign words. null for English books.>",
  "confidence": "<high, medium, or low>",
  "subject_keywords": ["<3-5 subject keywords>"],
  "first_translation": {
    "status": "<confirmed_first, likely_first, uncertain, has_partial, has_translation, not_applicable>",
    "reasoning": "<1-2 sentences>",
    "known_translations": ["<any known English translations>"],
    "confidence": "<high, medium, or low>"
  },
  "source_work_dates": {
    "layers": [{ "type": "<composition|translation|compilation|commentary|redaction|edition|abridgement>", "date": "<year string>", "date_display": "<human readable>", "date_precision": "<exact|decade|century|millennium>", "author": "<person>", "work_title": "<if different>", "language": "<language>", "notes": "<brief>" }],
    "confidence": "<high|medium|low>",
    "reasoning": "<1-2 sentences>"
  }${outOfScope ? OUT_OF_SCOPE_FIELDS : ''}
}

Rules:
- For language, identify the LANGUAGE OF THE TEXT, not library annotations
- For categories, use ONLY exact slugs from the list above
- Most pre-1800 non-English texts were NEVER translated to English
- If the book IS in English, set first_translation status to "not_applicable"
- For display_title: conventional English names when they exist, literal translation otherwise. A transliterated title (Arabic, Persian, Ottoman, Sanskrit, pinyin) is not English: translate it. Keep the author or subject when the title alone would be generic ('Orations' → 'Orations of Cicero'). A work known to English readers by its original title (Erotika Biblion, Pymander, Zohar, Sefer Yetzirah) keeps that title; do not translate it word for word. Keep it short enough to read as a title (shorten a long baroque title page to its main clause). No shelfmarks, library names, or edition info.
- For source_work_dates: empty layers [] if book IS the original work. Include composition/translation layers for older works.${describeBookOnly ? `\n${DESCRIBE_BOOK_RULE}` : ''}${outOfScope ? `\n${OUT_OF_SCOPE_RULE}` : ''}`;
}

/** Parse a model reply: the JSON object, or the first {...} in it. Throws when there is none. */
export function parseClassifyReply(rawText) {
  const t = String(rawText ?? '').trim();
  try { return JSON.parse(t); } catch { /* fall through */ }
  const m = t.match(/\{[\s\S]*\}/);
  if (!m) throw new Error('no JSON object in the reply');
  return JSON.parse(m[0]);
}

const VALID_LAYER_TYPES = ['composition', 'translation', 'compilation', 'commentary', 'redaction', 'edition', 'abridgement', 'adaptation'];
const VALID_PRECISIONS = ['exact', 'decade', 'century', 'millennium'];

/**
 * The `$set` for one classified book. Behaviour is Phase 1.6's (see the orchestrator's history for each rule's
 * incident), except the English title (header). `book` must carry the fields read here: language, author, year,
 * published, categories, description, title, display_title, source_work_dates, field_provenance, pipeline_auto.
 */
export function buildCatalogueUpdates(book, parsed, { model, pagesChecked, now = new Date(), method = 'text' } = {}) {
  const confidence = parsed.confidence || 'low';
  const changes = [];
  const updates = { updated_at: now };

  if (confidence !== 'low') {
    const currentLang = book.language || 'Unknown';
    const aiLang = parsed.language || '';
    // ONE typed provenance entry, folded into the whole field_provenance object below: a dotted
    // 'field_provenance.language' beside 'field_provenance' in one $set is a path conflict (#4599).
    let languageProvenance = null;
    if (aiLang && currentLang === 'Unknown') {
      updates.language = aiLang;
      languageProvenance = { source: 'enrichment', value: aiLang, chosen_from: 'gemini_text', confidence, claims: [{ source: 'gemini_text', value: aiLang }], date: now.toISOString() };
      changes.push({ field: 'language', previous: currentLang, new_value: aiLang });
    } else if (aiLang && aiLang.toLowerCase() !== currentLang.toLowerCase() && confidence === 'high') {
      languageProvenance = {
        source: 'enrichment', value: currentLang, chosen_from: 'catalogue', confidence, conflict: true,
        claims: [{ source: 'catalogue', value: currentLang }, { source: 'gemini_text', value: aiLang }], date: now.toISOString(),
      };
    }

    const currentAuthor = book.author || 'Unknown';
    if (parsed.author && (currentAuthor === 'Unknown' || !currentAuthor)) {
      updates.author = parsed.author;
      changes.push({ field: 'author', previous: currentAuthor, new_value: parsed.author });
    }

    if (!book.year && parsed.estimated_year) {
      const year = parseInt(String(parsed.estimated_year), 10);
      if (!isNaN(year) && year > 0 && year < 2100) {
        updates.year = year;
        changes.push({ field: 'year', previous: null, new_value: year });
        if (!book.published || book.published === 'Unknown') updates.published = String(year);
      }
    }

    // Categories: merge, canonicalised (keep in sync with canonicalizeCategory() in src/lib/books-catalog.ts).
    if (parsed.categories?.length > 0) {
      const canon = (s) => String(s).toLowerCase().trim().replace(/\s+/g, '-');
      const existing = (book.categories || []).map(canon);
      // The model's tags are kept only when they are on the list the prompt gave (#1925 pilot: Haiku added
      // 'almanac', 'archaeology', 'biology' to 3 of 50). Existing tags are never dropped here.
      const offered = new Set(METADATA_CATEGORIES);
      const merged = [...new Set([...existing, ...parsed.categories.map(canon).filter((c) => offered.has(c))])].filter(Boolean);
      if (merged.length !== existing.length || merged.some((c, i) => c !== (book.categories || [])[i])) {
        updates.categories = merged;
        changes.push({ field: 'categories', previous: book.categories || [], new_value: merged });
      }
    }

    if (parsed.description && !book.description) {
      updates.description = parsed.description;
      changes.push({ field: 'description', previous: null, new_value: parsed.description });
    }

    const effective = { ...book, language: updates.language || book.language };
    const englishTitle = typeof parsed.display_title === 'string' ? parsed.display_title.trim() : '';
    if (englishTitle && needsEnglishTitle(effective) && !sameWords(englishTitle, book.title)) {
      updates.display_title = englishTitle;
      changes.push({ field: 'display_title', previous: book.display_title ?? null, new_value: englishTitle });
    }

    if (parsed.subject_keywords?.length > 0) updates.subject_keywords = parsed.subject_keywords;

    // First translation: the INTERNAL routing flag only; the public badge has its own reviewed path (#3881/#4536).
    if (parsed.first_translation?.status) {
      const isFirst = ['confirmed_first', 'likely_first'].includes(parsed.first_translation.status);
      updates['pipeline_auto.likely_first_translation'] = isFirst;
      changes.push({ field: 'pipeline_auto.likely_first_translation', previous: book.pipeline_auto?.likely_first_translation ?? null, new_value: isFirst, public_badge_skipped: 'ft_demolition_3881' });
    }

    if (parsed.source_work_dates?.layers?.length > 0 && !book.source_work_dates) {
      const valid = parsed.source_work_dates.layers.filter((l) =>
        l.type && l.date && l.date_display && l.date_precision &&
        VALID_LAYER_TYPES.includes(l.type.split('|')[0].trim()) && VALID_PRECISIONS.includes(l.date_precision));
      if (valid.length > 0) {
        updates.source_work_dates = valid;
        updates.source_work_dates_meta = {
          enriched_at: now, model, confidence: parsed.source_work_dates.confidence || 'medium',
          source: 'ai_enrichment', reasoning: parsed.source_work_dates.reasoning || '',
        };
      }
    }

    const provenance = { ...(book.field_provenance || {}) };
    const aiSource = { source: 'ai_enrichment', model, date: now, confidence, pages_checked: pagesChecked };
    if (languageProvenance) provenance.language = languageProvenance;
    if (updates.author) provenance.author = { ...aiSource, previous_value: book.author };
    if (updates.year) provenance.year = { ...aiSource, previous_value: null };
    if (updates.categories) provenance.categories = { ...aiSource, previous_value: book.categories || [] };
    if (updates.display_title) provenance.display_title = { ...aiSource, previous_value: book.display_title ?? null };
    if (updates.description) provenance.description = aiSource;
    if (updates.subject_keywords) provenance.subject_keywords = aiSource;
    updates.field_provenance = provenance;
  }

  // Always saved (even at low confidence), so the book is asked once.
  const { out_of_scope: oos, out_of_scope_reason: oosReason, ...rest } = parsed;
  updates.ai_metadata = { ...rest, model, pages_checked: pagesChecked, enriched_at: now, enrichment_method: method, changes };
  const flag = outOfScopeFlag(oos, oosReason);
  if (flag) updates.ai_metadata.out_of_scope = flag;
  return { updates, changes, confidence };
}

/**
 * The model's out-of-scope answer as stored: { flag, reason } when it answered, else null. A flag for review only
 * (#1925): never used to hide or demote a book. Find them with { 'ai_metadata.out_of_scope.flag': true }.
 */
export function outOfScopeFlag(value, reason) {
  if (value === undefined || value === null) return null;
  const flag = value === true || /^(true|yes)$/i.test(String(value).trim());
  return { flag, reason: flag && typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 300) : null };
}

/** The book fields buildCatalogueUpdates reads; a selection projects at least these. */
export const CATALOGUE_BOOK_PROJECTION = Object.freeze({
  id: 1, title: 1, display_title: 1, author: 1, language: 1, published: 1, year: 1,
  description: 1, categories: 1, source_work_dates: 1, place_of_publication: 1, publisher: 1,
  field_provenance: 1, subject_keywords: 1, 'pipeline_auto.likely_first_translation': 1,
  'translation_verification.source': 1,
});

// ── Tier 2: many books in one call, from what we already hold (#494, Derek 2026-11-18 "most efficient way") ──
// The English summary (reading_summary.overview or summary) and the stored title already say what a book is, so a
// description, subjects, keywords and an English title need no OCR re-read. BATCH_SIZE books go in one call; each
// answer is matched back by the id we sent (an id the model returns that we did not send is dropped). Language,
// year and source-work dates are NOT asked here: a summary is not evidence for them (tier 1, #504, reads the
// libraries' records; tier 3 reads the OCR).

export const BATCH_SIZE = 20;
export const MAX_SUMMARY_CHARS = 1500;

/** The English summary text a book already has, or ''. */
export function bookSummaryText(book) {
  const o = book?.reading_summary?.overview;
  if (typeof o === 'string' && o.trim()) return o.trim();
  const s = book?.summary;
  if (typeof s === 'string') return s.trim();
  if (typeof s?.data === 'string') return s.data.trim();
  return '';
}

/** Mongo filter: the book has an English summary to read from (either shape). */
export const HAS_SUMMARY_FILTER = Object.freeze({
  $or: [{ 'reading_summary.overview': { $type: 'string', $ne: '' } }, { summary: { $type: 'string', $ne: '' } }, { 'summary.data': { $type: 'string', $ne: '' } }],
});

export function buildBatchPrompt(books, { outOfScope = false, describeBookOnly = false } = {}) {
  const items = books.map((b) => ({
    id: b.id, title: b.title || '', author: b.author || null, language: b.language || null, year: b.year || b.published || null,
    summary: bookSummaryText(b).slice(0, MAX_SUMMARY_CHARS),
  }));
  return `You are a rare books librarian cataloguing historical books. For EACH book below you have its stored title, author, language, year and an English summary of its contents.

Books:
${JSON.stringify(items, null, 1)}

Answer with ONE JSON object: {"books": [ ... ]}, one entry per book, in the same order, each:
{
  "id": "<the id given, unchanged>",
  "display_title": "<Clear English title, ENTIRELY in English. Conventional English name when one exists, otherwise a literal translation of the stored title, shortened to its main clause. A work known to English readers by its original title (Erotika Biblion, Pymander, Zohar, Sefer Yetzirah) keeps it. Drop shelfmarks and call numbers ('Or. 7613', 'MS. Barocci 242'). A transliterated title (Arabic, Persian, Ottoman, Sanskrit, Chinese pinyin) is NOT English: translate it ('Nata'ij al-Funun' → 'The Fruits of the Arts'). Keep the author or subject when the title alone would be generic ('Orations' → 'Orations of Cicero'). null if the stored title is already English.>",
  "description": "<1-2 sentence scholarly description of the book, from the summary. No em-dashes (—). No filler: no 'delves into', 'rich tapestry', 'profound', 'pivotal', 'meticulous', 'intricate', 'vibrant', 'interplay', 'showcases', 'landscape of', 'a testament to', 'not only X but also Y'.>",
  "categories": ["<1-4 subject tags from EXACTLY this list: ${METADATA_CATEGORIES.join(', ')}>"],
  "subject_keywords": ["<3-5 subject keywords>"],
  "confidence": "<high, medium, or low>"${outOfScope ? OUT_OF_SCOPE_FIELDS : ''}
}
Use low confidence when the summary is empty or does not describe the book.${describeBookOnly ? `\n${DESCRIBE_BOOK_RULE}` : ''}${outOfScope ? `\n${OUT_OF_SCOPE_RULE}` : ''}`;
}

/** Parse a batch reply into Map(id → parsed), keeping only ids that were sent. Throws when there is no JSON. */
export function parseBatchReply(rawText, sentIds) {
  const j = parseClassifyReply(rawText);
  const arr = Array.isArray(j) ? j : Array.isArray(j?.books) ? j.books : [];
  const sent = new Set(sentIds);
  const out = new Map();
  for (const e of arr) if (e && typeof e.id === 'string' && sent.has(e.id) && !out.has(e.id)) out.set(e.id, e);
  return out;
}
