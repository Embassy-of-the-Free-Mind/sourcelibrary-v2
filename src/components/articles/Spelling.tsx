'use client';

import { ReactNode, useSyncExternalStore } from 'react';

/**
 * Early English quotations in two spellings: as printed, and in modern spelling.
 *
 * An article gives each quotation as printed and passes the modern spelling beside it:
 *
 *   <Spelt modern="he saluted us in English">hee saluted vs in English</Spelt>
 *
 * <SpellingSwitch /> is the control. Every Spelt and every switch on the page share one
 * setting, so a reader who prefers modern spelling chooses it once. The page is served
 * as printed; the modern text is an editorial aid written for the article, and the
 * printed words are what a citation should quote (QuoteShare reads the quote at mount,
 * so it shares the printed words).
 *
 * The setting lives in this module, not in storage: it lasts for the visit to the page, and
 * goes back to printed when the last Spelt or switch leaves the screen.
 */
type Mode = 'printed' | 'modern';

let mode: Mode = 'printed';
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    // Leaving the page puts the setting back, so a later visit in the same session starts as printed
    // (and QuoteShare, which reads the quote when it mounts, never picks up the modern words).
    if (listeners.size === 0) mode = 'printed';
  };
}

function setMode(next: Mode) {
  if (next === mode) return;
  mode = next;
  listeners.forEach((listener) => listener());
}

const getMode = () => mode;
const getServerMode = (): Mode => 'printed';

function useSpelling() {
  return useSyncExternalStore(subscribe, getMode, getServerMode);
}

/** A passage as printed (children), shown in modern spelling when the reader has chosen it. */
export function Spelt({ modern, children }: { modern: ReactNode; children: ReactNode }) {
  return <>{useSpelling() === 'modern' ? modern : children}</>;
}

const OPTIONS: [Mode, string][] = [
  ['printed', 'As printed'],
  ['modern', 'Modern spelling'],
];

/** The two-way control, on a line of its own. It sets the spelling of every Spelt on the page. */
export function SpellingSwitch({ className = 'mt-3' }: { className?: string }) {
  const current = useSpelling();
  return (
    <div className={`not-prose ${className}`}>
      <span
        role="group"
        aria-label="Spelling of the quotations"
        className="inline-flex overflow-hidden border border-stone-300 font-body text-xs not-italic"
      >
        {OPTIONS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={current === value}
            onClick={() => setMode(value)}
            className={`px-3 py-1 transition-colors ${
              current === value ? 'bg-accent-gold/25 text-primary' : 'text-muted hover:text-secondary'
            }`}
          >
            {label}
          </button>
        ))}
      </span>
    </div>
  );
}
