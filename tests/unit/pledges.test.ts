import { describe, it, expect } from 'vitest';
import { parsePledge, buildPledgeAlert, pledgeMeaning, PLEDGE_RUNGS, PLEDGE_DEFAULT_AMOUNT, PLEDGE_MAX_AMOUNT } from '@/lib/pledges';
import { ALLOWED_EVENTS, ALLOWED_PROPS } from '@/lib/analytics-event-allowlist';

const good = {
  amount: 1000,
  frequency: 'once',
  route: 'us',
  purpose: 'scholars',
  name: '  Ada Reader ',
  email: ' Ada@Example.org ',
  note: ' For the Hermetica. ',
  listName: false,
  variant: 'renaissance',
};

describe('parsePledge', () => {
  it('accepts a full pledge and normalises the person, not the promise', () => {
    const r = parsePledge(good);
    expect(r).toEqual({
      ok: true,
      pledge: {
        amount: 1000,
        currency: 'USD',
        frequency: 'once',
        purpose: 'scholars',
        purpose_other: null,
        name: 'Ada Reader',
        email: 'ada@example.org',
        note: 'For the Hermetica.',
        list_name: false,
        variant: 'renaissance',
      },
    });
  });

  it('takes the currency from the route', () => {
    const r = parsePledge({ ...good, route: 'international' });
    expect(r.ok && r.pledge.currency).toBe('EUR');
  });

  it('rejects an amount it would have to change', () => {
    for (const amount of [0, -5, 12.5, '100', null, PLEDGE_MAX_AMOUNT + 1]) {
      expect(parsePledge({ ...good, amount }).ok, String(amount)).toBe(false);
    }
  });

  it('needs a name and an address a letter can reach', () => {
    expect(parsePledge({ ...good, name: '   ' }).ok).toBe(false);
    expect(parsePledge({ ...good, email: 'ada@' }).ok).toBe(false);
    expect(parsePledge({ ...good, email: undefined }).ok).toBe(false);
  });

  it('publishes a name only on an explicit yes', () => {
    // Anything but the boolean true is a no: a string "true", a 1, or a missing box.
    for (const listName of [undefined, 'true', 1, null, false]) {
      const r = parsePledge({ ...good, listName });
      expect(r.ok && r.pledge.list_name, String(listName)).toBe(false);
    }
    const yes = parsePledge({ ...good, listName: true });
    expect(yes.ok && yes.pledge.list_name).toBe(true);
  });

  it('falls back on purpose and drops a variant that is not a message id', () => {
    const r = parsePledge({ ...good, purpose: 'yacht', variant: '<script>' });
    expect(r.ok && r.pledge.purpose).toBe('anywhere');
    expect(r.ok && r.pledge.variant).toBe(null);
  });

  it('keeps the person’s own purpose only beside "Something else"', () => {
    const other = parsePledge({ ...good, purpose: 'other', purposeOther: '  The Arabic alchemists ' });
    expect(other.ok && other.pledge.purpose).toBe('other');
    expect(other.ok && other.pledge.purpose_other).toBe('The Arabic alchemists');

    // Typed, then a listed purpose chosen instead: the text is not what they chose.
    const listed = parsePledge({ ...good, purpose: 'scholars', purposeOther: 'The Arabic alchemists' });
    expect(listed.ok && listed.pledge.purpose_other).toBe(null);

    // "Something else" with nothing written is still a pledge; Derek asks in his letter.
    for (const purposeOther of ['', '   ', undefined, 42]) {
      const r = parsePledge({ ...good, purpose: 'other', purposeOther });
      expect(r.ok && r.pledge.purpose, String(purposeOther)).toBe('other');
      expect(r.ok && r.pledge.purpose_other, String(purposeOther)).toBe(null);
    }

    expect(parsePledge({ ...good, purpose: 'other', purposeOther: 'x'.repeat(201) }).ok).toBe(false);
  });

  it('keeps typed text out of the phone alert, the purpose included', () => {
    const r = parsePledge({ ...good, purpose: 'other', purposeOther: 'The Arabic alchemists' });
    if (!r.ok) throw new Error('fixture should parse');
    expect(JSON.stringify(buildPledgeAlert(r.pledge))).not.toContain('alchemists');
  });

  it('says how long a note is when it is too long', () => {
    const r = parsePledge({ ...good, note: 'x'.repeat(1001) });
    expect(r).toEqual({ ok: false, error: 'Your note is 1001 characters; the limit is 1000' });
  });
});

describe('buildPledgeAlert', () => {
  it('carries the amount and nothing about the person', () => {
    const r = parsePledge({ ...good, frequency: 'monthly', amount: 50 });
    if (!r.ok) throw new Error('fixture should parse');
    const alert = buildPledgeAlert(r.pledge);
    const sent = JSON.stringify(alert);
    expect(alert.body).toContain('50 USD a month');
    expect(alert.body).toContain('left a note');
    expect(sent).not.toContain('Ada');
    expect(sent).not.toContain('example.org');
    expect(sent).not.toContain('Hermetica');
  });
});

describe('pledgeMeaning', () => {
  it('prices a pledge the way /give does', () => {
    expect(pledgeMeaning(100, 'once')).toBe('About 20 books translated and free to read.');
    expect(pledgeMeaning(275, 'once')).toContain('Adopts a book');
    expect(pledgeMeaning(30000, 'once')).toContain('scholars');
    expect(pledgeMeaning(25, 'monthly')).toBe('About 5 books translated every month.');
    expect(pledgeMeaning(5, 'monthly')).toBe('About 1 book translated every month.');
  });

  it('says nothing below the price of one book', () => {
    expect(pledgeMeaning(3, 'once')).toBe(null);
  });

  it('has a line for every suggested amount, and each default is a suggested amount', () => {
    for (const frequency of ['once', 'monthly'] as const) {
      expect(PLEDGE_RUNGS[frequency]).toContain(PLEDGE_DEFAULT_AMOUNT[frequency]);
      for (const amount of PLEDGE_RUNGS[frequency]) expect(pledgeMeaning(amount, frequency)).toBeTruthy();
    }
  });
});

describe('pledge_submit analytics', () => {
  it('is an allowed event and every prop the form sends is kept', () => {
    // The route drops unlisted events and props silently, with a 200.
    expect(ALLOWED_EVENTS.has('pledge_submit')).toBe(true);
    for (const prop of ['amount', 'frequency', 'variant']) expect(ALLOWED_PROPS.has(prop), prop).toBe(true);
  });
});
