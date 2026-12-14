/**
 * The EPUB attached to a scholarly edition's Zenodo deposit (mint-doi).
 *
 * The body is the same running translation readers download from the book page
 * (buildFlowEpub: pages run on, page markers link to the scans, illustrations in
 * place where the scans may be redistributed). Around it go the edition's own
 * front matter (introduction, translation methodology, licence) and a colophon.
 *
 * PRIOR ART: src/lib/export-flow-epub.ts — the body builder, reused here as is.
 * src/app/api/books/[id]/download/route.ts generateEpubDownload — the reader
 * download; route-private and has no edition front matter, so not reused.
 * src/lib/kdp-epub.ts — the Kindle builder this replaces for deposits (removed
 * with the KDP export).
 */
import type { Db } from 'mongodb';
import { buildFlowEpub, renderFlowEpub, FLOW_EPUB_CSS } from '@/lib/export-flow-epub';
import { ornamentEpubHtml } from '@/lib/printers-ornament';
import { languageApparatus } from '@/lib/edition-language';
import { markdownToHtml } from '@/lib/export-markdown-html';
import { displayPublished } from '@/lib/publication-date';
import { classifyImageAccess } from '@/lib/purchases';
import { isEnglishBook } from '@/lib/translation-pane-state';
import { howMadeSentence, pageSourceLanguages } from '@/lib/edition-front-matter';
import type { Book, Page } from '@/lib/types';

const SITE = 'https://sourcelibrary.org';
const DEFAULT_LICENSE = 'CC-BY-NC-SA-4.0';

export interface EditionEpubFrontMatter {
  /** Markdown. Falls back to the book's reading summary. */
  introduction?: string;
  /** Markdown. Left out when empty. */
  methodology?: string;
  /** SPDX licence id for the edition. */
  license?: string;
  /** Ids of the language models the English was made with, for the methodology. */
  models?: string[];
  /** Pages with text whose record names no model: said beside the list, never dropped. */
  unrecorded?: number;
}

const listed = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const EDITION_CSS = `
.edition-title { text-align: center; margin-top: 3em; }
.edition-meta p { margin: 0.3em 0; }
.colophon { margin-top: 2em; font-size: 0.9em; }
`;

/**
 * What we did to the text. A book printed in English was transcribed, not translated:
 * to say "translated from English" would claim its own translator's work (#3724).
 */
export function editionWords(book: Pick<Book, 'language'>) {
  // How the text was made is not a constant: some pages were typed by a person and some
  // name no model (v3#2264). `howMadeSentence` says it from the pages.
  return isEnglishBook(book.language)
    ? { done: 'transcribed', made: 'transcription', title: 'English text', method: 'Methodology' }
    : { done: 'translated', made: 'translation', title: 'English translation', method: 'Translation Methodology' };
}

/**
 * The printing we translated or transcribed: its year and its language. Not the work's: a 1589
 * printing is not when Paracelsus was first published, and a Latin Plato was not
 * written in Latin (`language` is the language of the leaves; see
 * `.claude/docs/invariants/language-fields.md`).
 */
export function sourceFacts(
  book: Pick<Book, 'published' | 'language'> & { original_language?: string | null },
  /** `pageSourceLanguages()`: where the pages declare languages the catalogue does not (v3#2273 B1). */
  pageLanguages?: string[] | null,
): string {
  const year = displayPublished(book.published);
  const { edition_language, work_language } = languageApparatus(book);
  const { done } = editionWords(book);
  const from = done === 'translated' && pageLanguages?.length
    ? `${listed(pageLanguages)} (as the transcribed pages declare; the catalogue gives ${edition_language || 'no language'})`
    : edition_language;
  return [
    year && `<p><strong>Year of the edition ${done}:</strong> ${esc(year)}</p>`,
    from && `<p><strong>${done === 'translated' ? 'Translated from' : 'Printed in'}:</strong> ${esc(from)}</p>`,
    work_language && `<p><strong>Language the work was written in:</strong> ${esc(work_language)}</p>`,
  ].filter(Boolean).join('\n          ');
}

export async function generateEditionEpub(
  db: Db,
  book: Book,
  pages: Page[],
  front: EditionEpubFrontMatter = {},
): Promise<Buffer> {
  const title = book.display_title || book.title;
  const words = editionWords(book);
  const license = front.license || DEFAULT_LICENSE;
  const sourceUrl = `${SITE}/book/${book.id}`;
  const today = new Date().toISOString().slice(0, 10);

  // Illustrations go in only where the scans may be redistributed, as in the reader download.
  const includeImages = (await classifyImageAccess(book.id)) === 'open';
  const flow = await buildFlowEpub(db, book as never, pages as never, {
    text: 'translation', baseUrl: SITE, includeImages, epub: true,
  });

  try {
    const introduction = front.introduction || book.reading_summary?.overview || '';
    const sections: { title: string; content: string }[] = [];

    sections.push({
      title: 'Title Page',
      content: `
        <div class="edition-title"><h1>${esc(title)}</h1>${book.author ? `<p>${esc(book.author)}</p>` : ''}</div>
        ${ornamentEpubHtml()}
        <div class="edition-meta">
          ${sourceFacts(book, pageSourceLanguages(book, pages))}
          <p><strong>This edition:</strong> ${words.title}${words.made === 'transcription' ? ', transcribed by' : ','} Source Library</p>
          ${flow.translationCredit ? `<p><strong>Translation:</strong> ${esc(flow.translationCredit)}</p>` : ''}
          <p><strong>Licence:</strong> ${esc(license)}</p>
          <p><strong>Read with the page scans:</strong> <a href="${sourceUrl}">${sourceUrl}</a></p>
        </div>
        <p>${howMadeSentence(book, pages)} The text runs on across pages; the small raised numbers mark where each printed page
        begins and link to its scan.</p>
        ${flow.imagesNote ? `<p>${esc(flow.imagesNote)}</p>` : ''}`,
    });
    if (introduction.trim()) sections.push({ title: 'Introduction', content: `<h1>Introduction</h1>${markdownToHtml(introduction)}` });
    const silent = front.unrecorded ?? 0;
    const models = (front.models?.length
      ? `<p><strong>Language models used for the English text:</strong> ${esc(front.models.join(', '))}</p>` : '')
      + (silent > 0 ? `<p>${silent} ${silent === 1 ? 'page carries' : 'pages carry'} no record of the model that made ${silent === 1 ? 'its' : 'their'} text.</p>` : '');
    if (front.methodology?.trim() || models) {
      sections.push({ title: words.method, content: `<h1>${words.method}</h1>${markdownToHtml(front.methodology ?? '')}${models}` });
    }

    sections.push(...flow.chapters);

    sections.push({
      title: 'Colophon',
      content: `
        <h1>Colophon</h1>
        <div class="colophon">
          <p>Source Library, Amsterdam. Edition file generated ${today}.</p>
          <p><strong>Source:</strong> <a href="${sourceUrl}">${sourceUrl}</a></p>
          <p><strong>Licence:</strong> ${esc(license)}</p>
        </div>`,
    });

    return await renderFlowEpub(
      {
        title,
        author: book.author || 'Unknown',
        publisher: 'Source Library',
        description: `${words.title} of ${title}, a scholarly edition from Source Library.`,
        lang: 'en',
        tocTitle: 'Contents',
        css: FLOW_EPUB_CSS + EDITION_CSS,
        date: today,
        cover: flow.cover ?? undefined,
        // An illustration that fails to embed must not cost the deposit its book.
        ignoreFailedDownloads: true,
      },
      sections,
      { hasImages: flow.imagesIncluded > 0, sourceUrl },
    );
  } finally {
    flow.cleanup();
  }
}
