/**
 * #77 item 2: who gets the "pick up where you left off" note, and what it says.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { pickUpCandidate, isSendableAddress, type ReadingRow } from '@/lib/pick-up-cohort';
import { renderPickUpEmail, shortBookTitle } from '@/lib/email-templates';

const NOW = new Date('2026-11-12T12:00:00Z');
const daysAgo = (n: number, plusMs = 0) => new Date(NOW.getTime() - n * 864e5 + plusMs);
const row = (o: Partial<ReadingRow>): ReadingRow => ({
  user_id: 'u1', book_id: 'b1', last_page_number: 14, started_at: daysAgo(10), updated_at: daysAgo(10, 20 * 60e3), tenantId: null, ...o,
});

describe('pickUpCandidate', () => {
  it('picks a reader whose first read was 7-14 days ago and who has not read since', () => {
    const r = pickUpCandidate([row({})], NOW);
    expect(r).toMatchObject({ ok: true, book_id: 'b1', page: 14 });
  });

  it('skips a first read newer than 7 days or older than 14', () => {
    expect(pickUpCandidate([row({ started_at: daysAgo(6), updated_at: daysAgo(6) })], NOW)).toEqual({ ok: false, skip: 'outside-window' });
    expect(pickUpCandidate([row({ started_at: daysAgo(15), updated_at: daysAgo(15) })], NOW)).toEqual({ ok: false, skip: 'outside-window' });
  });

  it('judges the window by the FIRST read, not the latest row', () => {
    const rows = [row({ started_at: daysAgo(40), updated_at: daysAgo(40) }), row({ book_id: 'b2' })];
    expect(pickUpCandidate(rows, NOW)).toEqual({ ok: false, skip: 'outside-window' });
  });

  it('skips a reader who came back more than 24h after the first read', () => {
    const rows = [row({}), row({ book_id: 'b2', started_at: daysAgo(3), updated_at: daysAgo(3) })];
    expect(pickUpCandidate(rows, NOW)).toEqual({ ok: false, skip: 'returned' });
  });

  it('treats a second book inside 24h as the same visit and names the LAST one', () => {
    const rows = [row({}), row({ book_id: 'b2', last_page_number: 3, started_at: daysAgo(10, 2 * 3600e3), updated_at: daysAgo(10, 3 * 3600e3) })];
    expect(pickUpCandidate(rows, NOW)).toMatchObject({ ok: true, book_id: 'b2', page: 3 });
  });

  it('a return to a partner reading room is still a return', () => {
    const rows = [row({}), row({ tenantId: 'bph', started_at: daysAgo(2), updated_at: daysAgo(2) })];
    expect(pickUpCandidate(rows, NOW)).toEqual({ ok: false, skip: 'returned' });
  });

  it('never names a book read only inside a partner reading room', () => {
    expect(pickUpCandidate([row({ tenantId: 'bph' })], NOW)).toEqual({ ok: false, skip: 'reading-room-only' });
    const mixed = [row({ tenantId: 'bph', book_id: 'room', updated_at: daysAgo(10, 5 * 3600e3) }), row({ book_id: 'open' })];
    expect(pickUpCandidate(mixed, NOW)).toMatchObject({ ok: true, book_id: 'open' });
  });

  it('skips a row with no usable page', () => {
    expect(pickUpCandidate([row({ last_page_number: null })], NOW)).toEqual({ ok: false, skip: 'no-page' });
    expect(pickUpCandidate([row({ last_page_number: 0 })], NOW)).toEqual({ ok: false, skip: 'no-page' });
  });

  it('no rows is not a candidate', () => {
    expect(pickUpCandidate([], NOW)).toEqual({ ok: false, skip: 'no-rows' });
  });
});

describe('isSendableAddress', () => {
  it('refuses test artifacts and malformed addresses', () => {
    expect(isSendableAddress('reader@gmail.com')).toBe(true);
    for (const bad of ['', null, 'nope', 'a@example.com', 'a@sub.example.com', 'a@thing.test', 'a@x.invalid']) {
      expect(isSendableAddress(bad)).toBe(false);
    }
  });
});

const INPUT = {
  firstName: 'Ada',
  book: { title: 'The Key of Solomon', author: 'Pseudo-Solomon', year: 1601, url: 'https://sourcelibrary.org/book/key/page-number/6' },
  page: 6,
  firstReadAt: new Date('2026-10-30T09:00:00Z'),
  related: [
    { title: 'Three Books of Occult Philosophy', author: 'Agrippa', year: 1550, url: 'https://sourcelibrary.org/book/agrippa' },
    { title: 'Disquisitionum magicarum', author: 'Unknown', year: null, url: 'https://sourcelibrary.org/book/delrio' },
  ],
  unsubscribeUrl: 'https://sourcelibrary.org/email/unsubscribe?u=abc&t=def',
};

describe('renderPickUpEmail', () => {
  it('names the book, the page and the date, in the subject and both bodies', () => {
    const r = renderPickUpEmail(INPUT);
    expect(r.subject).toBe('Page 6 of The Key of Solomon');
    for (const body of [r.text, r.html]) {
      expect(body).toContain('The Key of Solomon');
      expect(body).toContain('stopped at page 6');
      expect(body).toContain('On 30 October');
      expect(body).toContain('https://sourcelibrary.org/book/key/page-number/6');
      expect(body).toContain('https://sourcelibrary.org/book/agrippa');
      expect(body).toContain('https://sourcelibrary.org/book/delrio');
    }
  });

  it('carries the unsubscribe link in both bodies and refuses to render without one', () => {
    const r = renderPickUpEmail(INPUT);
    expect(r.text).toContain(INPUT.unsubscribeUrl);
    expect(r.html).toContain('https://sourcelibrary.org/email/unsubscribe?u=abc&amp;t=def');
    expect(() => renderPickUpEmail({ ...INPUT, unsubscribeUrl: '' })).toThrow(/unsubscribeUrl/);
  });

  it('does not use the broadcast merge tag: a single send would print it literally', () => {
    expect(renderPickUpEmail(INPUT).html).not.toContain('RESEND_UNSUBSCRIBE_URL');
  });

  it('requires exactly two related books and a real page', () => {
    expect(() => renderPickUpEmail({ ...INPUT, related: INPUT.related.slice(0, 1) })).toThrow(/two related/);
    expect(() => renderPickUpEmail({ ...INPUT, page: 0 })).toThrow(/page/);
  });

  it('greets without a name, and does not print an unknown author', () => {
    const r = renderPickUpEmail({ ...INPUT, firstName: '' });
    expect(r.text.startsWith('Hello,\n')).toBe(true);
    expect(r.text).not.toContain('Unknown');
  });

  it('escapes a title in the HTML', () => {
    const r = renderPickUpEmail({ ...INPUT, book: { ...INPUT.book, title: 'A <b>bold</b> & "quoted" title' } });
    expect(r.html).not.toContain('<b>bold</b>');
    expect(r.html).toContain('&lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot;');
  });

  it('shortens a long early-modern title at a word boundary', () => {
    const long = 'De occulta philosophia libri tres, in quibus continentur omnia quae ad magiam naturalem, coelestem et ceremonialem pertinent, nunc primum in lucem editi';
    const s = shortBookTitle(long, 60);
    expect(s.length).toBeLessThanOrEqual(61);
    expect(s.endsWith('…')).toBe(true);
    expect(long.startsWith(s.slice(0, -1))).toBe(true);
    expect(shortBookTitle('Short title')).toBe('Short title');
  });
});

describe('the send script', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'scripts/maintenance/pick-up-where-you-left-off.ts'), 'utf8');

  it('sends only behind --send or --test', () => {
    expect(src).toContain("const doSend = args.includes('--send');");
    expect(src).toMatch(/if \(!sending\) \{[\s\S]*?return;\s*\}[\s\S]*resend\.emails\.send/);
  });

  it('skips opted-out accounts and Resend unsubscribes, and claims the ledger row before sending', () => {
    expect(src).toContain('wantsDigest(u)');
    expect(src).toContain('listResendUnsubscribed()');
    expect(src.indexOf("status: 'claimed'")).toBeLessThan(src.lastIndexOf('resend.emails.send'));
    expect(src).toContain("'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'");
  });

  it('is not on any crontab', () => {
    for (const f of ['infrastructure/hetzner-crontab', 'infrastructure/l7a-crontab', 'infrastructure/cloudlayer-crontab', 'infrastructure/gex45-crontab', 'scripts/workers/crontab.conf', 'scripts/workers/crontab.production', 'vercel.json']) {
      const p = path.join(__dirname, '..', '..', f);
      if (fs.existsSync(p)) expect(fs.readFileSync(p, 'utf8')).not.toContain('pick-up-where-you-left-off');
    }
  });
});
