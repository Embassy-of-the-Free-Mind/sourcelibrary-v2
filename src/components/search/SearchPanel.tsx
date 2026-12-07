'use client';

import { useState, useEffect, useRef } from 'react';
import { Search, X, FileText, Languages, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import HighlightedText from './HighlightedText';
import { useEmbedHref } from '@/lib/EmbedContext';
import BookSearchEmptyNote from './BookSearchEmptyNote';
import type { BookTextState } from '@/lib/book-search-empty';

interface SearchMatch {
  field: 'ocr' | 'translation';
  snippet: string;
  position: number;
}

interface SearchResult {
  pageId: string;
  pageNumber: number;
  matches: SearchMatch[];
}

interface SearchResponse {
  query: string;
  total: number;
  ocrPages: number;
  translationPages: number;
  results: SearchResult[];
  /** No page prints the words; any `results` are drift by meaning and are not shown (#1034). */
  absent?: boolean;
  /** Sent only when absent: how much of the book has text (#990). */
  text_state?: BookTextState;
}

interface SearchPanelProps {
  bookId: string;
  className?: string;
  /** Always-open input with results rendered in-flow (the card grows), instead
      of a collapsed trigger + absolute dropdown. */
  inline?: boolean;
  /** Colour theme for the input chrome. Results are always light. */
  theme?: 'light' | 'dark';
  /** Input placeholder text. */
  placeholder?: string;
}

export default function SearchPanel({ bookId, className = '', inline = false, theme = 'dark', placeholder = 'Search pages…' }: SearchPanelProps) {
  const router = useRouter();
  const embedHref = useEmbedHref();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [totalResults, setTotalResults] = useState(0);
  const [ocrPages, setOcrPages] = useState(0);
  const [translationPages, setTranslationPages] = useState(0);
  // What the last answer was for. The empty-result note quotes these words, not the input, which
  // may already hold the next search.
  const [answered, setAnswered] = useState<{ query: string; textState: BookTextState | null } | null>(null);
  const [failed, setFailed] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<NodeJS.Timeout | null>(null);

  // Debounced search
  useEffect(() => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
    }

    if (!query.trim()) {
      setResults([]);
      setTotalResults(0);
      setOcrPages(0);
      setTranslationPages(0);
      return;
    }

    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const response = await fetch(
          `/api/books/${bookId}/search?q=${encodeURIComponent(query.trim())}`
        );
        if (response.ok) {
          const data: SearchResponse = await response.json();
          // `absent`: no page prints the words and the pages sent are only the nearest by
          // meaning, under the drift line. To a reader that is an empty result (#1034).
          setResults(data.absent ? [] : data.results);
          setTotalResults(data.absent ? 0 : data.total);
          setOcrPages(data.ocrPages);
          setTranslationPages(data.translationPages);
          setAnswered({ query: data.query, textState: data.text_state ?? null });
          setFailed(false);
        } else {
          // Rate limited or down. Leaving the old list up, or an empty one, read as "no results".
          setResults([]);
          setFailed(true);
        }
      } catch (error) {
        console.error('Search error:', error);
        setResults([]);
        setFailed(true);
      } finally {
        setIsSearching(false);
      }
    }, 300);

    return () => {
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
      }
    };
  }, [query, bookId]);

  // Keyboard shortcut to open search (Cmd/Ctrl + K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setIsOpen(true);
        setTimeout(() => inputRef.current?.focus(), 100);
      }
      if (e.key === 'Escape') {
        setIsOpen(false);
        setQuery('');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleClear = () => {
    setQuery('');
    setResults([]);
    inputRef.current?.focus();
  };

  if (!isOpen && !inline) {
    return (
      <button
        onClick={() => {
          setIsOpen(true);
          setTimeout(() => inputRef.current?.focus(), 100);
        }}
        className={`flex items-center gap-2 px-3 py-2 rounded-lg text-sm transition-colors ${className}`}
        style={{ background: 'rgba(255,255,255,0.1)', color: 'rgba(255,255,255,0.7)' }}
      >
        <Search className="w-4 h-4" />
        <span>Search</span>
        <kbd className="hidden sm:inline-block ml-2 px-1.5 py-0.5 text-xs rounded bg-white/10">
          ⌘K
        </kbd>
      </button>
    );
  }

  const light = theme === 'light';
  return (
    <div className="relative">
      {/* Search Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (query.trim()) {
            if (!inline) setIsOpen(false);
            router.push(`/book/${bookId}/search?q=${encodeURIComponent(query.trim())}`);
          }
        }}
        className={`flex items-center gap-2 px-3.5 py-2.5 rounded-xl ${light ? 'border border-[#e6e0d3]' : ''}`}
        style={light ? { background: '#fdfbf6' } : { background: 'rgba(255,255,255,0.15)' }}
      >
        {isSearching ? (
          <Loader2 className={`w-4 h-4 animate-spin ${light ? 'text-stone-400' : 'text-white/70'}`} />
        ) : (
          <Search className={`w-4 h-4 ${light ? 'text-stone-400' : 'text-white/70'}`} />
        )}
        <input
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={placeholder}
          className={`flex-1 min-w-0 bg-transparent outline-none focus:outline-none focus:ring-0 text-base sm:text-sm ${light ? 'text-stone-800 placeholder-stone-400' : 'text-white placeholder-white/50 sm:w-80'}`}
          autoFocus={!inline}
        />
        {query && (
          <button type="button" onClick={handleClear} className={light ? 'text-stone-400 hover:text-stone-700' : 'text-white/50 hover:text-white'}>
            <X className="w-4 h-4" />
          </button>
        )}
        {!inline && (
          <button
            type="button"
            onClick={() => {
              setIsOpen(false);
              setQuery('');
            }}
            className="text-white/50 hover:text-white text-xs"
          >
            ESC
          </button>
        )}
      </form>

      {/* Results — in-flow (inline) so the card grows, or an absolute dropdown */}
      {query.trim() && (
        <div
          className={inline ? 'mt-3 rounded-lg overflow-hidden' : 'absolute top-full left-0 right-0 mt-2 rounded-lg shadow-xl overflow-hidden z-50'}
          style={{
            background: 'var(--bg-white)',
            border: '1px solid var(--border-light)',
            minWidth: inline ? undefined : '320px',
            maxHeight: inline ? '360px' : '400px',
            overflowY: 'auto'
          }}
        >
          {isSearching ? (
            <div className="p-4 text-center text-stone-500">
              <Loader2 className="w-5 h-5 animate-spin mx-auto mb-2" />
              Searching...
            </div>
          ) : failed ? (
            <div className="p-4 text-center text-stone-500" role="status">
              The search did not finish. Please try again in a moment.
            </div>
          ) : results.length === 0 ? (
            // Only once the answer for THESE words is in: while the reader is still typing, an
            // empty list is not a result.
            answered && answered.query === query.trim() ? (
              <BookSearchEmptyNote bookId={bookId} query={answered.query} textState={answered.textState} className="p-4" />
            ) : null
          ) : (
            <>
              <div className="px-3 py-2 text-xs text-stone-500 border-b border-stone-100 flex items-center gap-3">
                <span>{totalResults} page{totalResults !== 1 ? 's' : ''}</span>
                {ocrPages > 0 && (
                  <span className="flex items-center gap-1">
                    <FileText className="w-3 h-3 text-blue-600" />
                    {ocrPages} OCR
                  </span>
                )}
                {translationPages > 0 && (
                  <span className="flex items-center gap-1">
                    <Languages className="w-3 h-3 text-status-success" />
                    {translationPages} translated
                  </span>
                )}
              </div>
              <div className="divide-y divide-stone-100">
                {results.map((result) => (
                  <Link
                    key={result.pageId}
                    href={embedHref(`/book/${bookId}/page/${result.pageId}?highlight=${encodeURIComponent(query.trim())}`)}
                    onClick={() => {
                      setIsOpen(false);
                      setQuery('');
                    }}
                    className="block px-3 py-3 hover:bg-stone-50 transition-colors"
                  >
                    <div className="flex items-center gap-2 mb-1">
                      <span className="font-medium text-stone-900">
                        Page {result.pageNumber}
                      </span>
                    </div>
                    <div className="space-y-1">
                      {result.matches.slice(0, 2).map((match, idx) => (
                        <div key={idx} className="flex items-start gap-2 text-sm">
                          {match.field === 'translation' ? (
                            <Languages className="w-3.5 h-3.5 text-status-success mt-0.5 flex-shrink-0" />
                          ) : (
                            <FileText className="w-3.5 h-3.5 text-blue-600 mt-0.5 flex-shrink-0" />
                          )}
                          <HighlightedText
                            text={match.snippet}
                            query={query}
                            className="text-stone-600 line-clamp-2"
                          />
                        </div>
                      ))}
                    </div>
                  </Link>
                ))}
              </div>
              <Link
                href={embedHref(`/book/${bookId}/search?q=${encodeURIComponent(query.trim())}`)}
                onClick={() => {
                  setIsOpen(false);
                  setQuery('');
                }}
                className="block px-3 py-2.5 text-center text-sm text-stone-500 hover:text-stone-700 hover:bg-stone-50 border-t border-stone-100 transition-colors"
              >
                View all results
              </Link>
            </>
          )}
        </div>
      )}
    </div>
  );
}
