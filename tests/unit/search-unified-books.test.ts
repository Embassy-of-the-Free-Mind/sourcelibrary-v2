import { describe, it, expect } from 'vitest';
import { rankAndCollapseCatalogBooks, type UnifiedBookRow } from '@/lib/search/unified-books';
import { authorBearsEveryWord, mayNameAPerson } from '@/lib/search/match-quality';

// The search page's "All" tab, book lane (#1755). On 2026-12-03 a reader who
// had read Vitruvius in English typed "alberti" and was shown the 1553 French
// translation of Alberti's architecture, no English at all, while two Latin
// editions of the same work were translated in full. The fixtures below are
// those rows, cut to the fields the lane reads.

const WORK = 'local:a:leon-battista-alberti:architettura-leonbatista';

const row = (id: string, over: Partial<UnifiedBookRow>): UnifiedBookRow => ({
  id, title: id, author: null, language: 'Latin', published: '1500', pages_count: 400, ...over,
});

const FRENCH_1553 = row('french-1553', {
  title: "L' architecture et art de bien bastir", author: 'Alberti, Leon Battista',
  language: 'French', published: '1553', work_id: WORK, translation_rung: 'transcribing',
});
const LATIN_1512 = row('latin-1512', {
  title: 'On the Art of Building', author: 'Leon Battista Alberti',
  published: '1512', work_id: WORK, translation_rung: 'complete',
});
const MOMUS = row('momus', {
  title: 'Momus', author: 'Leon Battista Alberti', published: '1520',
  work_id: 'local:a:leon-battista-alberti:momus', translation_rung: 'readable',
});
const KITLITZ = row('kitlitz', {
  title: 'Godofredi Alberti Lib. Baronis In Kitlitz De Principum Et Illustrium Studiis Oratio',
  author: 'Kitlitz, Gottfried Albert von', published: '1660', translation_rung: 'complete',
});
const GUEVARA = row('guevara', {
  title: 'Der guldenen Sendtschreiben … Durch Ægidium Albertinum', author: 'Guevara, Antonio de',
  language: 'German', published: '1600', translation_rung: 'no_text',
});

const ids = (rows: UnifiedBookRow[]) => rows.map(r => r.id);

describe('the unified lane: which edition represents a work', () => {
  it('the readable edition takes the row from the unreadable one that sorted first', () => {
    // Equal on every source rung; "older first" puts the unreadable edition
    // first, and it must not keep the row.
    const unreadable = row('unreadable', { title: 'Opera omnia', work_id: 'w', published: '1490', translation_rung: 'no_text' });
    const readable = row('readable', { title: 'Opera', work_id: 'w', published: '1550', translation_rung: 'complete' });
    const { collapsed } = rankAndCollapseCatalogBooks('opera', [unreadable, readable]);
    expect(ids(collapsed.results)).toEqual(['readable']);
    expect(collapsed.groups[0].collapsed.map(r => r.id)).toEqual(['unreadable']);
  });

  it('a weaker match does not take the row; the route links it instead', () => {
    // Only the unreadable edition carries the query in its title. The shared
    // rule (readableTakesRow, as in /api/search) keeps the row on it; the
    // route then hangs "Translated edition: …" under it (fetchTranslatedEditions).
    const unreadable = row('unreadable', { title: 'Opera omnia', work_id: 'w', translation_rung: 'no_text' });
    const readable = row('readable', { title: 'Collected Works', work_id: 'w', translation_rung: 'complete' });
    const { collapsed, tierOf } = rankAndCollapseCatalogBooks('opera', [unreadable, readable]);
    expect(ids(collapsed.results)).toEqual(['unreadable']);
    expect(tierOf.get('unreadable')).toBeGreaterThan(0);
  });

  it('without a readable sibling the ladder stands: the older edition keeps the row', () => {
    const a = row('a', { work_id: 'w', published: '1490', translation_rung: 'transcribing' });
    const b = row('b', { work_id: 'w', published: '1550', translation_rung: 'translating' });
    // `translating` is more readable than `transcribing`, so it takes the row …
    expect(ids(rankAndCollapseCatalogBooks('x', [a, b]).collapsed.results)).toEqual(['b']);
    // … and between two that are both readable, the older one does.
    const c = row('c', { work_id: 'w', published: '1490', translation_rung: 'complete' });
    const d = row('d', { work_id: 'w', published: '1550', translation_rung: 'readable' });
    expect(ids(rankAndCollapseCatalogBooks('x', [d, c]).collapsed.results)).toEqual(['c']);
  });

  it('a modern translation never displaces the original (#2395)', () => {
    const original = row('original', { work_id: 'w', text_role: 'original', translation_rung: 'transcribing' });
    const modern = row('modern', { work_id: 'w', text_role: 'modern-translation', language: 'English', translation_rung: 'complete' });
    expect(ids(rankAndCollapseCatalogBooks('x', [original, modern]).collapsed.results)).toEqual(['original']);
  });

  it('one volume of a set does not stand in for the whole work', () => {
    const whole = row('whole', { title: 'Musurgia universalis', work_id: 'w', translation_rung: 'no_text' });
    const vol = row('vol', { title: 'Musurgia universalis, Tomus II', work_id: 'w', translation_rung: 'complete' });
    expect(ids(rankAndCollapseCatalogBooks('musurgia', [whole, vol]).collapsed.results)).toEqual(['whole']);
  });

  it('an unstamped row is tiered by its counters, not dropped', () => {
    const stamped = row('stamped', { work_id: 'w', translation_rung: 'no_text' });
    const unstamped = row('unstamped', { work_id: 'w', translation_rung: null, pages_count: 100, pages_translated: 95 });
    const { collapsed, tierOf } = rankAndCollapseCatalogBooks('x', [stamped, unstamped]);
    expect(ids(collapsed.results)).toEqual(['unstamped']);
    expect(tierOf.get('unstamped')).toBe(0);
  });
});

describe('a surname query (#1755: "alberti")', () => {
  it("leads with the named author's readable books, the work shown in its readable edition", () => {
    const { collapsed } = rankAndCollapseCatalogBooks('alberti', [GUEVARA, KITLITZ, FRENCH_1553, MOMUS, LATIN_1512]);
    // Alberti's two works first, each readable; then the titles that merely hold
    // the string, older first ("Albertinum" holds it too).
    expect(ids(collapsed.results)).toEqual(['latin-1512', 'momus', 'guevara', 'kitlitz']);
    // The French copy is folded under the translated edition, never shown in its place.
    const group = collapsed.groups.find(g => g.primary.id === 'latin-1512');
    expect(group?.collapsed.map(r => r.id)).toEqual(['french-1553']);
  });

  it("readability orders only the named author's books, never unrelated titles", () => {
    // Kitlitz is complete and Guevara has no text; neither names the author, so
    // the 1600 book stays ahead of the 1660 one.
    const { collapsed } = rankAndCollapseCatalogBooks('alberti', [KITLITZ, GUEVARA]);
    expect(ids(collapsed.results)).toEqual(['guevara', 'kitlitz']);
  });

  it('a quoted phrase is a title search: the author rung abstains', () => {
    const { collapsed } = rankAndCollapseCatalogBooks('"alberti"', [MOMUS, KITLITZ]);
    expect(ids(collapsed.results)).toEqual(['kitlitz', 'momus']);
  });
});

describe('authorBearsEveryWord', () => {
  it.each([
    ['alberti', 'Leon Battista Alberti', true],
    ['alberti', 'Alberti, Leon Battista', true],
    ['Leon Alberti', 'Alberti, Leon Battista', true],
    ['bohme', 'Jakob Böhme', true],
    // A word inside a longer word is not the name.
    ['hus', 'Barchusen, Johann Conrad', false],
    ['alberti', 'Kitlitz, Gottfried Albert von', false],
    ['alberti', null, false],
    ['本草', '李時珍', false],
  ])('%s in %s → %s', (q, author, expected) => {
    expect(authorBearsEveryWord(q, author)).toBe(expected);
  });
});

// The reader's read of PR #1758: for an ordinary English word that an author
// also bears, author-first turned "law" into William Law's sermons and
// "church" into Catholic Church service books. Those keep the title order.
describe('mayNameAPerson', () => {
  it.each([
    ['alberti', true], ['aristotle', true], ['bacon', true], ['luther', true], ['porta', true],
    ['law', false], ['church', false], ['grace', false], ['white', false],
    ['william law', true],
    ['de', false], ['von', false],
  ])('%s → %s', (q, expected) => {
    expect(mayNameAPerson(q)).toBe(expected);
  });

  it('a common word keeps the title-first order', () => {
    const lawBook = row('law-book', { title: 'On Justice and Law', author: 'Domingo de Soto', published: '1556', translation_rung: 'complete' });
    const williamLaw = row('william-law', { title: 'The Spirit of Prayer', author: 'Law, William', published: '1749', translation_rung: 'complete' });
    expect(ids(rankAndCollapseCatalogBooks('law', [williamLaw, lawBook]).collapsed.results)).toEqual(['law-book', 'william-law']);
    expect(ids(rankAndCollapseCatalogBooks('william law', [lawBook, williamLaw]).collapsed.results)[0]).toBe('william-law');
  });
});

// Second read of PR #1758: the rows here are library-wide and the tenant filter
// runs after the cut, so under a tenant the lane keeps its pre-#1755 order and
// representative; promoting a library-wide copy would push a reading room's
// own book off the page and then drop it.
describe('under a tenant the lane is as it was', () => {
  it('the first-ranked edition keeps the row, and the author rung is off', () => {
    const { collapsed } = rankAndCollapseCatalogBooks('alberti', [GUEVARA, KITLITZ, FRENCH_1553, MOMUS, LATIN_1512], { tenantScoped: true });
    // The old ladder: the two titles holding the string first, then older first
    // (the 1512 edition is older than the 1553 copy, so it keeps the work's row).
    expect(ids(collapsed.results)).toEqual(['guevara', 'kitlitz', 'latin-1512', 'momus']);
  });

  it('a readable sibling does not take the row', () => {
    const unreadable = row('unreadable', { title: 'Opera omnia', work_id: 'w', published: '1490', translation_rung: 'no_text' });
    const readable = row('readable', { title: 'Opera', work_id: 'w', published: '1550', translation_rung: 'complete' });
    expect(ids(rankAndCollapseCatalogBooks('opera', [readable, unreadable], { tenantScoped: true }).collapsed.results)).toEqual(['unreadable']);
  });
});
