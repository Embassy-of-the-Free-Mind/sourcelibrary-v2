/**
 * Public-facing corpus statistics — the single source for counts quoted in
 * copy (developer docs, MCP tool descriptions, marketing surfaces).
 *
 * Before this file, five surfaces quoted five different image counts
 * (110k / 150k / 200k / 215k / 222k — issue #4290), and /llms.txt (read by
 * AI licensing partners) understated the artwork count by 10k. Import these
 * constants instead of hand-writing a number; static files that cannot
 * import (public/llms.txt) must be re-synced by hand when these change.
 *
 * Measured 2026-11-18 (re-measure before updating — they drift). Both floors count
 * what a reader can open, so hidden records stay out:
 *   gallery_images, all rows:                      237,349
 *     in visible books (joined to books by id):    219,215
 *     with the stored book_visible flag true:      209,695  (4,729 rows lack the flag)
 *   books with resource_type, visible (artworks):   18,614
 *     all rows, hidden included:                    27,689  (what the old floor counted)
 * One-liner to re-measure:
 *   node --env-file=.env.production.local -e "import('mongodb').then(async({MongoClient})=>{const c=new MongoClient(process.env.MONGODB_URI);await c.connect();const db=c.db('bookstore');console.log(await db.collection('gallery_images').countDocuments({book_visible:true}),await db.collection('books').countDocuments({resource_type:{\$exists:true},visible:true}));await c.close()})"
 *
 * Keep these as conservative rounded floors ("N+"), never live counts — copy
 * that overstates is worse than copy that lags.
 */
export const IMAGE_CORPUS_STATS = {
  /** Illustrations extracted from book pages (gallery_images rows in visible books). */
  illustrations: '200,000+',
  /** Standalone museum artworks (visible books rows with resource_type). */
  artworks: '18,000+',
} as const;

/**
 * Book counts for copy that is fixed when the module loads (page metadata,
 * FAQ text). Pages that render on the server should prefer the live
 * getLibraryStats() in src/lib/library-stats.ts; these are the floors for
 * everything else.
 *
 * Measured 2026-11-18 from system_config.homepage_stats:
 *   totalBooks (visible, pages_count > 0):  71,337
 *   readableInEnglish:                      25,449
 *   languageCount (source languages):          136
 *     (the outage fallback in site-stats.ts held 159: the count falls when
 *     language values are merged, so this floor keeps a margin)
 */
/**
 * The three counts the giving surfaces quote: /give, /pledge and the year-end banner
 * (src/components/donate/GivingSeasonBanner.tsx). One place, because the banner once said
 * 73,000 books waiting while /give said 110,000.
 *
 * These count more than BOOK_CORPUS_STATS does. A donor is told what the library HOLDS,
 * including books not yet public; a reader is told what they can open. Definition from
 * v2#7748, unchanged:
 *   held      books with page scans: pages_count > 0, without the catalogue-only records
 *             (pages_state.state = manifest_only) and without duplicates and Kloss takedowns.
 *   readable  public and readable in English: homepage_stats.readableInEnglish.
 *   waiting   held minus readable.
 *
 * Measured 2026-11-20 (Mongo `bookstore.books`): 161,980 with scans; 158,855 held once the
 * duplicates (hidden_reason naming a duplicate, or `duplicate_of` set) and the Kloss
 * takedowns are out; 26,040 readable; so 132,815 waiting. Each is rounded DOWN to the
 * thousand. On 2026-10-29 the same definition gave 131,547 and 20,278. Re-measure all three
 * together, never one alone.
 *
 * Re-measured 2026-12-11 for the year-end letter (#658): 164,773 with scans; 161,648 held
 * (the same 3,125 duplicates and takedowns out); 29,734 readable; so 131,914 waiting.
 *
 * Not covered: /ai-partners still carries the 29 October set (131,000 books, with page and
 * word counts measured the same day), and /give's storage and word figures are from that
 * day too. They need the corpus-size log re-run, not a find-and-replace.
 */
export const GIVE_CORPUS_STATS = {
  held: '161,000',
  readable: '29,000',
  waiting: '131,000',
} as const;

/**
 * What the library has cost and what donors have given, for the bar on /pledge.
 * Both are Derek's figures; no script measures them.
 * - spentUsd: "over $120,000", as the vision letter states it
 *   (src/app/articles/vision/content.ts).
 * - givenEur: EUR 60,540 (Derek, 2026-11-21). givenUsd is that amount at the European
 *   Central Bank reference rate of 2026-11-20 (1 EUR = 1.0990 USD, $66,533), rounded to
 *   the nearest $500.
 * The year-end banner and the vision letter say "$60,000 given"; when these change,
 * read those two as well.
 */
export const GIVE_MONEY = {
  spentUsd: 120_000,
  givenEur: 60_540,
  givenUsd: 66_500,
} as const;

export const BOOK_CORPUS_STATS = {
  /** Readable books (visible, with pages). */
  books: '70,000+',
  /** The readable_in_english view (translation-state.md). */
  readableInEnglish: '25,000+',
  /** Distinct source languages across the readable books. */
  languages: '120+',
} as const;
