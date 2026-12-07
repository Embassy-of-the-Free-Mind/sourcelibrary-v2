import { describe, it, expect } from 'vitest';
import { navSurname, orderAuthorsByLiveBooks, parseNavQuery, rankNavMatches, sitePageSnippet, NAV_MIN_COVERAGE, type NavCandidate } from '@/lib/search/site-nav';

describe('sitePageSnippet', () => {
  it('prints link text, not markdown', () => {
    expect(sitePageSnippet("The emperor's [Lülü zhengyi](/book/correct-meaning-of-the-pitch-pipes-vol-1) closes"))
      .toBe("The emperor's Lülü zhengyi closes");
  });
  it('drops emphasis marks and tags', () => {
    expect(sitePageSnippet('volume. **For the emperors** who <em>commissioned</em> it')).toBe('volume. For the emperors who commissioned it');
  });
  it('cuts at a word and says so', () => {
    expect(sitePageSnippet('one two three four', 10)).toBe('one two…');
  });
  it('leaves short text whole and survives nothing', () => {
    expect(sitePageSnippet('short')).toBe('short');
    expect(sitePageSnippet(null)).toBe('');
  });
});

// #5945: a query that NAMES a page leads to the page. The candidates below are
// real rows of site_pages (names as embed-site-pages.mjs writes them).
const page = (url: string, names: string[], page_type: NavCandidate['page_type'] = 'page', weight = 0): NavCandidate =>
  ({ url, page_type, title: names[0], names, weight });

const PAGES: NavCandidate[] = [
  page('/explore/timeline', ['Timeline — Explore', 'timeline']),
  page('/review', ['Help curate', 'review', 'check pages', 'proofread']),
  page('/review/page-check', ['Page check', 'review page check']),
  page('/research/quality', ['How Page Quality Is Measured (draft)', 'quality', 'research quality']),
  page('/research/quality/summary', ['Page Quality — Summary', 'summary', 'research quality summary']),
  page('/articles/how-we-measure-ocr-quality', ['How We Measure OCR Quality', 'how we measure ocr quality'], 'blog'),
  page('/research', ['Research', 'research questions']),
  page('/about/research', ['How Our Translations Work', 'research', 'about research']),
  page('/libraries', ['Libraries']),
  page('/for-libraries', ['For Libraries & Cultural Institutions', 'for libraries']),
  page('/collections/drebbel', ['Cornelis Drebbel', 'drebbel'], 'collection', 57),
  page('/author/cornelius-drebbel', ['Cornelius Drebbel', 'Drebbel, Cornelis'], 'author', 7),
  page('/author/christiaan-huygens', ['Christiaan Huygens', 'Huygens, Christiaan'], 'author', 32),
  page('/author/huygens-constantijn', ['Huygens, Constantijn'], 'author', 1),
  page('/articles/philosophers-stone', ["What Is the Philosopher's Stone? Eight Answers from the Primary Sources", 'philosophers stone'], 'blog'),
];
const urls = (q: string) => rankNavMatches(q, PAGES).map((m) => m.candidate.url);

describe('rankNavMatches', () => {
  it('finds a page by the word in its URL or an alias', () => {
    expect(urls('timeline')).toEqual(['/explore/timeline']);
    expect(urls('check pages')[0]).toBe('/review');
    expect(urls('Libraries')[0]).toBe('/libraries');
  });

  it('puts the page the query names exactly above pages that merely contain the word', () => {
    expect(urls('quality')[0]).toBe('/research/quality');
    // "quality" is one word of five in the essay's title: a word in a name, not the name.
    expect(urls('quality')).not.toContain('/articles/how-we-measure-ocr-quality');
    expect(urls('for libraries')).toEqual(['/for-libraries']);
  });

  it('lets an exact name silence partial matches', () => {
    expect(urls('quality')).toEqual(['/research/quality']);
    // No exact name: the partial matches stand.
    expect(rankNavMatches('gallery quality', [page('/review/gallery-quality', ['Gallery quality']), page('/x', ['Gallery quality tips'])]).map((m) => m.coverage)).toEqual([1]);
    expect(urls('Huygens').length).toBe(2);
  });

  it('orders equal matches by path depth', () => {
    expect(urls('research').slice(0, 2)).toEqual(['/research', '/about/research']);
  });

  it('reads a type word as a filter, not as part of the name', () => {
    expect(urls('Drebbel collection')).toEqual(['/collections/drebbel']);
    expect(urls('drebbel author')).toEqual(['/author/cornelius-drebbel']);
    expect(urls('philosophers stone essay')).toEqual(['/articles/philosophers-stone']);
    // "page" asks for no particular type.
    expect(urls('huygens page')[0]).toBe('/author/christiaan-huygens');
  });

  it('finds an author by surname and orders namesakes by weight', () => {
    expect(urls('Huygens')).toEqual(['/author/christiaan-huygens', '/author/huygens-constantijn']);
  });

  it('shows nothing for a word no name is mostly made of, and nothing for a sentence', () => {
    expect(urls('measure')).toEqual([]);
    expect(urls('what did paracelsus write about the philosophers stone and mercury')).toEqual([]);
    expect(NAV_MIN_COVERAGE).toBe(0.5);
  });

  it('matches non-Latin names instead of folding them to nothing', () => {
    const zh = [page('/author/zhang-jiebin', ['張介賓'], 'author')];
    expect(rankNavMatches('張介賓', zh).map((m) => m.candidate.url)).toEqual(['/author/zhang-jiebin']);
    // A query with no letters or digits cannot be judged: no match, not every match.
    expect(parseNavQuery('—')).toBeNull();
    expect(rankNavMatches('—', zh)).toEqual([]);
  });

  it('keeps a query that is only a type word', () => {
    expect(parseNavQuery('collections')).toEqual({ tokens: ['collection'], bare: [], types: null });
  });
});

// #1755: a reader typed "alberti" and was offered Valentin, Michael and Salomon
// Alberti, not Leon Battista Alberti, whose books she was looking for. "alberti"
// covers a third of his three-word name and fell under NAV_MIN_COVERAGE; among
// the bearers who passed, the order came from a stale book_count snapshot.
describe('a surname names its bearer (#1755)', () => {
  const ALBERTIS: NavCandidate[] = [
    page('/author/leon-battista-alberti', ['Leon Battista Alberti', 'Alberti, Leon Battista'], 'author', 5),
    page('/author/valentin-alberti', ['Valentin Alberti'], 'author', 13),
    page('/author/alberti-michael', ['Alberti, Michael'], 'author', 4),
    page('/author/alberti-salomon', ['Alberti, Salomon'], 'author', 1),
  ];

  it('offers an author whose name is longer than two words', () => {
    const urls = rankNavMatches('alberti', ALBERTIS, 10).map(m => m.candidate.url);
    expect(urls).toContain('/author/leon-battista-alberti');
    expect(rankNavMatches('Alberti', ALBERTIS, 10).find(m => m.candidate.url === '/author/leon-battista-alberti')?.coverage)
      .toBe(NAV_MIN_COVERAGE);
  });

  it('only the surname: a forename or a middle name is not one', () => {
    expect(rankNavMatches('battista', ALBERTIS, 10)).toEqual([]);
    expect(rankNavMatches('leon', ALBERTIS, 10)).toEqual([]);
  });

  it('only for author pages, and only for a one-word query', () => {
    const essay = page('/articles/x', ['On Leon Battista Alberti and the Column'], 'blog');
    expect(rankNavMatches('alberti', [essay], 10)).toEqual([]);
    expect(rankNavMatches('valentin alberti', ALBERTIS, 10).map(m => m.candidate.url)).toEqual(['/author/valentin-alberti']);
  });

  it('never outranks a page the query names more fully', () => {
    const exact = page('/collections/alberti', ['Alberti'], 'collection', 0);
    expect(rankNavMatches('alberti', [...ALBERTIS, exact], 3).map(m => m.candidate.url)).toEqual(['/collections/alberti']);
  });

  it('navSurname reads both name orders and refuses a one-word name', () => {
    expect(navSurname('Leon Battista Alberti')).toBe('alberti');
    expect(navSurname('Alberti, Leon Battista')).toBe('alberti');
    expect(navSurname('Aristotle')).toBeNull();
  });

  it('orders equal bearers by the books they have now, then cuts to the slots', () => {
    const matches = rankNavMatches('alberti', ALBERTIS, 10).map(m => ({ ...m.candidate, coverage: m.coverage }));
    // The snapshot order puts Valentin (13) first and Leon Battista (5) third.
    expect(matches.map(m => m.url).indexOf('/author/leon-battista-alberti')).toBeGreaterThan(0);
    const live = new Map([
      ['/author/leon-battista-alberti', 18], ['/author/valentin-alberti', 1],
      ['/author/alberti-michael', 7], ['/author/alberti-salomon', 2],
    ]);
    expect(orderAuthorsByLiveBooks(matches, live, 3).map(m => m.url))
      .toEqual(['/author/leon-battista-alberti', '/author/alberti-michael', '/author/alberti-salomon']);
  });

  it('leaves pages and tools in their slots, and the stored order when counts are missing', () => {
    const rows = [
      { url: '/timeline', page_type: 'page' as const, coverage: 1 },
      { url: '/author/a', page_type: 'author' as const, coverage: 0.5 },
      { url: '/author/b', page_type: 'author' as const, coverage: 0.5 },
    ];
    expect(orderAuthorsByLiveBooks(rows, new Map([['/author/b', 3]])).map(r => r.url)).toEqual(['/timeline', '/author/b', '/author/a']);
    expect(orderAuthorsByLiveBooks(rows, new Map()).map(r => r.url)).toEqual(['/timeline', '/author/a', '/author/b']);
  });
});
