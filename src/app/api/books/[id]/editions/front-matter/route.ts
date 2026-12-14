import { NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import type { Book, TranslationEdition } from '@/lib/types';
import { withAuth } from '@/lib/auth-helpers';
import { frontMatterResponse } from '@/lib/edition-front-matter-route';

// POST /api/books/[id]/editions/front-matter: generate front matter for an edition, or
// save front matter written elsewhere. What each body does: src/lib/edition-front-matter-route.ts.
export const POST = withAuth(async (request, session, context) => {
  try {
    const { id: bookId } = await context.params;
    const body = await request.json();
    const db = await getDb();
    const book = await db.collection('books').findOne({ id: bookId }) as unknown as Book | null;
    if (!book) return NextResponse.json({ error: 'Book not found' }, { status: 404 });
    return await frontMatterResponse(body ?? {}, {
      db,
      book,
      user: session?.user?.email ?? null,
      endpoint: '/api/books/[id]/editions/front-matter',
      saveEditions: (editions: TranslationEdition[]) =>
        db.collection('books').updateOne({ id: bookId }, { $set: { editions, updated_at: new Date() } }),
    });
  } catch (error) {
    console.error('Error generating front matter:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Failed to generate front matter' },
      { status: 500 }
    );
  }
}, { minRole: 'editor' });
