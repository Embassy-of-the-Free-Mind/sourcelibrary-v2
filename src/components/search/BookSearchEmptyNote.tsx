'use client';

import Link from 'next/link';
import { Search } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useEmbedHref } from '@/lib/EmbedContext';
import { getRoomPrefixFromPathname } from '@/lib/reading-rooms-paths';
import { emptySearchNotes, emptySearchNoteText, type BookTextState } from '@/lib/book-search-empty';

interface Props {
  bookId: string;
  /** The words that were searched, not what is in the input now. */
  query: string;
  /** `text_state` from the search response; absent when the book's state is unknown. */
  textState?: BookTextState | null;
  className?: string;
}

/**
 * The empty result of a search inside a book (#990): "No results", then what is known about the
 * book's text, then a way on. Used by the book page's search box and the search-in-book page.
 */
export default function BookSearchEmptyNote({ bookId, query, textState, className = '' }: Props) {
  const embedHref = useEmbedHref();
  // A reading room holds a handful of books and has no search page of its own.
  const inRoom = !!getRoomPrefixFromPathname(usePathname());
  const notes = emptySearchNotes(query, textState);
  const page = notes.find((n) => n.kind === 'page_number');

  return (
    <div className={`text-center text-stone-500 ${className}`} role="status">
      {/* "in this book": a reader who typed a subject into the book page's only search box took
          the bare "No results" as the library's answer (feedback, 2026-11-26). */}
      <p>No results in this book for &ldquo;{query}&rdquo;</p>
      {notes.map((note) => note.kind === 'page_number' ? null : (
        <p key={note.kind} className="mt-2 text-sm text-stone-600 max-w-md mx-auto">
          {emptySearchNoteText(note)}
        </p>
      ))}
      {page && page.kind === 'page_number' && (
        <p className="mt-3 text-sm">
          <Link href={embedHref(`/book/${bookId}/page-number/${page.page}`)} className="underline underline-offset-2 hover:text-stone-800">
            Go to page {page.page}
          </Link>
        </p>
      )}
      {/* The way on is a button, not a grey link: the reader above did not see the link. */}
      {!inRoom && (
        <p className="mt-4">
          <Link
            href={embedHref(`/search?q=${encodeURIComponent(query)}`)}
            className="inline-flex max-w-full items-center gap-2 border border-stone-300 bg-white px-4 py-2 text-sm text-stone-800 hover:border-stone-400 hover:bg-stone-50 transition-colors"
          >
            <Search className="h-4 w-4 shrink-0 text-stone-500" aria-hidden="true" />
            <span className="min-w-0 break-words">Search the whole library for &ldquo;{query}&rdquo;</span>
          </Link>
        </p>
      )}
    </div>
  );
}
