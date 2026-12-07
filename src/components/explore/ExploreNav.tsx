import Link from 'next/link';

interface ExploreNavProps {
  totals: {
    with_coordinates: number;
    with_dates: number;
    entities: number;
  };
}

interface VizCard {
  href: string;
  title: string;
  description: string;
  /** Omit to render the card without a stat line (e.g. stats that live in another store). */
  statKey?: 'with_coordinates' | 'with_dates' | 'entities';
  statLabel?: string;
  icon: React.ReactNode;
  color: string;
  available: boolean;
}

const VIZ_CARDS: VizCard[] = [
  {
    href: '/explore/book-map',
    title: 'Book Map',
    description: 'Every readable book on one map, placed near the books whose pages say similar things. Search an idea and watch it light up across languages.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-8 h-8">
        <circle cx="6" cy="7" r="1.5" fill="currentColor" />
        <circle cx="9" cy="10" r="1.5" fill="currentColor" />
        <circle cx="16" cy="6" r="1.5" fill="currentColor" />
        <circle cx="18" cy="9" r="1.5" fill="currentColor" />
        <circle cx="11" cy="17" r="1.5" fill="currentColor" />
        <circle cx="14" cy="18" r="1.5" fill="currentColor" />
        <circle cx="12" cy="14" r="1.5" fill="currentColor" />
      </svg>
    ),
    color: 'var(--accent-gold)',
    available: true,
  },
  {
    href: '/gallery/map',
    title: 'Picture Map',
    description: 'Every picture in the library on one map, placed near the pictures it looks like. Zoom in until the points become the pictures, or search for a serpent or a furnace.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-8 h-8">
        <rect x="3" y="4" width="7" height="6" rx="0.5" />
        <rect x="14" y="3" width="6" height="5" rx="0.5" />
        <rect x="12" y="13" width="8" height="7" rx="0.5" />
        <circle cx="6" cy="16" r="1.5" fill="currentColor" />
        <circle cx="9" cy="19" r="1" fill="currentColor" />
        <circle cx="4" cy="20" r="1" fill="currentColor" />
      </svg>
    ),
    color: 'var(--accent-gold)',
    available: true,
  },
  {
    href: '/explore/map',
    title: 'Map',
    description: 'Geographic distribution of places, institutions, and people across Europe and beyond.',
    statKey: 'with_coordinates' as const,
    statLabel: 'locations plotted',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-8 h-8">
        <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" />
        <circle cx="12" cy="9" r="2.5" />
      </svg>
    ),
    color: 'var(--accent-sage)',
    available: true,
  },
  {
    href: '/explore/timeline',
    title: 'Timeline',
    description: 'Lifespans of historical figures: who was alive when, and how intellectual movements clustered.',
    statKey: 'with_dates' as const,
    statLabel: 'dated figures',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-8 h-8">
        <line x1="3" y1="12" x2="21" y2="12" />
        <line x1="6" y1="8" x2="14" y2="8" />
        <line x1="8" y1="16" x2="18" y2="16" />
        <circle cx="6" cy="8" r="1.5" fill="currentColor" />
        <circle cx="8" cy="16" r="1.5" fill="currentColor" />
      </svg>
    ),
    color: 'var(--accent-rust)',
    available: true,
  },
  {
    href: '/explore/network',
    title: 'Network',
    description: 'How entities connect through shared books, revealing intellectual clusters and bridging figures.',
    statKey: 'entities' as const,
    statLabel: 'connected entities',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-8 h-8">
        <circle cx="12" cy="5" r="2" />
        <circle cx="5" cy="18" r="2" />
        <circle cx="19" cy="18" r="2" />
        <circle cx="19" cy="10" r="2" />
        <line x1="12" y1="7" x2="5" y2="16" />
        <line x1="12" y1="7" x2="19" y2="16" />
        <line x1="12" y1="7" x2="19" y2="10" />
        <line x1="7" y1="18" x2="17" y2="18" />
      </svg>
    ),
    color: 'var(--accent-violet)',
    available: false,
  },
  {
    href: '/explore/maps',
    title: 'Source surveys',
    description: 'Every source the library holds on ritual and on techniques of the body, tradition by tradition: what you can read now, and what is missing.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-8 h-8">
        <line x1="3" y1="20" x2="21" y2="20" />
        <circle cx="6" cy="8" r="1.8" fill="currentColor" />
        <circle cx="11" cy="13" r="1.8" />
        <circle cx="15" cy="7" r="1.8" fill="currentColor" />
        <circle cx="19" cy="14" r="1.8" strokeDasharray="1.5 1.2" />
      </svg>
    ),
    color: 'var(--accent-rust)',
    available: true,
  },
  {
    href: '/explore/histories',
    title: 'Conceptual histories',
    description: 'Soul, harmony, magic, sympathy and more, followed through the words that carried them, with every claim linked to the page it quotes.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-8 h-8">
        <path d="M4 5.5C4 4.7 4.7 4 5.5 4H11v16H5.5c-.8 0-1.5-.7-1.5-1.5v-13z" />
        <path d="M20 5.5c0-.8-.7-1.5-1.5-1.5H13v16h5.5c.8 0 1.5-.7 1.5-1.5v-13z" />
        <line x1="6.5" y1="8" x2="9" y2="8" />
        <line x1="6.5" y1="11" x2="9" y2="11" />
        <line x1="15" y1="8" x2="17.5" y2="8" />
      </svg>
    ),
    color: 'var(--accent-sage)',
    available: true,
  },
  {
    href: '/ngrams',
    title: 'Ngrams',
    description: 'How often words and phrases appear across five centuries of sources. Click any trend to read the pages behind it.',
    icon: (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-8 h-8">
        <polyline points="3,17 8,11 12,14 17,6 21,9" />
        <line x1="3" y1="21" x2="21" y2="21" />
      </svg>
    ),
    color: 'var(--accent-gold-dark)',
    available: true,
  },
];

function CardContent({ card, count }: { card: VizCard; count: number | null }) {
  return (
    <>
      <div className="flex items-start justify-between mb-3">
        <div style={{ color: card.color }}>
          {card.icon}
        </div>
        {!card.available && (
          <span
            className="text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 rounded"
            style={{ background: 'var(--bg-warm)', color: 'var(--text-muted)' }}
          >
            Coming soon
          </span>
        )}
      </div>
      <h3 className="font-semibold text-lg mb-1" style={{ color: 'var(--text-primary)' }}>
        {card.title}
      </h3>
      <p className="text-sm leading-relaxed mb-3" style={{ color: 'var(--text-muted)' }}>
        {card.description}
      </p>
      {count !== null && (
        <div className="text-sm font-medium" style={{ color: card.color }}>
          {count.toLocaleString('en-US')} {card.statLabel}
        </div>
      )}
    </>
  );
}

export default function ExploreNav({ totals }: ExploreNavProps) {
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {/* Unbuilt views stay in VIZ_CARDS with available: false but are not
          shown: a "Coming soon" card on a main menu page reads as unfinished. */}
      {VIZ_CARDS.filter((card) => card.available).map((card) => {
        const count = card.statKey ? totals[card.statKey] : null;
        const sharedClass = `group rounded-xl p-6 transition-all ${
          card.available
            ? 'hover:shadow-md hover:-translate-y-0.5 cursor-pointer'
            : 'opacity-60 cursor-default'
        }`;
        const sharedStyle = {
          background: 'var(--bg-white, #fff)',
          border: '1px solid var(--border-light)',
        };

        if (card.available) {
          return (
            <Link key={card.title} href={card.href} className={sharedClass} style={sharedStyle}>
              <CardContent card={card} count={count} />
            </Link>
          );
        }

        return (
          <div key={card.title} className={sharedClass} style={sharedStyle}>
            <CardContent card={card} count={count} />
          </div>
        );
      })}
    </div>
  );
}
