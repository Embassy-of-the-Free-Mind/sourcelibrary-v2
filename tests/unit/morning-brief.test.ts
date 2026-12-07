/**
 * The brief block on /admin/work (#404): briefSections() turns the `brief:latest` document into the three parts.
 * Read both ways: a full queue and an empty one, broke items owned and unowned and none, stage counts present and
 * missing, a fresh document and one past two hours, no document. The fixture is trimmed from the live brief of
 * 2026-11-16 (situation.mjs --brief --json); briefDoc() is the push side's redaction.
 */
import { describe, it, expect } from 'vitest';
import { briefSections, fineLines, refHref, waitingNotInQueue, type BriefDoc } from '@/lib/morning-brief';
import type { WaitingItem } from '@/lib/work-board';
import { briefDoc, briefOf, formatBrief } from '../../scripts/maintenance/situation.mjs';

const NOW = new Date('2026-11-16T09:30:00Z');
const V2 = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/issues';
const V3 = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3/issues';

const doc = (o: Partial<BriefDoc> = {}): BriefDoc => ({
  _id: 'brief:latest',
  generated_at: '2026-11-16T09:05:35.036Z',
  needs: [{ title: 'Withhold the served English across the Hebrew manuscript cell', default: 'yes', ref: 'v2#8632' }],
  queue: [
    { title: 'Withhold the served English across the Hebrew manuscript cell', default: 'yes', ref: 'v2#8632' },
    { title: 'Four security steps from the 2026-11-12 audit', default: 'default in DECISIONS-PENDING (security: not sent)', ref: 'v3#90' },
    { title: 'Reader email "pick up where you left off"', default: 'read the letter in v3 #145, merge #120', ref: 'v3#77' },
    { title: 'A row with no issue', default: 'no default stated', ref: null },
  ],
  job_questions: 378,
  broke: [
    { what: 'alarm: gex45-1 / 86% full', owner: null },
    { what: 'main: syriac-kraken-relaunch IDLE 7 DAYS', owner: '#4883' },
    { what: 'gex45: job x dead', owner: 'job ocr-sweep-12' },
  ],
  fine: {
    day: '2026-11-15', ocr_pages: 110393, translated_pages: 19438, enrich_books: 0, ft_books: 2908,
    qa_books: 0, qa_last: '2026-11-16', done_books: 1533, done_delta: 190,
    pools: [{ pool: 'default', left: 0.1338 }, { pool: 'james', left: 0.522 }],
    accounts: [{ who: 'team', week: 91 }, { who: 'derek', week: 64 }],
    spend: { day: '2026-11-15', paid_usd: 11.41, status: 'FAIL' },
    dial: { paused: false, daily_budget_usd: 0 },
  },
  ...o,
});

describe('briefSections (#404)', () => {
  it('no document reads "brief not pushed yet", never an empty brief', () => {
    expect(briefSections(null, NOW)).toEqual({ state: 'missing', why: 'brief not pushed yet' });
  });

  it('needs you: every queue row (not the phone three), each with its default and its issue link', () => {
    const s = briefSections(doc(), NOW);
    if (s.state !== 'ok') throw new Error('expected ok');
    expect(s.needs).toHaveLength(4);
    expect(s.needs![0]).toEqual({ title: expect.stringMatching(/^Withhold/), default: 'yes', ref: 'v2#8632', href: `${V2}/8632` });
    expect(s.needs![1].href).toBe(`${V3}/90`);
    expect(s.needs![3]).toMatchObject({ ref: null, href: null });
    expect(s.job_questions).toBe(378);
  });

  it('an empty queue is an empty list; an unread queue is null, so the page says unread rather than nothing', () => {
    const empty = briefSections(doc({ queue: [] }), NOW);
    const unread = briefSections(doc({ queue: null }), NOW);
    expect(empty.state === 'ok' && empty.needs).toEqual([]);
    expect(unread.state === 'ok' && unread.needs).toBeNull();
  });

  it('a document from before `queue` existed falls back to the phone three', () => {
    const d = doc(); delete d.queue;
    const s = briefSections(d, NOW);
    expect(s.state === 'ok' && s.needs?.length).toBe(1);
  });

  it('broke: every item, owner linked, NO OWNER counted; none is an empty list', () => {
    const s = briefSections(doc(), NOW);
    if (s.state !== 'ok') throw new Error('expected ok');
    expect(s.broke).toHaveLength(3);
    expect(s.unowned).toBe(1);
    expect(s.broke[0]).toEqual({ what: 'alarm: gex45-1 / 86% full', owner: null, href: null });
    // A bare registry number is a v2 issue more often than not: shown, not linked.
    expect(s.broke[1]).toMatchObject({ owner: '#4883', href: null });
    expect(briefSections(doc({ broke: [{ what: 'x', owner: 'v2#4883' }] }), NOW)).toMatchObject({ broke: [{ href: `${V2}/4883` }] });
    expect(s.broke[2]).toMatchObject({ owner: 'job ocr-sweep-12', href: null });
    const none = briefSections(doc({ broke: [] }), NOW);
    expect(none.state === 'ok' && [none.broke, none.unowned]).toEqual([[], 0]);
  });

  it('fine: yesterday per stage, pools, Claude weeks, spend and the dial', () => {
    const s = briefSections(doc(), NOW);
    if (s.state !== 'ok') throw new Error('expected ok');
    expect(s.fine).toEqual([
      'Yesterday (11-15): OCR 110K pages · translated 19K pages · enriched 0 books · FT 2,908 books · QA 0 books (last 11-16) · finished +190 books',
      'agy week left: default 13%, james 52%',
      'Claude week used: team 91%, derek 64%',
      'Paid 11-15: $11.41 (spend check FAIL) · dial $0/day',
    ]);
  });

  it('fine: missing stage counts read "?", missing pools/accounts/spend say unread', () => {
    const lines = fineLines({ day: null, ocr_pages: null, translated_pages: null, enrich_books: null, ft_books: null, qa_books: null, qa_last: null, done_books: null, done_delta: null, spend: null, dial: null });
    expect(lines[0]).toBe('Yesterday: OCR ? pages · translated ? pages · enriched ? books · FT ? books · QA ? books · finished ? books');
    expect(lines.slice(1)).toEqual(['agy pools: unread', 'Claude accounts: unread', 'Paid spend: unread · dial $?/day']);
    expect(fineLines(undefined)).toEqual(['Yesterday: not in the document.']);
  });

  it('age: fresh under two hours, red past it', () => {
    const fresh = briefSections(doc(), NOW);
    const old = briefSections(doc({ generated_at: '2026-11-16T07:00:00Z' }), NOW);
    expect(fresh.state === 'ok' && [fresh.age_min, fresh.stale]).toEqual([24, false]);
    expect(old.state === 'ok' && [old.age_min, old.stale]).toEqual([150, true]);
  });
});

describe('refHref', () => {
  it('v2#N to v2, v3#N to v3; a bare #N (v2 or v3?) and anything else no link', () => {
    expect(refHref('v2#8551')).toBe(`${V2}/8551`);
    expect(refHref('#404')).toBeNull();
    expect(refHref('v3#90')).toBe(`${V3}/90`);
    expect(refHref('job brief-page-404')).toBeNull();
    expect(refHref(null)).toBeNull();
  });
});

describe('one list of what waits on Derek (#404 item 3)', () => {
  const w = (n: number, repo = V2): WaitingItem => ({ issue: { number: n, title: null, url: `${repo}/${n}`, closed: false }, line: 'DECISION: x', default: null, url: '', at: '2026-11-16T08:00:00Z' });
  it('a waiting row on an issue the queue names is shown once, under Needs you', () => {
    const s = briefSections(doc(), NOW);
    const { rest, above } = waitingNotInQueue([w(8632), w(1234), w(90, V3)], s);
    expect(rest.map(x => x.issue.number)).toEqual([1234]);
    expect(above).toBe(2);
  });
  it('same number on the other repo is a different issue; no brief leaves the list whole', () => {
    expect(waitingNotInQueue([w(90)], briefSections(doc(), NOW)).rest).toHaveLength(1);
    expect(waitingNotInQueue([w(8632)], briefSections(null, NOW))).toEqual({ rest: [w(8632)], above: 0 });
  });
});

describe('the push side (situation.mjs)', () => {
  const s = {
    generated_at: '2026-11-16T09:05:35.036Z', boxes: [], decisions: [], stalls: [], alarms: [], pools: [], dial: null, rate: null,
    accounts: [{ email: 'someone.long@example.com', ok: false, week: null }],
    ops: { openDecisionRows: [
      { title: 'One (v2#1)', default: 'yes.' }, { title: 'Two (v3#2)', default: 'no.' }, { title: 'Three (#3)', default: 'maybe.' },
      { title: 'Rotate the leaked token (v3#4)', default: 'rotate it now, mail ops@example.org.' },
    ] },
  };
  it('changes taken after a read are their own block: meaning, undo, issue; a security row is not sent (v3#1718)', () => {
    expect(formatBrief(briefOf(s, {}))).not.toContain('DECIDED FOR YOU');
    const decided = [
      { box: 'gex45', day: '2026-11-15', job: 'j1', text: 'readers no longer see machine English on six books — undo: restore per page id (#437)' },
      { box: 'main', day: '2026-11-15', job: 'j1', text: 'readers no longer see machine English on six books — undo: restore per page id (#437)' },
      { box: 'main', day: '2026-11-16', job: 'j2', text: 'the leaked token no longer opens the store — undo: put key abc back (#4)' },
    ];
    const b = briefOf({ ...s, decided }, {});
    expect(b.decided).toEqual([
      { day: '2026-11-15', what: 'readers no longer see machine English on six books', undo: 'restore per page id', ref: '#437' },
      { day: '2026-11-16', what: 'a security change (not sent)', undo: null, ref: '#4' },
    ]);
    const text = formatBrief(b);
    expect(text).toContain('DECIDED FOR YOU (2; made after an independent read, nothing to answer):');
    expect(text).toContain('- readers no longer see machine English on six books · undo: restore per page id (#437)');
    expect(text).not.toContain('abc');
    expect(text.indexOf('DECIDED FOR YOU')).toBeLessThan(text.indexOf('BROKE'));
  });
  it('briefOf keeps the phone three and adds the whole queue, security rows title only', () => {
    const b = briefOf(s, {});
    expect(b.needs).toHaveLength(3);
    expect(b.queue).toHaveLength(4);
    expect(b.queue[3]).toEqual({ title: 'Rotate the leaked token', default: 'default in DECISIONS-PENDING (security: not sent)', ref: 'v3#4' });
    // The phone text is unchanged by the new field.
    expect(formatBrief(b)).not.toContain('Rotate');
  });
  it('briefDoc shortens every address and stamps generated_at', () => {
    const d = briefDoc(briefOf(s, {}));
    expect(d._id).toBe('brief:latest');
    expect(d.generated_at).toEqual(new Date('2026-11-16T09:05:35.036Z'));
    expect(JSON.stringify(d)).not.toMatch(/@example\.(com|org)/);
    expect(d.broke[0].what).toBe('Claude account someo@example unreadable');
  });
  it('no ops repo: queue is null, not empty', () => {
    expect(briefOf({ ...s, ops: { dir: null } }, {}).queue).toBeNull();
  });
});
