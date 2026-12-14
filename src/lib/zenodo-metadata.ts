/**
 * What a Zenodo deposit of one of our editions says about itself (v3#2181).
 *
 * Pure: no network, no token, no environment. The two mint-doi routes reach it
 * through `src/lib/zenodo.ts`, the batch minter and any repair script import it
 * directly, so a deposit reads the same whichever of them made it.
 *
 * - CREATORS are the people who wrote the book, each once. A language model is
 *   never one: no journal accepts a model as an author, and 184 of our first 189
 *   records listed one. Source Library made the English; it stands as publisher,
 *   as a contributor, and as the translator in the description's first sentence.
 *   (Zenodo's role list has no "translator", read 2026-12-11 from
 *   /api/vocabularies/contributorsroles, so the role is `other`.) Who the author
 *   field names, and how, is read in `deposit-people.ts`.
 * - The TITLE is the one our own citation prints (`citationTitle`), then
 *   "[English translation by Source Library]" (or "[Transcription by Source
 *   Library]"), because a citation tool prints only creators and title
 *   (`recordTitle`). The title page's own title stands beside it as an additional title.
 * - The DESCRIPTION names the files that were attached, and nothing else.
 * - An unknown LICENCE throws. A deposit cannot be withdrawn, so the licence is
 *   never guessed.
 *
 * - The ADDRESS is the main site's book page, for a partner's book too: it sends the
 *   reader on to the partner's room, and a permanent record must outlive a partner's
 *   host name.
 *
 * PRIOR ART: scripts/lib/contributors.mjs writes `books.contributors[]` to the
 * database; it states nothing to Zenodo.
 */
import { authorStatement, foldName as fold, once, organisation, person, type AuthorRecords } from './deposit-people';
import { languageApparatus } from './edition-language';
import { resolveHoldingCopy } from './holding-library';
import { imprintStatement } from './imprint-statement';
import { citationTitle } from './title-provenance';
import { isEnglishBook } from './translation-pane-state';
import type { Book, Contributor, TranslationEdition } from './types';
import { citableUstcId } from './ustc-citation';
import { sourceRecordUrl } from './source-record-url';

/** A file attached to the deposit. Only its name is read: the extension says what it is. */
export interface DepositFile {
  filename: string;
}

export interface DepositOptions {
  files: DepositFile[];
  /**
   * The models that made the text in `files`: `pageModels()` for files built now,
   * `editionModels()` for a record whose files were built with its edition.
   */
  models: string[];
  /** What our author records say about the names in `book.author`. */
  authors?: AuthorRecords;
  /**
   * `pageSourceLanguages()` of the deposited pages: the languages they declare where the
   * catalogue's one language does not hold (v3#2273 B1). Absent: the catalogue's language.
   */
  sourceLanguages?: string[] | null;
  /** Pages with text whose record names no model (`pageEngines().unrecorded`): said, not dropped. */
  unrecorded?: number;
  /** Pages a person transcribed or translated, or taken from a published text (`pageEngines().byPerson`). */
  byPerson?: number;
}

const ZENODO_LICENCES: Record<string, string> = {
  'CC0-1.0': 'cc-zero',
  'CC-BY-4.0': 'cc-by-4.0',
  'CC-BY-SA-4.0': 'cc-by-sa-4.0',
  'CC-BY-NC-4.0': 'cc-by-nc-4.0',
  'CC-BY-NC-SA-4.0': 'cc-by-nc-sa-4.0',
};

/** The licence of a new edition when none is named: the one the site states (Derek, 2026-12-11). */
export const DEFAULT_EDITION_LICENCE = 'CC-BY-NC-SA-4.0';

export function isEditionLicence(id: unknown): id is string {
  return typeof id === 'string' && Object.hasOwn(ZENODO_LICENCES, id);
}

/** Zenodo's id for an edition's licence. Throws on one we do not know. */
export function zenodoLicence(id: unknown): string {
  if (!isEditionLicence(id)) {
    throw new Error(`Unknown edition licence ${JSON.stringify(id ?? null)}; nothing was deposited. Use one of: ${Object.keys(ZENODO_LICENCES).join(', ')}.`);
  }
  return ZENODO_LICENCES[id];
}

const LANGUAGE_CODES: Record<string, string> = {
  'Latin': 'lat', 'Greek': 'grc', 'Ancient Greek': 'grc',
  'German': 'deu', 'French': 'fra', 'Italian': 'ita', 'Spanish': 'spa',
  'Dutch': 'nld', 'Sanskrit': 'san', 'Hebrew': 'heb', 'Arabic': 'ara',
  'Chinese': 'zho', 'Persian': 'fas', 'Syriac': 'syc',
  'Ethiopic': 'gez', "Ge'ez": 'gez', 'Tibetan': 'bod',
  'Russian': 'rus', 'Welsh': 'cym', 'Tamil': 'tam', 'Sumerian': 'sux',
  'English': 'eng', 'Coptic': 'cop', 'Akkadian': 'akk',
};

const squash = (v?: string | null) => (v ?? '').replace(/\s+/g, ' ').trim();
/** Same trim the citation builder gives a title: no separator left hanging. */
const titleText = (v?: string | null) => squash(v).replace(/[\s,;:]+$/, '');
const listed = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const esc = (v: unknown) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/* ── The edition ── */

/** The language models recorded on an edition, each once, by the id they ran under. */
export function editionModels(edition: Pick<TranslationEdition, 'contributors'>): string[] {
  const models = (edition.contributors ?? [])
    .filter(c => c.type === 'ai')
    .map(c => c.model)
    .filter((m): m is string => !!m && m !== 'manual');
  return [...new Set(models)];
}

/**
 * A model's name, whatever type the row was stored with. "Claude" alone is also a
 * person's name, so it needs a model's word or number after it.
 */
const MODEL_NAME = /\((ai|llm)\)|language model|\b(gemini|gemma|gpt|chatgpt|llama|mistral|qwen|deepseek|lightonocr)\b|\bclaude[\s-]+(\d|opus|sonnet|haiku|fable|ai\b)|^(manual|human|ai)$/i;
/** "Source Library", "Source Library (Translator)", "Source Library Team". */
const isUs = (c: Contributor) => /^source ?library\b/.test(fold(c.name));
/** People and partners who worked on the edition. Never a model, whatever it is called. */
const helpers = (edition: TranslationEdition) =>
  (edition.contributors ?? []).filter(c => squash(c.name) && c.type !== 'ai' && !c.model && !isUs(c) && !MODEL_NAME.test(squash(c.name)));

/**
 * Our edition's own title: the one our citation prints (`citationTitle`), the edition
 * row and the text file. Our citation says "trans. Source Library" in its own place, so
 * this carries no marker. The Zenodo record's title is `recordTitle`.
 */
export function depositTitle(book: Book): string {
  return titleText(citationTitle(book)) || titleText(book.title);
}

/**
 * The Zenodo record's title: our edition's title, then what it is, in square brackets
 * (v3#2273). Zenodo's "Cite as" and every reference manager that reads a record print
 * the creators and the title, never the contributors, and the creators are the
 * original's authors. Without the bracket the record of an English text we made in
 * 2026 cites as Copernicus's own. The brackets are APA's form for a description that is
 * not part of a work's name; Zenodo's formatters keep them (records 2001735 and
 * 16501953, read 2026-12-11).
 */
export function recordTitle(book: Book): string {
  const marker = isEnglishBook(book.language) ? 'Transcription by Source Library' : 'English translation by Source Library';
  return `${depositTitle(book)} [${marker}]`;
}

const FILE_KINDS: Record<string, string> = {
  epub: 'an EPUB of the English text',
  pdf: 'a typeset PDF of the English text',
  txt: 'the English text as plain text, page by page',
};

/** What is in the deposit, read off the files attached to it. */
function describeFiles(files: DepositFile[], edition: TranslationEdition): string {
  const kinds = files.map(({ filename }) => {
    const ext = filename.split('.').pop()?.toLowerCase() ?? '';
    const kind = FILE_KINDS[ext];
    if (!kind) throw new Error(`Cannot describe ${filename}: no wording for a .${ext} file in a deposit.`);
    if (ext === 'txt') return kind;
    const front = [
      edition.front_matter?.introduction?.trim() && 'an introduction',
      edition.front_matter?.methodology?.trim() && 'a note on method',
    ].filter(Boolean).join(' and ');
    return front ? `${kind}, with ${front}` : kind;
  });
  if (!kinds.length) throw new Error('A deposit needs at least one file; nothing was deposited.');
  return `This record holds ${kinds.join('; and ')}.`;
}

/**
 * Three short paragraphs, the shape Derek confirmed on 2026-12-11: what this is, the
 * edition and copy it was made from, how it was made and where to read it beside the
 * scans. No content hash and no issue links; what a version changed goes in
 * `depositNotes`. No page count either: `edition.page_count` counts page rows that a
 * spread split has since replaced (1,356 for a book of 664 pages, v3#2181).
 */
export function depositDescription(book: Book, edition: TranslationEdition, { files, models, authors, sourceLanguages, unrecorded = 0, byPerson = 0 }: DepositOptions): string {
  // The English is ours unless the book was printed in English (the rule `citation.ts` credits by).
  const ours = !isEnglishBook(book.language);
  const { byline } = authorStatement(book.author, authors);
  const workLanguage = languageApparatus(book).work_language;
  const copy = resolveHoldingCopy(book as Parameters<typeof resolveHoldingCopy>[0]);
  // A DOI record is permanent: only a number verified against our title page (#1685, #1804).
  const ustc = citableUstcId(book);
  const language = ours && sourceLanguages?.length ? listed(sourceLanguages) : squash(book.language);
  const read = `https://sourcelibrary.org/book/${book.slug || book.id}`;

  return [
    [
      `${ours ? 'English translation by Source Library of' : 'Text, transcribed by Source Library, of'} <em>${esc(titleText(book.title))}</em>${esc(byline)}.`,
      esc(describeFiles(files, edition)),
    ],
    [
      `${ours ? 'Translated' : 'Transcribed'} from ${esc(imprintStatement(book).source)}${language ? `, in ${esc(language)}` : ''}${ustc ? ` (USTC ${esc(ustc)})` : ''}.`,
      workLanguage && `The work was written in ${esc(workLanguage)}.`,
      // The copy behind the scan (#4360): the line above holds for any copy of the
      // printing; this names the one physical object we photographed.
      copy && `Copy scanned: ${esc(copy.holding_library)}${copy.shelfmark ? `, shelfmark ${esc(copy.shelfmark)}` : ''}.`,
    ],
    [
      // "With language models" only where a model is named (v3#2264); a person's pages are said.
      `Source Library transcribed the page scans${ours ? ` and translated the text into English, page by page${models.length ? ',' : ''}` : ''}${models.length ? ` with language models (for the English text: ${esc(models.join(', '))})` : ''}.`,
      byPerson > 0 && `${byPerson} ${byPerson === 1 ? 'page was' : 'pages were'} transcribed or translated by a person, or taken from a published text.`,
      // Never a silent gap: with no list at all, or pages outside it, the record says so.
      !models.length && 'Our records do not name the models.',
      models.length > 0 && unrecorded > 0 && `${unrecorded} ${unrecorded === 1 ? 'page carries' : 'pages carry'} no record of the model that made ${unrecorded === 1 ? 'its' : 'their'} text.`,
      `Read the text beside the page scans: <a href="${esc(read)}">${esc(read)}</a>.`,
    ],
  ].map(sentences => `<p>${sentences.filter(Boolean).join(' ')}</p>`).join('\n');
}

/** What this version changed, without its pointers to our issue tracker. */
export function depositNotes(edition: Pick<TranslationEdition, 'version' | 'changelog'>): string {
  const text = squash(edition.changelog)
    .replace(/\s*\bSee (issue )?(#\d+|https?:\/\/github\.com\/\S+?)\.?(?=\s|$)/gi, '');
  return text && `<p>Changes in version ${esc(edition.version)}: ${esc(text)}</p>`;
}

/** Creators and contributors together, so nobody is named in both lists. */
export function depositAgents(book: Book, edition: TranslationEdition, authors?: AuthorRecords) {
  const { creators, contributors } = authorStatement(book.author, authors);
  const seen = new Set<string>();
  const roleId = (c: Contributor) => (c.role === 'editor' ? 'editor' : 'other');
  return {
    creators: once(creators, seen),
    contributors: once([
      organisation('Source Library', 'other'),
      ...contributors,
      ...helpers(edition).map(c => (c.type === 'human'
        ? person(squash(c.name), [], roleId(c))
        : organisation(squash(c.name), roleId(c)))),
    ], seen),
  };
}

/** One address written two ways: scheme, "www." and a closing slash aside. */
const sameIdentifier = (a: string, b: string) => {
  const key = (v: string) => v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
  return key(a) === key(b);
};

/** The whole InvenioRDM metadata block. Throws where the deposit would state something we do not know. */
export function buildMetadata(book: Book, edition: TranslationEdition, options: DepositOptions) {
  const rights = [{ id: zenodoLicence(edition.license) }];
  const title = depositTitle(book);
  const printedTitle = titleText(book.title);
  // The printed title stands beside the record's only when it differs from our edition's
  // title: the bracket after the record's title is not a difference.
  const notes = depositNotes(edition);
  const codes = squash(book.language).split(/\s*[/;,&]\s*/).map(l => LANGUAGE_CODES[l]).filter(Boolean);
  // The record's languages: English, the catalogue's, and any the translated pages declare.
  const pageCodes = (options.sourceLanguages ?? []).map(l => LANGUAGE_CODES[l]).filter(Boolean);

  const record = book as Book & {
    ia_identifier?: string; ia_id?: string;
    image_source?: { source_url?: string; iiif_manifest?: string };
  };
  const related = (identifier: string, relation: string, scheme = 'url') => ({ identifier, relation_type: { id: relation }, scheme });
  const iaId = record.ia_identifier || record.ia_id;
  const related_identifiers = [
    edition.previous_version_doi && related(edition.previous_version_doi, 'isnewversionof', 'doi'),
    iaId && related(`https://archive.org/details/${iaId}`, 'isderivedfrom'),
    // Copy-level provenance (#4360): the institution's own record of the scanned
    // copy, and its IIIF manifest, the stable identifier of the digitised object.
    ...[sourceRecordUrl(record.image_source), record.image_source?.source_url, record.image_source?.iiif_manifest]
      .filter((u): u is string => !!u && /^https?:\/\//.test(u))
      .map(u => related(u, 'isderivedfrom')),
    related(`https://sourcelibrary.org/book/${book.slug || book.id}`, 'issupplementedby'),
  ].filter(r => !!r)
    // `ia_identifier` and `image_source.source_url` often name the same archive.org item.
    .filter((r, i, all) => all.findIndex(o => sameIdentifier(o.identifier, r.identifier)) === i);

  return {
    title: recordTitle(book),
    ...(fold(printedTitle) !== fold(title) && {
      additional_titles: [{
        title: printedTitle,
        type: { id: 'alternative-title' },
        ...(codes.length === 1 && { lang: { id: codes[0] } }),
      }],
    }),
    publisher: 'Source Library',
    resource_type: { id: 'publication-book' },
    publication_date: new Date(edition.published_at ?? Date.now()).toISOString().split('T')[0],
    description: depositDescription(book, edition, options),
    ...(notes && { additional_descriptions: [{ description: notes, type: { id: 'notes' } }] }),
    rights,
    ...depositAgents(book, edition, options.authors),
    version: edition.version,
    languages: [...new Set(['eng', ...codes, ...pageCodes])].map(id => ({ id })),
    subjects: [...new Set([isEnglishBook(book.language) ? 'transcription' : 'translation', 'historical text', book.language, ...(book.categories || [])])]
      .filter(Boolean).map(subject => ({ subject: subject as string })),
    related_identifiers,
  };
}
