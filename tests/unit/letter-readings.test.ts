import { describe, it, expect } from 'vitest';
import { dueReading, isUndeliverable, sendRefusal, tallyLetters, type LetterRow } from '@/lib/letter-readings';

const SENT = new Date('2026-12-12T07:30:00Z');
const after = (hours: number) => new Date(SENT.getTime() + hours * 3_600_000);
const row = (over: Partial<LetterRow> = {}): LetterRow => ({ status: 'sent', sent_at: SENT, resend_id: 'x', batch: 1, ...over });

describe('dueReading', () => {
  it('is due at one, three and seven days, and not before', () => {
    expect(dueReading(row(), after(23.9))).toBeNull();
    expect(dueReading(row(), after(24))).toBe(1);
    expect(dueReading(row(), after(72))).toBe(3);
    expect(dueReading(row(), after(168))).toBe(7);
  });
  it('is never taken late: a day-1 figure read on day 2 would flatter the letter', () => {
    expect(dueReading(row(), after(35.9))).toBe(1);
    expect(dueReading(row(), after(36))).toBeNull();
    expect(dueReading(row(), after(181))).toBeNull();
  });
  it('is taken once, and never for a letter that was not sent', () => {
    expect(dueReading(row({ readings: { d1: { event: 'opened', at: after(24) } } }), after(25))).toBeNull();
    expect(dueReading(row({ sent_at: undefined }), after(25))).toBeNull();
    expect(dueReading(row({ resend_id: undefined }), after(25))).toBeNull();
  });
});

describe('tallyLetters', () => {
  const at = (event: string) => ({ d1: { event, at: after(24) } });
  const d1 = (r: LetterRow) => r.readings?.d1?.event;
  it('keeps versions and batches apart, and counts a click as an open', () => {
    const rows = [
      row({ readings: at('opened') }), row({ readings: at('clicked') }), row({ readings: at('bounced') }), row(),
      row({ batch: 2, version: 'story', readings: at('delivered') }),
      row({ status: 'claimed', readings: at('opened') }),
    ];
    expect(tallyLetters(rows, 'first', d1)).toEqual([
      { version: 'first', batch: 1, sent: 4, read: 3, opened: 2, clicked: 1, undeliverable: 1 },
      { version: 'story', batch: 2, sent: 1, read: 1, opened: 0, clicked: 0, undeliverable: 0 },
    ]);
  });
});

describe('isUndeliverable', () => {
  it('holds for a bounce or a spam mark at any reading', () => {
    expect(isUndeliverable(row({ readings: { d3: { event: 'bounced', at: after(72) } } }))).toBe(true);
    expect(isUndeliverable(row({ readings: { d1: { event: 'complained', at: after(24) } } }))).toBe(true);
    expect(isUndeliverable(row({ readings: { d1: { event: 'opened', at: after(24) } } }))).toBe(false);
    expect(isUndeliverable(row())).toBe(false);
    // Our own send failing says nothing about the address.
    expect(isUndeliverable(row({ readings: { d1: { event: 'failed', at: after(24) } } }))).toBe(false);
  });
});

describe('sendRefusal', () => {
  const base = { campaign: 'year-end', version: 'story', batch: 2, rows: [row()], otherLetters: ['letter:older'], newCampaign: false };
  it('refuses an empty ledger while another letter has one, unless it is meant', () => {
    expect(sendRefusal({ ...base, rows: [] })).toMatch(/mailed again/);
    expect(sendRefusal({ ...base, rows: [], newCampaign: true })).toBeNull();
    expect(sendRefusal({ ...base, rows: [], otherLetters: [] })).toBeNull();
  });
  it('lets a second version start a new batch, but not finish one begun with the first', () => {
    expect(sendRefusal(base)).toBeNull();
    expect(sendRefusal({ ...base, batch: 1 })).toMatch(/begun with version "year-end"/);
    expect(sendRefusal({ ...base, rows: [row({ batch: 2, version: 'story' })] })).toBeNull();
    expect(sendRefusal({ ...base, rows: [row({ batch: 2, version: 'other' })] })).toMatch(/begun with version "other"/);
  });
});
