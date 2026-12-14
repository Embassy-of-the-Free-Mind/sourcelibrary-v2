/**
 * The one body of both front-matter routes (v3#2181); each route only finds the book
 * in its own scope (global, or the tenant's) and how to write the edition back.
 *
 * PRIOR ART: the two routes each held a copy of this, generating with
 * a paid preview Flash model; src/lib/edition-front-matter.ts holds the facts and texts.
 *
 * POST body:
 *  - `{ edition_id?, regenerate? }` generates: the introduction's first two sections by
 *    FRONT_MATTER_MODEL through getGeminiClient(), its "This Edition" section and the
 *    whole methodology from the book's records, with no model.
 *  - `{ edition_id?, front_matter: { introduction, methodology?, generated_by, generated_at } }`
 *    saves front matter written elsewhere, as given. No model is called.
 * Either way it is saved on the edition when one exists, and only returned when none
 * does (the caller passes it to POST /editions), as the route did before.
 *
 * What it will not do (v3#2264):
 *  - write anything onto a deposited edition: a DOI on the edition, or on the book for its
 *    published edition (the DOI `citation.ts` prints), or a Zenodo id, or `published`;
 *  - replace front matter an edition already holds unless the body says `regenerate: true`;
 *  - save without naming the signed-in user who asked (`saved_by`).
 * The facts are counted over the pages the deposit is made of (`depositPagesFilter`).
 */
import { NextResponse } from 'next/server';
import type { Db } from 'mongodb';
import type { Book, TranslationEdition } from './types';
import { getGeminiClient } from './gemini-client';
import { getBookIndexFields, type BookIndexProjectionField } from './book-index';
import { resolveImprintPlace } from './imprint';
import { citableUstcId } from './ustc-citation';
import {
  FRONT_MATTER_MODEL, bookContext, buildMethodology, introductionPrompt, loadFrontMatterFacts,
  readSuppliedFrontMatter, thisEditionSection,
} from './edition-front-matter';

const FRONT_MATTER_INDEX_FIELDS: readonly BookIndexProjectionField[] = ['bookSummary', 'people', 'concepts'];

export interface FrontMatterScope {
  db: Db;
  book: Book;
  endpoint: string;
  indexOptions?: Parameters<typeof getBookIndexFields>[3];
  /** Writes the books row back; the filter carries the route's scope. */
  saveEditions: (editions: TranslationEdition[]) => Promise<unknown>;
  /** The signed-in user making the request (email), recorded on what is saved. */
  user: string | null;
}

/**
 * Whether this edition's front matter may already be inside a deposit. The edition's own
 * DOI or Zenodo id, or the published status the mint sets; and, as `citation.ts` reads the
 * DOI (the published edition's, else the book's `doi`), a book DOI that no edition carries:
 * we cannot tell which edition's file it holds, so none is written to.
 */
export function isDeposited(edition: TranslationEdition | undefined, book: Pick<Book, 'doi'>, editions: TranslationEdition[]): boolean {
  if (!edition) return false;
  if (edition.doi || edition.zenodo_id || edition.status === 'published') return true;
  return !!book.doi && !editions.some(e => e.doi === book.doi);
}

export async function frontMatterResponse(body: Record<string, unknown>, scope: FrontMatterScope) {
  const { db, book } = scope;
  const { edition_id, regenerate = false, front_matter: supplied } = body as { edition_id?: string; regenerate?: boolean; front_matter?: unknown };
  const editions = (book.editions as TranslationEdition[] | undefined) ?? [];
  const edition = edition_id ? editions.find(e => e.id === edition_id) : editions.find(e => e.status === 'published');
  if (edition_id && !edition) return NextResponse.json({ error: `No edition ${edition_id} on this book` }, { status: 404 });

  const save = async (frontMatter: NonNullable<TranslationEdition['front_matter']>) => {
    if (!edition) return false;
    await scope.saveEditions(editions.map(e => (e.id === edition.id ? { ...e, front_matter: frontMatter } : e)));
    return true;
  };

  // A deposited edition's front matter is inside a file that cannot be withdrawn: changing
  // the row would make it say something the DOI's file does not.
  const deposited = isDeposited(edition, book, editions);
  const stored = edition?.front_matter?.introduction ? edition.front_matter : null;
  const depositFacts = () => loadFrontMatterFacts(db, book, { pageIds: edition?.page_ids });
  if (supplied !== undefined) {
    if (deposited) return NextResponse.json({ error: 'This edition is deposited; its front matter cannot change. Create a new version.' }, { status: 409 });
    if (stored && !regenerate) return NextResponse.json({ error: 'This edition already has front matter; send regenerate: true to replace it.' }, { status: 409 });
    const read = await readSuppliedFrontMatter(supplied, depositFacts);
    if (!read.ok) return NextResponse.json({ error: read.error }, { status: 400 });
    const frontMatter = { ...read.front_matter, saved_by: scope.user };
    const saved = await save(frontMatter);
    return NextResponse.json({ success: true, front_matter: frontMatter, saved, cached: false });
  }

  if (stored && (!regenerate || deposited)) {
    return NextResponse.json({ success: true, front_matter: stored, saved: true, cached: true });
  }
  // Nothing is generated for a deposited edition: a text written now would not be the deposited one.
  if (deposited) return NextResponse.json({ error: 'This edition is deposited and holds no front matter; create a new version.' }, { status: 409 });

  const indexDoc = await getBookIndexFields(db, book.id, FRONT_MATTER_INDEX_FIELDS, scope.indexOptions);
  const withIndex = indexDoc ? ({ ...book, index: { ...(book as { index?: object }).index, ...indexDoc } } as Book) : book;
  const [facts, pageSummaries] = await Promise.all([
    loadFrontMatterFacts(db, withIndex, { pageIds: edition?.page_ids }),
    db.collection('pages').find({ book_id: book.id }, { projection: { page_number: 1, 'summary.data': 1 } })
      .sort({ page_number: 1 }).toArray() as unknown as Promise<{ page_number: number; summary?: { data?: string } }[]>,
  ]);
  const context = bookContext(withIndex, pageSummaries, { place: resolveImprintPlace(book)?.display ?? null, ustc: citableUstcId(book) ?? null });
  const model = getGeminiClient({ endpoint: scope.endpoint, type: 'other' }).getGenerativeModel({ model: FRONT_MATTER_MODEL });
  const written = (await model.generateContent(introductionPrompt(context))).response.text().trim();
  const frontMatter = {
    introduction: `${written}\n\n${thisEditionSection(facts)}`,
    methodology: buildMethodology(facts),
    generated_at: new Date(),
    generated_by: FRONT_MATTER_MODEL,
    methodology_source: 'template' as const,
    saved_by: scope.user,
  };
  const saved = await save(frontMatter);
  return NextResponse.json({ success: true, front_matter: frontMatter, saved, cached: false });
}
