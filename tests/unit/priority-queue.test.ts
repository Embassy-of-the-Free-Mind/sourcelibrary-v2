/**
 * Pins the priority queue's rule (v3#461, scripts/lib/priority-queue.mjs):
 *  - Derek's order: a book >= 80% in English is tier 1 (finish), any other book owing reads or English is tier 2;
 *    re-reads and re-translations are tier 3 whatever the book.
 *  - English originals owe reads, never translation.
 *  - A hold keeps a book out, except the "published as scans" holds the lanes serve.
 *  - Tier 0 (v3#406): a book with an open reader request the reader-request lane can work, oldest request first,
 *    whatever its tier would be and under a hold that lane overrides; the rest of the requests are reported blocked.
 *  - Inside tier 1: processing_priority >= 90 first, then fewest pages to get there.
 *  - Inside tier 2 (#1600): the v2 score (value per page of work) first, then fewest pages; processing_priority >= 90
 *    does not lead there. Tiers 0, 1 and 3 and the tier order are unchanged.
 *  - Latin first inside tier 2 (#1684): the best unread scan of each Latin work of 1400–1699 not readable in English
 *    leads (strict) or is weighted up (weighted); one scan per work_id; no year or no work_id does not lead.
 *  - The share attributes a write to the book's place at the START of the window.
 *  - A stale or missing ranks document leaves a lane on its own order.
 */
import { describe, it, expect } from 'vitest';
import {
  placeBook, buildQueue, byQueue, classifyWrite, shareByPriority, queueRankOrder, holdOwner, QUEUE_VERSION, requestSummary, TIERS,
  latinLeadEligibility, isLatinEdition, LATIN_LEAD_WEIGHT, LATIN_LEAD_DEFAULT,
} from '../../scripts/lib/priority-queue.mjs';

const book = (id: string, s: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id, visible: true, pages_count: 100, translation_state: { rung: 'translating', english_original: false, whole: 100, ocr: 100, translatable: 100, translated: 0, ...s }, ...extra,
});

describe('placeBook', () => {
  it('puts a book 85% in English in tier 1 with the pages it owes', () => {
    const p = placeBook(book('a', { translated: 85, rung: 'translating' }));
    expect(p).toMatchObject({ tier: 1, key: 'finish', owed: 15, unread: 0 });
    expect(p.reason).toMatch(/finish: 85% of 100 pages in English, 15 to go/);
  });
  it('puts a book under 80% in tier 2', () => {
    expect(placeBook(book('b', { translated: 50 }))).toMatchObject({ tier: 2, key: 'first' });
  });
  it('puts an unread book in tier 2 and says it has no text', () => {
    const p = placeBook(book('c', { rung: 'no_text', ocr: 0 }));
    expect(p).toMatchObject({ tier: 2, unread: 100 });
    expect(p.reason).toMatch(/no text yet/);
  });
  it('places a book the window completed where it stood at the start: finish, not first', () => {
    const p = placeBook(book('k', { rung: 'complete', translated: 100 }), { adjust: { translated: 15, ocr: 0 } });
    expect(p).toMatchObject({ tier: 1, key: 'finish', owed: 15 });
  });
  it('drops a complete book and a hidden one', () => {
    expect(placeBook(book('d', { rung: 'complete', translated: 100 }))).toBeNull();
    expect(placeBook(book('e', { translated: 10 }, { visible: false }))).toBeNull();
  });
  it('owes an English original reads only', () => {
    expect(placeBook(book('f', { english_original: true, rung: 'transcribed', translated: 0 }))).toBeNull();
    expect(placeBook(book('g', { english_original: true, rung: 'transcribing', ocr: 40 }))).toMatchObject({ tier: 2, owed: 0, unread: 60 });
  });
  it('keeps a held book out unless the lanes serve its hold', () => {
    const held = (reason: string) => book('h', { translated: 90 }, { pipeline_auto: { status: 'held', hold: { reason } } });
    expect(placeBook(held('gpu-backlog-5660'))).toMatchObject({ held: 'gpu-backlog-5660', owed: 10 });
    expect(placeBook(held('scans-only-publish-7176'))).toMatchObject({ tier: 1 });
  });
  it('takes back the window\'s writes for the place at its start', () => {
    // 95% now, 70% before the window's 25 translations: first, not finish, at the start.
    expect(placeBook(book('i', { translated: 95 }), { adjust: { translated: 25, ocr: 0 } })).toMatchObject({ tier: 2 });
  });
});

describe('order', () => {
  it('ranks tier, then asked for, then fewest pages', () => {
    const q = buildQueue([
      book('slow', { translated: 81 }),
      book('quick', { translated: 98 }),
      book('asked', { translated: 82 }, { processing_priority: 95 }),
      book('first', { translated: 10 }),
    ]);
    expect(q.ranked.map((r) => r.id)).toEqual(['asked', 'quick', 'slow', 'first']);
    expect(q.ranked.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(q.tiers.find((t: { key: string }) => t.key === 'finish')).toMatchObject({ key: 'finish', books: 3, owed: 18 + 2 + 19 });
  });
  it('lists held books by hold with who releases them', () => {
    const q = buildQueue([book('x', { translated: 5 }, { pipeline_auto: { status: 'held', hold: { reason: 'paddle-zh-5600-ocr-only', release_when: { kind: 'decision', ref: 'release paddle-zh-5600-ocr-only' } } } })]);
    expect(q.ranked).toHaveLength(0);
    expect(q.held[0]).toMatchObject({ reason: 'paddle-zh-5600-ocr-only', books: 1, owed: 95, derek: true });
  });
  it('byQueue is a total order on ids', () => {
    const a = { tier: 1, asked: false, sort: 3, share: 0.9, id: 'a' }, b = { ...a, id: 'b' };
    expect(byQueue(a, b)).toBeLessThan(0);
  });
});

describe('tier 2: value per page of work (#1600)', () => {
  const unread = (id: string, pages: number, extra: Record<string, unknown> = {}) =>
    book(id, { rung: 'no_text', whole: pages, ocr: 0, translatable: pages, translated: 0 }, { pages_count: pages, language: 'Latin', ...extra });
  const order = (books: Record<string, unknown>[]) => buildQueue(books).ranked.map((r: { id: string }) => r.id);

  it('puts a much-read book ahead of a smaller one nobody reads', () => {
    expect(order([unread('small', 20), unread('read', 200, { human_read_count: 30 })])).toEqual(['read', 'small']);
  });
  it('at equal value per page, the fewer pages first', () => {
    // Work left = reads + translations: 2 x 20 and 2 x 10, both under the 50-page cost floor, same terms: same value.
    const q = buildQueue([unread('b20', 20), unread('a10', 10)]);
    expect(q.ranked[0].value).toBe(q.ranked[1].value);
    expect(q.ranked.map((r: { id: string }) => r.id)).toEqual(['a10', 'b20']);
  });
  it('divides by the size of the job: the same book at 4x the pages scores half', () => {
    const q = buildQueue([unread('p200', 200), unread('p800', 800)]);
    const v = Object.fromEntries(q.ranked.map((r: { id: string; value: number }) => [r.id, r.value]));
    expect(v.p800).toBeCloseTo(v.p200 / 2, 3);
  });
  it('subject, collection and first-translation status raise a book', () => {
    expect(order([unread('plain', 30), unread('alchemy', 30, { categories: ['alchemy'], collections: ['c'], first_translation_status: 'first_no_prior' })]))
      .toEqual(['alchemy', 'plain']);
  });
  it('a named shelf goes whole: no size penalty', () => {
    expect(order([unread('pamphlet', 20), unread('steiner', 2000, { author_id: 'rudolf-steiner' })])).toEqual(['steiner', 'pamphlet']);
  });
  it('another visible edition of the work already readable in English sends a book down', () => {
    const readableEd = book('done', { rung: 'complete', translated: 100 }, { work_id: 'w1' });
    expect(order([readableEd, unread('dup', 30, { work_id: 'w1', human_read_count: 5 }), unread('solo', 30, { work_id: 'w2', human_read_count: 5 })]))
      .toEqual(['solo', 'dup']);
  });
  it('processing_priority >= 90 does not lead tier 2, and says so', () => {
    const q = buildQueue([unread('flagged', 400, { processing_priority: 100 }), unread('read', 400, { human_read_count: 30 })]);
    expect(q.ranked.map((r: { id: string }) => r.id)).toEqual(['read', 'flagged']);
    expect(q.ranked[1].reason).toMatch(/priority 90\+ \(not a lead key in tier 2\)/);
  });
  it('still leads tier 1, and tier order stands: a finish book beats any tier-2 value', () => {
    const q = buildQueue([
      unread('star', 10, { human_read_count: 500, categories: ['alchemy'], author_id: 'rudolf-steiner' }),
      book('slow', { translated: 81 }),
      book('flag', { translated: 80 }, { processing_priority: 90 }),
    ]);
    expect(q.ranked.map((r: { id: string }) => r.id)).toEqual(['flag', 'slow', 'star']);
    expect(q.ranked[0].value).toBeUndefined();
  });
  it('the reason names the value and its terms', () => {
    const [r] = buildQueue([unread('x', 30, { human_read_count: 30, categories: ['alchemy'] })]).ranked;
    expect(r.reason).toMatch(/^value \d\.\d{3} per page of work \(demand 1, importance [0-9.]+\); first: no text yet, 30 pages to read$/);
  });
});

describe('tier 2: Latin first (#1684)', () => {
  const unread = (id: string, pages: number, extra: Record<string, unknown> = {}) =>
    book(id, { rung: 'no_text', whole: pages, ocr: 0, translatable: pages, translated: 0 }, { pages_count: pages, language: 'Latin', year: 1550, ...extra });
  const ids = (q: { ranked: { id: string }[] }) => q.ranked.map((r) => r.id);
  // A German book much read, a Latin book of 1550 nobody reads: today's order puts the German first.
  const german = () => unread('de', 100, { language: 'German', human_read_count: 30, work_id: 'wde' });

  it('defaults to the weighted variant', () => {
    expect(LATIN_LEAD_DEFAULT).toBe('weighted');
  });
  it('off keeps the #1600 order', () => {
    expect(ids(buildQueue([german(), unread('la', 100, { work_id: 'w1' })], { latinLead: 'off' }))).toEqual(['de', 'la']);
  });
  it('strict puts the lead ahead of a much-read book in another language, and says why', () => {
    const q = buildQueue([german(), unread('la', 100, { work_id: 'w1' })], { latinLead: 'strict' });
    expect(ids(q)).toEqual(['la', 'de']);
    expect(q.ranked[0]).toMatchObject({ lead: 'strict' });
    expect(q.ranked[0].reason).toMatch(/^Latin first: best unread scan of a Latin work of 1400–1699 not readable in English; value/);
    expect(q.latin).toMatchObject({ mode: 'strict', lead_books: 1, lead_pages: 200, latin_tier2: 1 });
  });
  it('weighted multiplies the lead value: ahead of a close book, behind one far higher', () => {
    const la = unread('la', 100, { work_id: 'w1' });
    const close = unread('close', 100, { language: 'German', work_id: 'w2', human_read_count: 1 });
    const star = unread('star', 20, { language: 'German', work_id: 'w3', human_read_count: 300, categories: ['alchemy'], collections: ['c'] });
    const q = buildQueue([close, star, la], { latinLead: 'weighted' });
    expect(ids(q)).toEqual(['star', 'la', 'close']);
    const lead = q.ranked.find((r: { id: string }) => r.id === 'la');
    expect(lead.rank_value).toBeCloseTo(lead.value * LATIN_LEAD_WEIGHT, 3);
    expect(lead.reason).toMatch(new RegExp(`^Latin first \\(x${LATIN_LEAD_WEIGHT}\\)`));
  });
  it('one scan per work: the higher value leads, the other keeps its place and says another scan leads', () => {
    const q = buildQueue([german(), unread('big', 800, { work_id: 'w1' }), unread('small', 100, { work_id: 'w1' })], { latinLead: 'strict' });
    expect(ids(q)).toEqual(['small', 'de', 'big']);
    expect(q.ranked[2].lead).toBeUndefined();
    expect(q.ranked[2].reason).toMatch(/^another scan of this Latin work leads/);
    expect(q.latin.by_reason).toEqual({ 'another-scan-leads': 1 });
  });
  it('at equal value, the fewer pages lead', () => {
    const q = buildQueue([unread('b20', 20, { work_id: 'w1' }), unread('a10', 10, { work_id: 'w1' })], { latinLead: 'strict' });
    expect(q.ranked.filter((r: { lead?: string }) => r.lead).map((r: { id: string }) => r.id)).toEqual(['a10']);
  });
  it('a work with a visible edition readable in English does not lead', () => {
    const english = book('en', { rung: 'complete', translated: 100 }, { work_id: 'w1', language: 'English' });
    const q = buildQueue([english, german(), unread('la', 100, { work_id: 'w1' })], { latinLead: 'strict' });
    expect(ids(q).filter((id) => id !== 'en')).toEqual(['de', 'la']);
    expect(q.latin.by_reason).toEqual({ 'english-readable': 1 });
  });
  it('a work with an edition being finished (tier 1) does not lead', () => {
    const q = buildQueue([book('fin', { translated: 85 }, { work_id: 'w1', language: 'Latin', year: 1550 }), german(), unread('la', 100, { work_id: 'w1' })], { latinLead: 'strict' });
    expect(ids(q)).toEqual(['fin', 'de', 'la']);
    expect(q.latin.by_reason).toEqual({ 'work-in-tier-0-or-1': 1 });
  });
  it('no year, a year outside 1400–1699, no work_id, or another language: no lead', () => {
    const q = buildQueue([german(),
      unread('noyear', 100, { work_id: 'w1', year: undefined }),
      unread('late', 100, { work_id: 'w2', year: 1700 }),
      unread('nowork', 100),
      unread('it', 100, { work_id: 'w4', language: 'Italian' })], { latinLead: 'strict' });
    expect(q.ranked[0].id).toBe('de');
    expect(q.latin.lead_books).toBe(0);
    expect(q.latin.by_reason).toEqual({ 'no-year': 1, 'out-of-period': 1, 'no-work-id': 1 });
  });
  it('reads the year from published when books.year is missing; 1400 and 1699 are in', () => {
    expect(latinLeadEligibility({ language: 'Latin', published: 'Venetiis, 1505', work_id: 'w' }, null)).toBe('eligible');
    expect(latinLeadEligibility({ language: 'Latin', year: 1400, work_id: 'w' }, null)).toBe('eligible');
    expect(latinLeadEligibility({ language: 'Latin', year: 1699, work_id: 'w' }, null)).toBe('eligible');
    expect(latinLeadEligibility({ language: 'Latin', year: 1399, work_id: 'w' }, null)).toBe('out-of-period');
  });
  it('Latin is the edition\'s first-listed language', () => {
    expect(isLatinEdition('Latin')).toBe(true);
    expect(isLatinEdition('latin; Greek')).toBe(true);
    expect(isLatinEdition('Greek, Latin')).toBe(false);
    expect(isLatinEdition('English')).toBe(false);
  });
  it('does not touch tier 1: a finish book stays ahead of every lead', () => {
    const q = buildQueue([unread('la', 10, { work_id: 'w1' }), book('slow', { translated: 81 })], { latinLead: 'strict' });
    expect(ids(q)).toEqual(['slow', 'la']);
  });
  it('refuses an unknown variant', () => {
    expect(() => buildQueue([unread('la', 10, { work_id: 'w1' })], { latinLead: 'loud' })).toThrow(/latin lead mode loud/);
  });

  describe('English elsewhere (#1764)', () => {
    const prior = { translator: 'A. Translator', pub_year: '1990', english_title: 'On Things', method: 'claude_subagent_verify', date: '2026-11-01' };
    const evidence = (elsewhere: Record<string, unknown> = {}, searched: string[] = Object.keys(elsewhere)) =>
      ({ read: true, searched: new Set(searched), elsewhere: new Map(Object.entries(elsewhere)) });
    const books = () => [german(), unread('la', 100, { work_id: 'w1' })];

    it('a complete English prior recorded elsewhere loses the lead and keeps its ordinary tier-2 place', () => {
      const q = buildQueue(books(), { latinLead: 'weighted', latinEvidence: evidence({ la: prior }) });
      expect(ids(q)).toEqual(ids(buildQueue(books(), { latinLead: 'off' })));
      const la = q.ranked.find((r: { id: string }) => r.id === 'la');
      expect(la.lead).toBeUndefined();
      expect(la.rank_value).toBeUndefined();
      expect(la.english_elsewhere).toEqual(prior);
      expect(la.reason).toMatch(/^no Latin-first lead: a complete English translation is recorded elsewhere \(A\. Translator, 1990; #1764\)/);
      expect(q.latin.by_reason).toEqual({ 'english-elsewhere': 1 });
      expect(q.latin.lead_books).toBe(0);
      expect(q.latin.english_elsewhere_evidence).toMatchObject({ read: true, works_with_complete_prior: 1, lead_books_with_ledger_rows: 0 });
    });
    it('the evidence is per work: another scan of a work with a complete prior does not lead in its place', () => {
      const q = buildQueue([german(), unread('a', 100, { work_id: 'w1' }), unread('b', 300, { work_id: 'w1' })],
        { latinLead: 'strict', latinEvidence: evidence({ a: prior }) });
      expect(q.ranked.filter((r: { lead?: string }) => r.lead)).toEqual([]);
      expect(q.latin.by_reason).toEqual({ 'english-elsewhere': 2 });
    });
    it('a partial prior keeps the lead (it never reaches the elsewhere map), and counts as a searched book', () => {
      const q = buildQueue(books(), { latinLead: 'strict', latinEvidence: evidence({}, ['la']) });
      expect(ids(q)).toEqual(['la', 'de']);
      expect(q.ranked[0].reason).toMatch(/not readable in English, searched: no complete English recorded elsewhere;/);
      expect(q.latin.english_elsewhere_evidence).toEqual({ read: true, lead_books_with_ledger_rows: 1, lead_books_without_rows: 0, works_with_complete_prior: 0 });
    });
    it('no ledger row keeps the lead, ranked the same as searched-none', () => {
      const searched = buildQueue(books(), { latinLead: 'weighted', latinEvidence: evidence({}, ['la']) });
      const never = buildQueue(books(), { latinLead: 'weighted', latinEvidence: evidence({}, []) });
      expect(ids(never)).toEqual(ids(searched));
      expect(never.ranked.map((r: { rank_value?: number }) => r.rank_value)).toEqual(searched.ranked.map((r: { rank_value?: number }) => r.rank_value));
      expect(never.latin.english_elsewhere_evidence).toMatchObject({ lead_books_with_ledger_rows: 0, lead_books_without_rows: 1 });
      expect(never.ranked.find((r: { lead?: string }) => r.lead).reason).toMatch(/not readable in English, never searched for an English translation;/);
    });
    it('evidence not read leaves the order unchanged and says so', () => {
      const before = buildQueue(books(), { latinLead: 'strict' });
      expect(ids(before)).toEqual(['la', 'de']);
      expect(before.ranked[0].lead).toBe('strict');
      expect(before.latin.by_reason).toEqual({});
      expect(before.latin.english_elsewhere_evidence).toEqual({ read: false, note: expect.stringMatching(/not read/) });
    });
  });
});

describe('holdOwner', () => {
  it('names the owner of each release kind', () => {
    expect(holdOwner({ kind: 'issue', ref: 6948 }).owner).toBe('#6948 closing');
    expect(holdOwner(null)).toMatchObject({ owner: 'no release condition', derek: false });
  });
});

describe('classifyWrite and the share', () => {
  it('counts agy writes only and marks re-reads and re-translations', () => {
    expect(classifyWrite('ocr', { ocr: { lane: 'paddle-zh' } })).toBeNull();
    expect(classifyWrite('ocr', { ocr: { lane: 'agy-flash-ocr', pipeline: 'agy-reread-lite-7853' } })).toEqual({ stage: 'ocr', kind: 'again' });
    expect(classifyWrite('ocr', { ocr: { lane: 'agy-flash-ocr', pipeline: 'agy-first-read-7701' } })).toEqual({ stage: 'ocr', kind: 'first' });
    expect(classifyWrite('translation', { translation: { lane: 'agy-flash-translate', engine: { run: { read_call: 'cli-retranslate-2026-11-17-x' } } } })).toMatchObject({ kind: 'again' });
    expect(classifyWrite('translation', { translation: { lane: 'agy-flash-translate', engine: { run: { read_call: 'cli-tr-finish-2026-11-17-x' } } } })).toMatchObject({ kind: 'first' });
  });
  it('splits writes by the book\'s place, re-reads apart', () => {
    const places: Record<string, unknown> = { a: { key: 'finish' }, b: { key: 'first' }, c: { held: 'gpu-backlog-5660' } };
    const s = shareByPriority([
      { book_id: 'a', stage: 'translation', kind: 'first' },
      { book_id: 'b', stage: 'ocr', kind: 'first' },
      { book_id: 'a', stage: 'ocr', kind: 'again' },
      { book_id: 'c', stage: 'ocr', kind: 'first' },
      { book_id: 'z', stage: 'ocr', kind: 'first' },
    ], (id: string) => places[id] ?? null);
    expect(s.total).toBe(5);
    expect(s.buckets.finish).toMatchObject({ translation: 1, total: 1, share: 0.2 });
    expect(s.buckets.reread.total).toBe(1);
    expect(s.buckets.held.total).toBe(1);
    expect(s.buckets.other.total).toBe(1);
  });
});

describe('queueRankOrder', () => {
  const now = Date.parse('2026-11-17T12:00:00Z');
  const doc = { version: QUEUE_VERSION, generated_at: '2026-11-17T10:00:00Z', ids: ['b', 'a'] };
  const byId = (x: { id: string }, y: { id: string }) => x.id.localeCompare(y.id);
  it('orders ranked books by rank, then the rest by the fallback', () => {
    const { order } = queueRankOrder(doc, byId, { now });
    expect([{ id: 'z' }, { id: 'a' }, { id: 'y' }, { id: 'b' }].sort(order!).map((x) => x.id)).toEqual(['b', 'a', 'y', 'z']);
  });
  it('refuses a stale, missing or other-version document', () => {
    expect(queueRankOrder(doc, byId, { now: now + 7 * 3600e3 }).order).toBeNull();
    expect(queueRankOrder(null, byId, { now }).order).toBeNull();
    expect(queueRankOrder({ ...doc, version: QUEUE_VERSION + 1 }, byId, { now }).order).toBeNull();
  });
});

describe('tier 0: asked for by a reader (v3#406)', () => {
  const now = Date.parse('2026-11-26T12:00:00Z');
  const req = (id: string, bookId: string, page: number, hoursAgo: number, verdict: string, reason: string | null = null) => ({
    row: { _id: id }, at: new Date(now - hoursAgo * 3600e3), book: { id: bookId, title: `Book ${bookId}` }, page: { page_number: page }, verdict: { verdict, reason },
  });
  const reqs = [
    req('r1', 'b-old', 16, 118, 'auto'), req('r2', 'b-new', 3, 5, 'auto'), req('r3', 'b-old', 17, 2, 'auto'),
    req('r4', 'b-done', 9, 300, 'done'), req('r5', 'b-ms', 7, 322, 'refuse', 'lane cannot serve: handwritten'), req('r6', 'b-siku', 2, 40, 'siku', 'waits at the front of the Siku lane'),
  ];

  it('is the first tier', () => {
    expect(TIERS[0]).toMatchObject({ tier: 0, key: 'asked', label: 'Asked for by a reader (OCR and translation)' });
  });
  it('summarises the open requests: count, oldest wait, the workable books, and each blocked one with its blocker', () => {
    const { books, summary } = requestSummary(reqs, { now });
    expect([...books.keys()]).toEqual(['b-old', 'b-new']);
    expect(books.get('b-old')).toEqual({ count: 2, oldest_hours: 118, pages: [16, 17] });
    expect(summary).toMatchObject({ open: 6, oldest_wait_hours: 322, workable: 3, answered: 1 });
    expect(summary.blocked.map((b: { feedback_id: string }) => b.feedback_id)).toEqual(['r5', 'r6']);
    expect(summary.blocked[0]).toMatchObject({ book_id: 'b-ms', page: 7, hours: 322, verdict: 'refuse', blocker: 'lane cannot serve: handwritten' });
  });
  it('ranks asked books ahead of every finish book, oldest request first, even held or barely started', () => {
    const { books: requests } = requestSummary(reqs, { now });
    const q = buildQueue([
      book('finish', { translated: 99 }, { processing_priority: 100 }),
      book('b-new', { translated: 5 }),
      book('b-old', { translated: 0, ocr: 0, rung: 'no_text' }, { pipeline_auto: { status: 'held', hold: { reason: 'scans-only-publish-7270' } } }),
    ], { requests });
    expect(q.ranked.map((r) => r.id)).toEqual(['b-old', 'b-new', 'finish']);
    expect(q.ranked[0]).toMatchObject({ tier: 0, key: 'asked', requests: 2 });
    expect(q.ranked[0].reason).toMatch(/^asked for: 2 open requests \(p16, p17\), oldest 118 h; held \(scans-only-publish-7270\), the asked pages only$/);
    expect(q.tiers.find((t: { tier: number }) => t.tier === 0)).toMatchObject({ books: 2 });
  });
  it('without requests, places a book where it stood: priority 90+ is not an open request', () => {
    const p = placeBook(book('x', { translated: 85 }, { processing_priority: 100 }));
    expect(p).toMatchObject({ tier: 1, asked: true });
    expect(p.reason).toMatch(/^priority 90\+; finish/);
  });
});
