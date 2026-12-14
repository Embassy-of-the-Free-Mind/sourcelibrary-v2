/**
 * What a DOI deposit of an edition is made of, built without reaching Zenodo (v3#2273 B3).
 *
 * A DOI and its files can never be withdrawn, so the deposit must be readable before it
 * exists. The mint routes and `mintDoi()` both build the files and the record here; a dry
 * run (`dry_run: true` on either mint route) returns exactly what a mint would send.
 *
 * - `missingFrontMatter()`: an edition with no stored introduction or note on method is
 *   not minted. The EPUB would print neither, and the record would say nothing of how
 *   the text was made.
 * - `translationTextFile()`: the plain-text file opens with a header that says what it is
 *   (title, author, who made the English, edition version and year, the original's
 *   imprint, the licence, the book's address). The DOI is NOT in it: Zenodo assigns it
 *   when the record is published, after the files are uploaded, and reserving one first
 *   is itself a write to Zenodo. The record's own page and the book page carry the DOI.
 * - `depositPlan()`: the files and the InvenioRDM metadata, from the same inputs.
 * - `dryRunReply()`: what a dry run answers (the record, the files, their sha256).
 *
 * No network, no database, no environment (`dryRunReply` only shapes a response).
 *
 * PRIOR ART: src/lib/zenodo-metadata.ts writes the record's metadata (used here);
 * src/lib/zenodo.ts `mintDoi()` built the file list inline and now calls `depositPlan()`;
 * src/lib/pdf-export.ts `writePdfColophon()` is the PDF download's colophon, a different
 * file with download-time wording ("Downloaded:", the imprimatur), not a deposit header.
 */
import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { authorStatement, type AuthorRecords } from './deposit-people';
import { imprintStatement } from './imprint-statement';
import { isEnglishBook } from './translation-pane-state';
import type { Book, TranslationEdition } from './types';
import { buildMetadata, depositTitle, isEditionLicence, type DepositOptions } from './zenodo-metadata';

/** The front matter a deposit must carry, by the words the refusal names it with. */
const FRONT_MATTER = [
  ['introduction', 'introduction'],
  ['methodology', 'note on method'],
] as const;

/** What of the front matter is missing or blank, in words; empty when both are stored. */
export function missingFrontMatter(edition: Pick<TranslationEdition, 'front_matter'>): string[] {
  return FRONT_MATTER
    .filter(([key]) => !String(edition.front_matter?.[key] ?? '').trim())
    .map(([, words]) => words);
}

/** "CC-BY-NC-SA-4.0" → ["CC BY-NC-SA 4.0", its deed]. Only a licence `isEditionLicence` knows. */
function licenceLine(id: unknown): [string, string] {
  if (!isEditionLicence(id)) throw new Error(`Unknown edition licence ${JSON.stringify(id ?? null)}; nothing was built.`);
  if (id === 'CC0-1.0') return ['CC0 1.0', 'https://creativecommons.org/publicdomain/zero/1.0/'];
  const terms = id.slice('CC-'.length, -'-4.0'.length);
  return [`CC ${terms} 4.0`, `https://creativecommons.org/licenses/${terms.toLowerCase()}/4.0/`];
}

/** The year the record will carry: the one `buildMetadata` writes as its publication date. */
const editionYear = (edition: Pick<TranslationEdition, 'published_at'>, now = new Date()) =>
  new Date(edition.published_at ?? now).getUTCFullYear();

/** The header the text file opens with. No DOI: it does not exist until the record is published. */
export function textFileHeader(
  book: Book,
  edition: TranslationEdition,
  { authors, now }: { authors?: AuthorRecords; now?: Date } = {},
): string {
  const ours = !isEnglishBook(book.language);
  const byline = authorStatement(book.author, authors).byline.replace(/^[,\s]+/, '');
  const licence = licenceLine(edition.license);
  const lines = [
    depositTitle(book),
    byline && byline[0].toUpperCase() + byline.slice(1),
    ours ? 'English translation by Source Library' : 'Transcription by Source Library',
    `Edition version ${edition.version}, ${editionYear(edition, now)}`,
    `${ours ? 'Translated' : 'Transcribed'} from ${imprintStatement(book).source}`,
    `Licence: ${licence[0]} (${licence[1]})`,
    `Read beside the page scans: https://sourcelibrary.org/book/${book.slug || book.id}`,
  ].filter(Boolean);
  return `${lines.join('\n')}\n\n${'='.repeat(72)}`;
}

/** The whole text file: the header, then the pages' English as the route reads it. */
export function translationTextFile(book: Book, edition: TranslationEdition, body: string, opts: { authors?: AuthorRecords; now?: Date } = {}): string {
  return `${textFileHeader(book, edition, opts)}\n\n\n${body}\n`;
}

export interface PlannedFile { filename: string; content: Buffer | string }

/** The files and the record a mint would send, in the order it uploads them. */
export function depositPlan(
  book: Book,
  edition: TranslationEdition,
  translationText: string,
  options: Omit<DepositOptions, 'files'> & { epubBuffer: Buffer; epubFilename?: string },
): { files: PlannedFile[]; metadata: ReturnType<typeof buildMetadata> } {
  // Every fact the record is built from goes on as given, so a new one needs no change here.
  const { epubBuffer, epubFilename, ...facts } = options;
  if (!epubBuffer?.length) throw new Error('The EPUB is missing or empty; nothing was deposited.');
  const files: PlannedFile[] = [
    { filename: epubFilename || `${book.slug || book.id}-scholarly-v${edition.version}.epub`, content: epubBuffer },
    { filename: `${book.id}-translation-v${edition.version}.txt`, content: translationText },
  ];
  return { files, metadata: buildMetadata(book, edition, { ...facts, files }) };
}

/** A Vercel function answers at most ~4.5 MB; files whose base64 would pass this are fetched one at a time. */
const INLINE_LIMIT = 3_000_000;

/**
 * What a dry run answers. Without `file`: the record, each file's name, size and sha256, and the
 * files themselves (text as text, the EPUB as base64) while they fit in one response. With `file`
 * (a filename from that list): that file alone, as it would be uploaded.
 */
export function dryRunReply(plan: ReturnType<typeof depositPlan>, file?: string): NextResponse {
  const bytes = (c: Buffer | string) => (typeof c === 'string' ? Buffer.from(c, 'utf8') : c);
  if (file) {
    const f = plan.files.find(x => x.filename === file);
    if (!f) return NextResponse.json({ error: `No file ${JSON.stringify(file)} in this deposit`, files: plan.files.map(x => x.filename) }, { status: 404 });
    const type = f.filename.endsWith('.epub') ? 'application/epub+zip' : 'text/plain; charset=utf-8';
    return new NextResponse(new Uint8Array(bytes(f.content)), { headers: { 'Content-Type': type, 'Content-Disposition': `attachment; filename="${f.filename}"` } });
  }
  let room = INLINE_LIMIT;
  const files = plan.files.map(f => {
    const b = bytes(f.content);
    const entry = { filename: f.filename, bytes: b.length, sha256: createHash('sha256').update(b).digest('hex') };
    const size = typeof f.content === 'string' ? b.length : Math.ceil(b.length / 3) * 4;
    if (size > room) return { ...entry, content: null, fetch_with: { dry_run: true, file: f.filename } };
    room -= size;
    return typeof f.content === 'string' ? { ...entry, text: f.content } : { ...entry, base64: b.toString('base64') };
  });
  return NextResponse.json({ dry_run: true, zenodo_called: false, metadata: plan.metadata, files });
}
