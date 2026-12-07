import Link from 'next/link';

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');

/** The A–Z strip, styled as /browse's letter strips. */
export default function PrinterLetters({ current }: { current?: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {LETTERS.map(letter => (
        <Link
          key={letter}
          href={`/printer/letter/${letter}`}
          aria-current={current === letter ? 'page' : undefined}
          className="w-10 h-10 flex items-center justify-center rounded-lg text-sm font-medium transition-colors hover:opacity-80"
          style={current === letter
            ? { background: 'var(--text-primary)', color: 'var(--bg-cream)', border: '1px solid var(--text-primary)' }
            : { background: 'var(--bg-warm)', color: 'var(--text-primary)', border: '1px solid var(--border-light)' }}
        >
          {letter}
        </Link>
      ))}
    </div>
  );
}
