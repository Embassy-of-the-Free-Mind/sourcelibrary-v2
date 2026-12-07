/**
 * reader-request-lane (#7599): the request URL parse, the hold allowlist, and the reply a reader receives.
 */
import { describe, it, expect } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module, no declarations
import { parseRequestUrl, requestTitle, replyText, judgeRequest, requestedFirst, LANE_HOLDS, BOOK_CEILING, rereadSkip, rereadArgs, refusedRoute, pageCell, RUNNABLE_ROUTES, rereadRows, rereadTake, REREAD_CHUNK, stalled, blockers, STALL_DAYS, cannotServe, readerHold, scopeIds, waitingLines, waitingDue, WAIT_HOURS, handwritten, ledgerSkip, RETRY_ASKED_HOURS, underway, feedbackNote, RETRY_HEALTH, untranslatedMatch, askedWhy, silentOutcome } from '../../scripts/batch/reader-request-lane.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module, no declarations
import { latinFirstSteps, firstPagesFirst, inCorrectFrame, isInterior } from '../../scripts/batch/cli-ocr-lane.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module, no declarations
import { readerArgs } from '../../scripts/batch/cli-translate-lane.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { AGY_ROUTE } from '../../scripts/lib/agy-bulk-model.mjs';

describe('the OCR-first gate sends the book to the re-read (#8395)', () => {
  it('serves Latin, German and French, and says why not for anything else', () => {
    expect(rereadSkip({ language: 'Latin' })).toBeNull();
    expect(rereadSkip({ language: 'German' })).toBeNull();
    expect(rereadSkip({ language: 'French' })).toBeNull();
    expect(rereadSkip({ language: 'Italian' })).toMatch(/not Italian/);
    expect(rereadSkip({})).toMatch(/no language/);
  });

  it('runs the re-read in the same day folder the gex45 latin-first cron uses, so its ledger and claims are shared', () => {
    const date = '2026-11-08';
    const cron = latinFirstSteps({ home: '/root/.agy-james', root: '/root/jobs', date, maxPages: 10, concurrency: 4, apply: true })[0].args;
    const out = (a: string[]) => a.find((x) => x.startsWith('--out='));
    const latin = rereadArgs({ id: 'b1', language: 'Latin' }, { maxPages: 12, first: ['p9', 'p3'], date, apply: true, home: '/root/.agy-james' });
    expect(out(latin)).toBe(out(cron));
    expect(latin).toEqual(expect.arrayContaining(['correct', '--reread-per-call=4', '--reread-languages=Latin', '--book=b1', '--first=p9,p3', '--max-pages=12', '--agy-home=/root/.agy-james', '--apply']));
  });

  it('runs German without the Latin flag, the default pool when AGY_HOME is unset, and a dry run without --apply', () => {
    const de = rereadArgs({ id: 'b2', language: 'German' }, { maxPages: 5, date: '2026-11-08', apply: false, home: '' });
    expect(de).not.toContain('--reread-languages=Latin');
    expect(de).toContain('--agy-home=default');
    expect(de).not.toContain('--apply');
    expect(de.some((a: string) => a.startsWith('--first='))).toBe(false);
  });

  it('counts only this book\'s ledger rows written since the re-read started', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rr-')), 'reread-ledger.jsonl');
    fs.writeFileSync(f, [
      { page_id: 'a', book_id: 'b1', outcome: 'written', at: '2026-11-08T09:00:00.000Z' },
      { page_id: 'b', book_id: 'b1', outcome: 'written', at: '2026-11-08T10:00:01.000Z' },
      { page_id: 'c', book_id: 'b1', outcome: 'other', at: '2026-11-08T10:00:02.000Z' },
      { page_id: 'd', book_id: 'b9', outcome: 'written', at: '2026-11-08T10:00:03.000Z' },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n{half');
    expect(rereadRows(f, 'b1', '2026-11-08T10:00:00.000Z').map((r: { page_id: string }) => r.page_id)).toEqual(['b', 'c']);
    expect(rereadRows(f + '.none', 'b1', '2026-11-08T10:00:00.000Z')).toEqual([]);
  });

  it('re-reads one chunk a book a run, or every requested page, inside the budget', () => {
    expect(rereadTake({ left: 200, lite: 185, requested: 0 })).toBe(REREAD_CHUNK);
    expect(rereadTake({ left: 200, lite: 461, requested: 60 })).toBe(60);
    expect(rereadTake({ left: 15, lite: 461, requested: 2 })).toBe(15);
    expect(rereadTake({ left: 200, lite: 7 })).toBe(7);
    expect(rereadTake({ left: 0, lite: 7 })).toBe(0);
  });

  it('reads the requested pages first in the re-read', () => {
    expect(firstPagesFirst([{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }], new Set(['p3'])).map((p: { id: string }) => p.id)).toEqual(['p3', 'p1', 'p2']);
    expect(firstPagesFirst([{ id: 'p1' }], null).map((p: { id: string }) => p.id)).toEqual(['p1']);
  });
});

describe('a request the lane can never serve is a refusal with its reason, not work (#406)', () => {
  const text = Array.from({ length: 80 }, (_, i) => `शिव${i} sutra${i}`).join(' ');
  const lite = (o = {}) => ({ id: 'p7', page_number: 7, page_type: 'text', ocr: { model: 'gemini-3.1-flash-lite', data: text }, ...o });
  const book = (o = {}) => ({ id: 'b1', title: 'T', language: 'Sanskrit', visible: true, pages_count: 51, pipeline_auto: { status: 'held', hold: { reason: 'scans-only-publish-7270' } }, ...o });
  const judge = (o: Record<string, unknown>) => judgeRequest({ book: book(), page: lite(), tail: 48, ceiling: BOOK_CEILING, ...o });

  it('works a HANDWRITTEN Flash-Lite page in a language the re-read does not serve: its cell\'s route, checked (#1346)', () => {
    const v = judge({ page: lite({ ocr: { model: 'gemini-3.1-flash-lite', data: `<script>handwritten</script>\n${text}` } }) });
    expect(v.verdict).toBe('auto');
  });
  it('works a PRINT Flash-Lite page in a language the re-read does not serve: a fresh read of the asked page (#406)', () => {
    expect(judge({}).verdict).toBe('auto');
    expect(judge({ page: lite({ ocr: { model: 'gemini-3.1-flash-lite', data: `<script>print</script>\n${text}` } }) }).verdict).toBe('auto');
    expect(handwritten({ ocr: { data: '<script>mixed</script> x' } })).toBe(true);
    expect(handwritten({ ocr: { data: '<script>print</script> x' } })).toBe(false);
    // Not visible and outside the re-read's languages: the fresh read does not need the re-read's frame.
    expect(cannotServe({ book: book({ visible: false }), page: lite(), lane: null })).toBeNull();
  });
  it('works the same page in a language the re-read serves, and a Sanskrit page that is not Flash-Lite or was checked by a person', () => {
    expect(judge({ book: book({ language: 'German' }) }).verdict).toBe('auto');
    expect(judge({ page: lite({ ocr: { model: 'gemini-3-flash-preview', data: text } }) }).verdict).toBe('auto');
    expect(judge({ page: lite({ ocr: { model: 'gemini-3.1-flash-lite', data: text, edited_by: 'someone' } }) }).verdict).toBe('auto');
    expect(cannotServe({ book: book(), page: lite(), lane: { row: { adoption: { ocr_checked: 'checked 3 pages by eye' } } } })).toBeNull();
  });
  it('refuses a Flash-Lite page in a book the re-read cannot read (not visible) only when the gates let it through', () => {
    expect(cannotServe({ book: book({ language: 'German', visible: false }), page: lite(), lane: null })).toMatch(/visible books only/);
  });
  it('serves a tail over the ceiling on the requested pages instead of sending it to a person', () => {
    const v = judge({ book: book({ language: 'Polish', pipeline_auto: { status: 'failed' } }), page: lite({ ocr: { model: 'gemini-3-flash-preview', data: text } }), tail: 849 });
    expect(v).toMatchObject({ verdict: 'auto', scope: 'requested' });
    expect(judge({ book: book({ language: 'German' }), tail: 40 }).scope).toBeUndefined();
  });
  it('asks the re-read to admit a held book only for a hold outside its frame, on the requested pages only', () => {
    expect(readerHold(book())).toBe('scans-only-publish-7270');
    expect(readerHold(book({ pipeline_auto: { status: 'held', hold: { reason: 'translate-cli-7075' } } }))).toBeNull();
    expect(readerHold(book({ pipeline_auto: { status: 'complete' } }))).toBeNull();
    const args = rereadArgs({ id: 'b1', language: 'German' }, { maxPages: 5, first: ['p31', 'p33'], date: '2026-11-16', apply: true, readerHold: 'scans-only-publish-7270' });
    expect(args).toEqual(expect.arrayContaining(['--reader-hold=scans-only-publish-7270', '--first-only', '--first=p31,p33']));
    expect(rereadArgs({ id: 'b1', language: 'German' }, { maxPages: 5, date: '2026-11-16', apply: true })).not.toContain('--first-only');
  });
  it('never tells a reader the rest of a held book is underway: only the asked pages are served', () => {
    expect(underway({ translated: 5, note: null, reader_hold: null })).toBe(true);
    expect(underway({ translated: 5, note: null, reader_hold: 'scans-only-publish-7270' })).toBe(false);
    expect(underway({ translated: 5, note: 'OCR-first gate: x', reader_hold: null })).toBe(false);
    expect(underway({ translated: 0, ocr: 0, note: null, reader_hold: null })).toBe(false);
  });
  it('names the feedback rows behind every write, and passes them to the re-read', () => {
    expect(feedbackNote(new Set(['f1', 'f2']))).toBe('; from reader feedback f1, f2');
    expect(feedbackNote(new Set())).toBe('');
    expect(rereadArgs({ id: 'b1', language: 'German' }, { maxPages: 1, first: ['p1'], date: '2026-11-16', apply: true, note: 'from reader feedback f1' })).toContain('--reason-note=from reader feedback f1');
  });
  it('scopes to the requested pages and their neighbours by page number', () => {
    const pages = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => ({ id: `p${n}`, page_number: n }));
    expect([...scopeIds(pages, new Set(['p5']))].sort()).toEqual(['p3', 'p4', 'p5', 'p6', 'p7']);
    expect([...scopeIds(pages, new Set(['p1', 'p10']), 1)].sort()).toEqual(['p1', 'p10', 'p2', 'p9']);
  });
});

describe('a request open over a day with no English is named with its blocker (#406)', () => {
  const now = Date.parse('2026-11-16T12:00:00Z');
  const req = (id: string, hoursAgo: number, o = {}) => ({ row: { _id: id }, at: new Date(now - hoursAgo * 3_600_000), book: { id: `b-${id}`, title: `Book ${id}` }, page: { id: `pg-${id}`, page_number: 7 }, verdict: { verdict: 'auto', reason: null }, translated: false, ...o });

  it('names each request over the wait with its verdict reason or what the run said about its book', () => {
    const summary = { books: [{ book: 'b-a', note: 'OCR waits for a person: spread' }] };
    const lines = waitingLines({ now, summary, reqs: [req('a', 30), req('b', 50, { verdict: { verdict: 'refuse', reason: 'book is on pipeline hold' } }), req('c', 26)] });
    expect(lines.map((l: { id: string }) => l.id)).toEqual(['b', 'a', 'c']);
    expect(lines[1].line).toMatch(/^a Book a p7 \(30 h\) — OCR waits for a person: spread$/);
    expect(lines[0].line).toMatch(/refuse: book is on pipeline hold$/);
    expect(lines[2].line).toMatch(/not reached this run$/);
  });
  it('stays quiet under the wait, once the page has English, and within a day of naming it', () => {
    expect(waitingLines({ now, summary: { books: [] }, reqs: [req('a', WAIT_HOURS - 1), req('b', 40, { translated: true }), req('c', 40, { verdict: { verdict: 'done' } })] })).toEqual([]);
  });
  it('lists EVERY waiting request each time, oldest first, marking a "not yet" reply instead of hiding it (#406: 1 named of 9)', () => {
    const reqs = [req('a', 30), req('b', 346, { row: { _id: 'b', reply_sent_at: '2026-11-19T10:00:00Z' } }), req('c', 62, { row: { _id: 'c', reply_draft: 'Not yet.' } })];
    const lines = waitingLines({ now, summary: { books: [] }, reqs });
    expect(lines.map((l: { id: string }) => l.id)).toEqual(['b', 'c', 'a']);
    expect(lines[0].line).toMatch(/\[reader told "not yet" 2026-11-19\]$/);
    expect(lines[1].line).toMatch(/\[reply drafted\]$/);
  });
  it('sends the line at most once a day, whatever request came due, reading the old per-request state too', () => {
    const waiting = [{ id: 'a', hours: 30, line: 'a' }];
    expect(waitingDue({ now, waiting: [] })).toBe(false);
    expect(waitingDue({ now, waiting })).toBe(true);
    expect(waitingDue({ now, waiting, paged: { at: new Date(now - 3_600_000).toISOString() } })).toBe(false);
    expect(waitingDue({ now, waiting, paged: { at: new Date(now - 25 * 3_600_000).toISOString() } })).toBe(true);
    expect(waitingDue({ now, waiting, paged: { x: new Date(now - 25 * 3_600_000).toISOString(), y: new Date(now - 3_600_000).toISOString() } })).toBe(false);
  });
});

describe('the stall page (#8395)', () => {
  const now = Date.parse('2026-11-08T12:00:00Z');
  const run = (daysAgo: number, emailed = 0) => ({ at: new Date(now - daysAgo * 86_400_000).toISOString(), notify: { emailed } });
  const quiet = [run(3.5), run(2), run(1), run(0)];

  it('pages when requests are open and every run of the last 3 days emailed no one', () => {
    expect(STALL_DAYS).toBe(3);
    expect(stalled({ summaries: quiet, open: 12, now })).toBe(true);
  });
  it('stays quiet with no open request, after an email, before 3 days of runs, or within a day of the last page', () => {
    expect(stalled({ summaries: quiet, open: 0, now })).toBe(false);
    expect(stalled({ summaries: [run(3.5), run(2, 1), run(0)], open: 12, now })).toBe(false);
    expect(stalled({ summaries: [run(2), run(0)], open: 12, now })).toBe(false);
    expect(stalled({ summaries: quiet, open: 12, now, lastPagedAt: new Date(now - 3_600_000).toISOString() })).toBe(false);
    expect(stalled({ summaries: quiet, open: 12, now, lastPagedAt: new Date(now - 25 * 3_600_000).toISOString() })).toBe(true);
  });
  it('names each blocked book once, with its reason', () => {
    const summary = { books: [
      { book: 'b1', title: 'Symbolik', note: 'OCR-first gate: 3 page(s) still on Flash-Lite OCR', reread_skip: null },
      { book: 'b2', title: 'La Maddalena', note: 'OCR waits for a person: possible unsplit spreads' },
      { book: 'b3', title: 'Libro', note: null, lite_waiting: '9 page(s) still on Flash-Lite OCR', reread_skip: 'the re-read serves Latin, German and French print, not Italian' },
      { book: 'b4', title: 'Done', note: null, translated: 5 },
    ] };
    const reqs = [
      { row: { _id: 'r1' }, book: { id: 'b5', title: 'Stolp' }, verdict: { verdict: 'human', reason: 'book tail 824 pages > ceiling 800' } },
      { row: { _id: 'r2' }, book: { id: 'b2', title: 'La Maddalena' }, verdict: { verdict: 'auto' } },
    ];
    const lines = blockers(summary, reqs);
    expect(lines).toHaveLength(4);
    expect(lines[2]).toMatch(/Libro — 9 page\(s\).*\(the re-read serves .* not Italian\)/);
    expect(lines[3]).toBe('Stolp — human: book tail 824 pages > ceiling 800');
  });
});

describe('reader-request-lane', () => {
  it('parses the page URL a request carries, with or without host and query', () => {
    expect(parseRequestUrl('https://sourcelibrary.org/book/abc/page/def?x=1')).toEqual({ bookRef: 'abc', pageId: 'def' });
    expect(parseRequestUrl('/book/abc/page/def#t')).toEqual({ bookRef: 'abc', pageId: 'def' });
    expect(parseRequestUrl('/book/abc')).toBeNull();
    expect(parseRequestUrl(undefined)).toBeNull();
    expect(parseRequestUrl('/book/abc/page/%E0%A4%A')).toBeNull(); // a public write: a bad escape must not throw
  });

  describe('a request on a Siku-held book (#7690)', () => {
    const held = (reason: string, o = {}) => ({ id: 'b1', visible: true, pages_count: 171, pipeline_auto: { status: 'held', hold: { reason } }, ...o });
    const page = { id: 'p1', page_number: 6, page_type: 'text', ocr: { data: '欽定四庫全書 類說卷三十三 '.repeat(5) } };
    const judge = (o: Record<string, unknown>) => judgeRequest({ page, tail: 171, ceiling: BOOK_CEILING, ...o });

    it('is queued for the Siku lane, under every hold that lane owns, and never worked here', () => {
      for (const r of ['paddle-zh-5600-ocr-only', 'gpu-backlog-5660', 'zh-histories-7546']) {
        expect(judge({ book: held(r) }).verdict).toBe('siku');
      }
    });
    it('is served HERE on the asked pages while the Siku lane is paused: a request does not wait on a stopped lane (#406)', () => {
      const v = judge({ book: held('paddle-zh-5600-ocr-only'), sikuPaused: 'STOP: spot check' });
      expect(v.verdict).toBe('auto');
      // The held book is scoped to the asked pages (READER OVERRIDE): the hold stays and the rest of the book waits.
      expect(readerHold(held('paddle-zh-5600-ocr-only'))).toBe('paddle-zh-5600-ocr-only');
      expect(judge({ book: held('gpu-backlog-5660') }).verdict).toBe('siku');
      // Paused, a page with no OCR is OCRed here first, like any other held book's.
      expect(judge({ book: held('paddle-zh-5600-ocr-only'), page: { ...page, ocr: {} }, sikuPaused: 'STOP: x' }).verdict).toBe('auto');
    });
    it('still refuses a hold that is not a lane\'s, and a dark Siku book', () => {
      expect(judge({ book: held('jabir-ocr-gate-7341') })).toMatchObject({ verdict: 'refuse', reason: 'book is on pipeline hold' });
      expect(judge({ book: held('paddle-zh-5600-ocr-only', { visible: false, hidden_reason: 'duplicate' }) }).verdict).toBe('refuse');
    });
    it('refuses a Siku page with no OCR, because that lane does not OCR; another lane\'s book still OCRs first', () => {
      const noOcr = { ...page, ocr: {} };
      expect(judge({ book: held('paddle-zh-5600-ocr-only'), page: noOcr }).verdict).toBe('refuse');
      expect(judge({ book: held('scans-only-publish-7176'), page: noOcr }).verdict).toBe('auto');
    });
    it('answers a Siku page that already has English, and sends a repeat to a person, as for any book', () => {
      expect(judge({ book: held('gpu-backlog-5660'), page: { ...page, translation: { data: 'x'.repeat(40) } } }).verdict).toBe('done');
      expect(judge({ book: held('gpu-backlog-5660'), repeat: 'repeat: x' }).verdict).toBe('human');
    });
  });

  it('allows only waiting-for-a-lane holds, never a containment', () => {
    expect(LANE_HOLDS).toContain('ocr-flash-cli-7075');
    expect(LANE_HOLDS).toContain('translate-cli-7075');
    // #406: holds that wait for a decision on a lane are overridden for the asked pages; a containment never is.
    expect(LANE_HOLDS).toContain('paddle-print-6101');
    expect(LANE_HOLDS).toContain('scans-only-publish-7270');
    expect(LANE_HOLDS).not.toContain('wrong-leaf-contain-627');
    for (const r of LANE_HOLDS) expect(r).not.toMatch(/contain|invent|wrong-leaf|awaits|fabricat|poison/);
  });

  it('puts the requested pages first and keeps the rest in order', () => {
    const pages = [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }, { id: 'p4' }];
    expect(requestedFirst(pages, new Set(['p3'])).map((p: { id: string }) => p.id)).toEqual(['p3', 'p1', 'p2', 'p4']);
  });

  it('takes the title from the request prompt, shortened at the first sentence when long', () => {
    expect(requestTitle('Translation requested for "Turris Babel" (page 101)')).toBe('Turris Babel');
    expect(requestTitle('no title here')).toBe('the book');
    const long = `${'A'.repeat(50)}. ${'B'.repeat(50)}`;
    expect(requestTitle(`Translation requested for "${long}" (page 1)`)).toBe('A'.repeat(50));
  });

  it('says the book is done, or underway only when the lane is on it, and links other editions only when not done', () => {
    const base = { title: 'T', pageNumber: 9 };
    expect(replyText({ ...base, bookDone: true, editions: [{ year: 1584, url: 'u' }] })).toBe('The page you asked about in "T" (page 9) now has an English translation. The whole book now has an English translation.');
    expect(replyText({ ...base, bookDone: false, underway: false })).toBe('The page you asked about in "T" (page 9) now has an English translation.');
    expect(replyText({ ...base, bookDone: false, underway: true, alsoPages: [19] })).toMatch(/Page 19, which you also asked about, is translated too\. We are transcribing and translating the rest/);
    expect(replyText({ ...base, bookDone: false, editions: [{ year: 1584, url: 'a' }, { year: 1637, url: 'b' }] })).toMatch(/Other editions of the same work are already readable in English: 1584 \(a\) and 1637 \(b\)\./);
  });
});

describe('the re-read takes a reader\'s asked page outside the interior (#406: p9 of a 557-page book, "queue empty")', () => {
  it('keeps the 15%-95% rule for a sweep, and lifts it for pages named in --first only', () => {
    expect(isInterior(9, 557)).toBe(false);
    expect(inCorrectFrame({ id: 'p9', page_number: 9 }, 557)).toBe(false);
    expect(inCorrectFrame({ id: 'p9', page_number: 9 }, 557, new Set(['p9']))).toBe(true);
    expect(inCorrectFrame({ id: 'p10', page_number: 10 }, 557, new Set(['p9']))).toBe(false);
    expect(inCorrectFrame({ id: 'p200', page_number: 200 }, 557, new Set(['p9']))).toBe(true);
  });
});

describe('a requested page whose earlier English was refused is retried (#406: the Dutch p593, health_blocked collapsed)', () => {
  it('relaxes the health stamp for the requested ids and output-side reasons only', () => {
    const m = untranslatedMatch('b1', new Set(['p593']));
    expect(m.book_id).toBe('b1');
    expect(m['translation.health_blocked']).toBeUndefined();
    expect(m.$and[0].$or).toEqual([{ 'translation.health_blocked': { $exists: false } }, { id: { $in: ['p593'] }, 'translation.health_blocked': { $in: RETRY_HEALTH } }]);
    expect(m.$or).toBeDefined();   // still only pages with no English
    expect(RETRY_HEALTH).toContain('collapsed');
    for (const src of ['illegible_source', 'translate_gate', 'truncated']) expect(RETRY_HEALTH).not.toContain(src);
  });
  it('keeps every stamped page out when nothing was requested', () => {
    expect(untranslatedMatch('b1').$and[0].$or).toEqual([{ 'translation.health_blocked': { $exists: false } }]);
  });
});

describe('a work verdict that ends with no command says why (#406: no command was ever logged for the Dutch book)', () => {
  const ocr = { data: Array.from({ length: 60 }, (_, i) => `woord${i} schip${i}`).join(' ') };
  it('names each asked page\'s reason', () => {
    const why = askedWhy([
      { id: 'a', page_number: 593, translation: { health_blocked: 'collapsed' }, ocr },
      { id: 'b', page_number: 678 },
      { id: 'c', page_number: 12, translation: { health_blocked: 'illegible_source' }, ocr },
      { id: 'd', page_number: 13, translation: { data: 'An English page, long enough to count.' }, ocr },
      { id: 'e', page_number: 14 },
    ], { ledger: new Set(['b']), inScope: (p: { id: string }) => p.id !== 'e' });
    expect(why).toMatch(/p593: its earlier English was refused \(collapsed\)/);
    expect(why).toMatch(/p678: tried by this lane in the last 24 h and not written/);
    expect(why).toMatch(/p12: .*health_blocked: illegible_source/);
    expect(why).not.toMatch(/p13/);
    expect(why).toMatch(/p14: outside the pages/);
  });
  it('the backstop: a worked book with nothing written and no note gets one, so WAITING and STALL can name it', () => {
    expect(silentOutcome({ ocr: 0, translated: 0, note: null, stopped: null, ran: 0 })).toMatch(/no command ran/);
    expect(silentOutcome({ ocr: 0, translated: 0, note: null, stopped: null, ran: 2 })).toMatch(/ran 2 command/);
    expect(silentOutcome({ ocr: 0, translated: 3, ran: 2 })).toBeNull();
    expect(silentOutcome({ note: 'OCR waits for a person', ran: 0 })).toBeNull();
    expect(silentOutcome({ done_already: true, ran: 0 })).toBeNull();
    const reqs = [{ row: { _id: 'f1' }, at: '2026-11-17T22:10:00Z', book: { id: 'b1', title: 'Historie' }, page: { page_number: 593 }, verdict: { verdict: 'auto' } }];
    const lines = waitingLines({ reqs, summary: { books: [{ book: 'b1', note: silentOutcome({ ran: 0 }) }] }, now: Date.parse('2026-11-20T11:05:00Z') });
    expect(lines[0].line).toMatch(/p593 .* — worked, but no command ran/);
  });
});

describe('a requested page tried and not written is retried once a day, afresh (#406: Ambones p16 waited 118 h)', () => {
  const now = Date.parse('2026-11-26T12:00:00Z');
  const row = (page_id: string, hoursAgo: number) => ({ page_id, at: new Date(now - hoursAgo * 3_600_000).toISOString() });
  it('lets an asked page through after RETRY_ASKED_HOURS, keeps it out before, and keeps unasked pages out for good', () => {
    expect(RETRY_ASKED_HOURS).toBe(24);
    const { skip, retry } = ledgerSkip([row('asked-old', 118), row('asked-new', 3), row('other', 500)], { asked: new Set(['asked-old', 'asked-new']), now });
    expect([...retry]).toEqual(['asked-old']);
    expect([...skip].sort()).toEqual(['asked-new', 'other']);
  });
  it('judges a page by its LAST try', () => {
    const { skip, retry } = ledgerSkip([row('p', 118), row('p', 2)], { asked: new Set(['p']), now });
    expect(retry.size).toBe(0);
    expect(skip.has('p')).toBe(true);
  });
  it('the retry reads afresh: the kept read is the one that was refused', () => {
    const lane = { engine: 'gemini-3.8-flash+agy-cli', reader: 'scripts/batch/cli-translate.mjs', model: 'gemini-3.8-flash', row: { per_call: 4 } };
    expect(readerArgs(lane, { ids: 'i', dir: 'd', job: 'j', fresh: true })).toContain('--fresh');
    expect(readerArgs(lane, { ids: 'i', dir: 'd', job: 'j' })).not.toContain('--fresh');
    expect(readerArgs({ ...lane, row: null }, { ids: 'i', dir: 'd', job: 'j', fresh: true })).toContain('--fresh');
  });
  it('retries the neighbour door\'s output-side refusals (#406: Krug p87, absorbs-neighbour)', () => {
    expect(RETRY_HEALTH).toEqual(expect.arrayContaining(['absorbs-neighbour', 'neighbour-leak']));
  });
});

describe('alreadyTold (#406)', () => {
  it('a "not yet" sent before the English landed does not stop the mail', async () => {
    const { alreadyTold } = await import('../../scripts/batch/reader-request-lane.mjs');
    expect(alreadyTold({ reply_sent_at: new Date('2026-11-19T12:12:21Z') }, { translation: { updated_at: new Date('2026-11-26T11:27:05Z') } })).toBe(false);
  });
  it('a reply after the English, or with the English undated, does', async () => {
    const { alreadyTold } = await import('../../scripts/batch/reader-request-lane.mjs');
    expect(alreadyTold({ reply_sent_at: '2026-11-27T00:00:00Z' }, { translation: { updated_at: '2026-11-26T11:27:05Z' } })).toBe(true);
    expect(alreadyTold({ reply_sent_at: '2026-11-19T00:00:00Z' }, { translation: {} })).toBe(true);
  });
  it('no reply yet: not told', async () => {
    const { alreadyTold } = await import('../../scripts/batch/reader-request-lane.mjs');
    expect(alreadyTold({}, { translation: { updated_at: '2026-11-26T11:27:05Z' } })).toBe(false);
  });
});

describe('a refused page gets its router cell\'s route (#1346)', () => {
  const page = (script: string) => ({ id: 'p7', page_number: 7, ocr: { model: 'gemini-3.1-flash-lite', data: `<script>${script}</script>\nशिव` } });
  const sanskrit = { id: 'b1', language: 'Sanskrit' };
  const table = (rows: Array<Record<string, unknown>>) => ({ name: 't', rows: new Map(rows.map((r) => [r.id as string, r])) });
  const live = table([
    { id: 'sanskrit-lite/manuscript', decision: 'UNTESTED (manuscript)', bound_route: null },
    { id: 'sanskrit-lite/print', decision: 'keep (k/n)', bound_route: 'lite' },
    { id: 'arabic-lite/print', decision: 'switch', bound_route: 'opus' },
    { id: 'persian-lite/print', decision: 'switch', bound_route: 'agy-flash-low' },
  ]);

  it('names the cell from the language and the stored read\'s script tag', () => {
    expect(pageCell(sanskrit, page('handwritten'))).toBe('sanskrit-lite/manuscript');
    expect(pageCell(sanskrit, page('mixed'))).toBe('sanskrit-lite/manuscript');
    expect(pageCell(sanskrit, page('printed'))).toBe('sanskrit-lite/print');
    expect(pageCell({ language: 'Arabic; Persian' }, { ocr: { data: 'x' } })).toBe('arabic-lite/unknown');
  });
  it('an UNTESTED cell (sanskrit-lite/manuscript) gets agy, then an Opus read where agy fails the check', () => {
    expect(refusedRoute({ book: sanskrit, page: page('handwritten'), table: live })).toMatchObject({ cell: 'sanskrit-lite/manuscript', readers: ['agy', 'opus'], route: `${AGY_ROUTE}>opus-check>opus>opus-check`, bound: null });
  });
  it('a cell bound to the draft the gate refuses (lite) gets the untested route, and says why', () => {
    const r = refusedRoute({ book: sanskrit, page: page('print'), table: live });
    expect(r).toMatchObject({ readers: ['agy', 'opus'], bound: 'lite' });
    expect(r.why).toMatch(/binds lite, which this lane does not run/);
  });
  it('a cell bound to a route this lane runs gets that route alone, checked', () => {
    expect(refusedRoute({ book: { language: 'Arabic' }, page: page('print'), table: live })).toMatchObject({ readers: ['opus'], route: 'opus>opus-check', bound: 'opus' });
    expect(refusedRoute({ book: { language: 'Persian' }, page: page('print'), table: live })).toMatchObject({ readers: ['agy'], route: `${AGY_ROUTE}>opus-check` });   // bound to flash-low, read by the model that runs (v3 #1472)
    expect(Object.keys(RUNNABLE_ROUTES)).toEqual(expect.arrayContaining(['agy-flash-low', AGY_ROUTE, 'opus']));
  });
  it('a page with no cell in the table gets the untested route', () => {
    expect(refusedRoute({ book: { language: 'Geez' }, page: page('handwritten'), table: live })).toMatchObject({ readers: ['agy', 'opus'], why: expect.stringMatching(/^no cell geez-lite\/manuscript/) });
  });
  it('the live table still has sanskrit-lite/manuscript unbound (a router change would change this route: re-read #1346)', async () => {
    const { loadCurrentTable } = await import('../../scripts/lib/router-binding.mjs');
    expect(refusedRoute({ book: sanskrit, page: page('handwritten'), table: loadCurrentTable() }).readers).toEqual(['agy', 'opus']);
  });
});
