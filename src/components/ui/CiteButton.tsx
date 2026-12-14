'use client';

import { useState } from 'react';
import { Quote, Check } from 'lucide-react';
import type { CitationBook } from '@/lib/citation';
import CitationForms from '@/components/ui/CitationForms';
import { citationHere } from '@/lib/citable-link';
import type { PrintedPage } from '@/lib/types';
import { trackEvent } from '@/lib/track-event';
import { CHROME_STRINGS, useLocale } from '@/lib/i18n';

interface CiteButtonProps {
  /** Pass `citationBook(book)`: the fields a citation reads and no others. */
  book: CitationBook;
  /** The cited page; absent, the whole book is cited. */
  page?: { id: string; page_number: number; printed_page?: PrintedPage | null };
  /** The page shows its own transcription, not a translation of ours. */
  transcription?: boolean;
  /** When the page's translation was written. */
  translatedAt?: string | Date | null;
  className?: string;
  /** Hide the "Cite" label — show only the icon. */
  iconOnly?: boolean;
}

export default function CiteButton({ book, page, transcription, translatedAt, className = '', iconOnly = false }: CiteButtonProps) {
  const [showMenu, setShowMenu] = useState(false);
  const chrome = CHROME_STRINGS[useLocale()];
  const [copiedId, setCopiedId] = useState<string | null>(null);
  // Built only while the menu is open, so the host and the access date are the reader's.
  const citation = showMenu ? citationHere({ book, page, transcription, translatedAt }) : null;

  const copyToClipboard = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedId(id);
    trackEvent('cite', { bookId: book.slug || book.id, format: id, page: page?.page_number, hasDoi: !!citation?.doi_url });
    setTimeout(() => setCopiedId(null), 2000);
  };

  return (
    <div className="relative inline-block">
      <button
        onClick={() => setShowMenu(!showMenu)}
        className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg transition-colors ${className}`}
        title={chrome.citeTitle}
      >
        {copiedId ? <Check className="w-4 h-4 text-green-400" /> : <Quote className="w-4 h-4" />}
        {!iconOnly && chrome.cite}
      </button>

      {citation && (
        <>
          <div
            className="fixed inset-0 z-[9998] sm:bg-transparent bg-black/30"
            onClick={() => setShowMenu(false)}
          />
          {/* Desktop: absolute dropdown. Mobile: fixed bottom sheet */}
          <div className="fixed inset-x-0 bottom-0 sm:absolute sm:inset-auto sm:right-0 sm:top-full sm:mt-1 z-[9999] bg-white sm:rounded-lg rounded-t-xl shadow-lg border border-stone-200 py-1 sm:w-[480px] sm:max-w-[calc(100vw-2rem)] [text-shadow:none]">
            <div className="sm:hidden w-10 h-1 bg-stone-300 rounded-full mx-auto mt-2 mb-1" />
            {/* Header with close (mobile bottom sheet) */}
            <div className="sm:hidden flex items-center justify-between px-4 pb-2 mb-1 border-b border-stone-100">
              <span className="text-[15px] font-semibold text-stone-900">{chrome.cite}</span>
              <button type="button" data-in-menu onClick={() => setShowMenu(false)} className="text-sm font-medium text-stone-500 hover:text-stone-800 px-2 py-1 -mr-2">{chrome.close}</button>
            </div>
            <div className="px-4 pb-4 sm:pt-2">
              <CitationForms
                citation={citation}
                copied={copiedId}
                onCopy={copyToClipboard}
                onDownload={id => trackEvent('cite', { bookId: book.slug || book.id, format: id, page: page?.page_number, hasDoi: !!citation.doi_url })}
              />
            </div>
            <div className="sm:hidden h-[env(safe-area-inset-bottom)]" />
          </div>
        </>
      )}
    </div>
  );
}
