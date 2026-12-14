import { afterEach, describe, expect, it, vi } from 'vitest';
import { findPage, orderPages } from '../../scripts/articles/find-our-page.mjs';

/**
 * The finder with the work named (#2382): the page in the work itself comes before a later book quoting the
 * line, and "we do not hold it" is only ever said by the lookup, never by a search that came back empty.
 * No network: fetch is replaced by a small library of two books.
 */
const LINE = 'Non dubito quin citius patrem imitatus sit quam Platonem';
const ENGLISH = 'I do not doubt that he copied his father sooner than he copied Plato';
const SENECA = { book_id: 'seneca-ira', title: 'De ira libri tres', author: 'Seneca', year: 1529, text: 'original', url: 'https://sourcelibrary.org/book/seneca-ira' };
const BASORE = { book_id: 'seneca-en', title: 'Moral Essays', author: 'Seneca', year: 1928, text: 'english', url: 'https://sourcelibrary.org/book/seneca-en' };

const PAGES: Record<string, { original?: string; translation?: string }> = {
  'seneca-ira/88': { original: `Apud Platonem educatus puer. ${LINE}.` },
  'seneca-en/140': { original: `A boy brought up in Plato's house. ${ENGLISH}.` },
  'florilegium/12': { original: `Seneca ait: ${LINE}. Haec ille.` },
};

type Find = (q: URLSearchParams) => unknown | Response;

function library(find: Find, searchHits: { book_id: string; page_number: number; title: string; author: string }[] = []) {
  const calls: string[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    if (url.pathname === '/api/works/find') {
      const r = find(url.searchParams);
      return r instanceof Response ? r : json(r);
    }
    if (url.pathname === '/api/search') {
      return json({ results: searchHits.map((h) => ({ type: 'page', snippet: '', ...h })) });
    }
    const m = url.pathname.match(/^\/api\/books\/([^/]+)\/quote$/);
    if (m) {
      const p = PAGES[`${m[1]}/${url.searchParams.get('page')}`];
      return p ? json({ quote: p, short_url: `https://sourcelibrary.org/q/${m[1].replace(/\W/g, '')}` }) : json({ error: 'no such page' }, 404);
    }
    return new Response('<html>not found</html>', { status: 404 });
  }));
  return calls;
}

const held = (editions: unknown[], passage: unknown = null, verdict = 'held_with_text') => ({ verdict, summary: 's', editions, passage });
const FLORILEGIUM_HIT = { book_id: 'florilegium', page_number: 12, title: 'Flores doctorum', author: 'Thomas Hibernicus' };

afterEach(() => vi.unstubAllGlobals());

describe('find-our-page with the work named', () => {
  it('returns the page in the work itself and does not go looking for books that quote it', async () => {
    const calls = library((q) => held([SENECA], q.get('quote') === LINE ? { book_id: 'seneca-ira', page: 88, title: SENECA.title, match: 1, verdict: 'found' } : null), [FLORILEGIUM_HIT]);
    const r = await findPage({ orig: LINE, author: 'Seneca', work: 'De ira', aka: 'On Anger', locator: 'II.21' }, {});
    expect(r).toMatchObject({ verdict: 'found', same_work: true, lookup: 'held_with_text' });
    expect(r.ours[0]).toMatchObject({ book_id: 'seneca-ira', page: 88, same_work: true, author: 'Seneca' });
    expect(r.work_editions[0]).toMatchObject({ book_id: 'seneca-ira', text: 'original' });
    expect(calls.some((c) => c.startsWith('/api/search'))).toBe(false);
    const asked = new URLSearchParams(calls[0].split('?')[1]);
    expect([asked.get('author'), asked.get('work'), asked.getAll('aka'), asked.get('locator')]).toEqual(['Seneca', 'De ira', ['On Anger'], 'II.21']);
  });

  it('tries the English in an English edition when the original words are not printed there', async () => {
    library((q) => held([BASORE], q.get('quote') === ENGLISH ? { book_id: 'seneca-en', page: 140, title: BASORE.title, match: 1, verdict: 'found' } : null));
    const r = await findPage({ orig: LINE, en: ENGLISH, author: 'Seneca', work: 'De ira' }, {});
    expect(r).toMatchObject({ verdict: 'found', same_work: true });
    expect(r.ours[0]).toMatchObject({ book_id: 'seneca-en', page: 140 });
  });

  it('does not take the lookup\'s score on trust: a page that does not print the words is dropped', async () => {
    library(() => held([SENECA], { book_id: 'seneca-ira', page: 88, title: SENECA.title, match: 1, verdict: 'found' }));
    const r = await findPage({ orig: 'Arma virumque cano Troiae qui primus ab oris', author: 'Seneca', work: 'De ira' }, {});
    expect(r).toMatchObject({ verdict: 'missed', same_work: false, lookup: 'held_with_text' });
    expect(r.work_editions).toHaveLength(1);
  });

  it('marks a later book quoting the line as NOT the work, and says the work is not held', async () => {
    library(() => held([], null, 'not_held'), [FLORILEGIUM_HIT]);
    const r = await findPage({ orig: LINE, author: 'Seneca', work: 'De ira' }, {});
    expect(r).toMatchObject({ verdict: 'found', same_work: false, lookup: 'not_held', work_editions: [] });
    expect(r.ours[0]).toMatchObject({ book_id: 'florilegium', same_work: false });
  });

  it('says held without text, and asks the lookup once: no second question can find a page', async () => {
    const calls = library(() => held([{ ...SENECA, text: 'images_only' }], null, 'held_without_text'));
    const r = await findPage({ orig: LINE, en: ENGLISH, author: 'Seneca', work: 'De ira' }, {});
    expect(r).toMatchObject({ verdict: 'missed', lookup: 'held_without_text', same_work: false });
    expect(r.work_editions[0].text).toBe('images_only');
    expect(calls.filter((c) => c.startsWith('/api/works/find'))).toHaveLength(1);
  });

  it('still asks in English when the only copy is partly transcribed, whatever the verdict', async () => {
    const part = { ...BASORE, text: 'partial' };
    const calls = library((q) => held([part], q.get('quote') === ENGLISH ? { book_id: 'seneca-en', page: 140, title: part.title, match: 1, verdict: 'found' } : null, 'held_without_text'));
    const r = await findPage({ orig: LINE, en: ENGLISH, author: 'Seneca', work: 'De ira' }, {});
    expect(r).toMatchObject({ verdict: 'found', same_work: true, lookup: 'held_without_text' });
    expect(calls.filter((c) => c.startsWith('/api/works/find'))).toHaveLength(2);
  });

  it('falls back to the words alone where the lookup route is not deployed, says so, and stops asking', async () => {
    const calls = library(() => new Response('<html>404</html>', { status: 404 }), [FLORILEGIUM_HIT]);
    const cache = new Map();
    const r = await findPage({ orig: LINE, author: 'Seneca', work: 'De ira' }, {}, cache);
    expect(r).toMatchObject({ verdict: 'found', lookup: 'unavailable', same_work: false });
    await findPage({ orig: LINE, author: 'Seneca', work: 'De ira' }, {}, cache);
    expect(calls.filter((c) => c.startsWith('/api/works/find'))).toHaveLength(1);
  });

  it('answers as before when no work is named', async () => {
    const calls = library(() => { throw new Error('the lookup must not be asked'); }, [FLORILEGIUM_HIT]);
    const r = await findPage({ orig: LINE }, {});
    expect(r.verdict).toBe('found');
    expect(r).not.toHaveProperty('lookup');
    expect(r).not.toHaveProperty('same_work');
    expect(r.ours[0]).not.toHaveProperty('same_work');
    expect(calls.some((c) => c.startsWith('/api/works/find'))).toBe(false);
  });

  it('lists a same-work page that prints the words before a closer match in another book', () => {
    const o = orderPages([
      { match: 1, same_work: false, book_id: 'quoting' },
      { match: 0.8, same_work: true, book_id: 'work' },
      { match: 0.6, same_work: true, book_id: 'work-near' },
    ]);
    expect(o.map((p) => p.book_id)).toEqual(['work', 'quoting', 'work-near']);
  });
});
