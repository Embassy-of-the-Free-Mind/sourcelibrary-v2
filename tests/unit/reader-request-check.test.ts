// The rule that turns an Opus check of a candidate read into pass or fail (#1346, method reader-request-route-1346).
import { describe, it, expect } from 'vitest';
import { checkVerdict, bodyLetters, parseAnswer, MIN_BODY_LETTERS } from '../../scripts/batch/reader-request-check.mjs';

const body = 'शिवसूत्रविमर्शिनी चैतन्यमात्मा ज्ञानं बन्धः योनिवर्गः कलाशरीरम् उद्यमो भैरवः शक्तिचक्रसन्धाने विश्वसंहारः';
const read = `<language>Sanskrit</language>\n<script>handwritten</script>\n${body}`;
const ok = { serious: [], defects: [], read_word_for_word: true, translatable: true, note: 'matches' };

describe('checkVerdict', () => {
  it('passes a read with no serious finding that the checker read word for word', () => {
    expect(checkVerdict(ok, read)).toMatchObject({ pass: true, page_verdict: 'show', outcome: 'clean' });
    expect(checkVerdict({ ...ok, defects: [{ severity: 'misleads', where: 'l3', problem: 'x' }] }, read)).toMatchObject({ pass: true, page_verdict: 'caveat', outcome: 'minor' });
  });
  it('fails a serious finding (O2 look-alike script, O7 invented numeral) as fix', () => {
    const v = checkVerdict({ ...ok, serious: [{ class: 'O7', where: 'l1', problem: '३ not on leaf' }, { class: 'o2', problem: 'Devanagari for Sharada' }] }, read);
    expect(v).toMatchObject({ pass: false, page_verdict: 'fix', outcome: 'serious' });
    expect(v.errors.map((e: { class: string }) => e.class)).toEqual(['O7', 'O2']);
  });
  it('never passes a read the checker could not read word for word (Sharada: it can only fail one)', () => {
    expect(checkVerdict({ ...ok, read_word_for_word: false }, read).pass).toBe(false);
  });
  it('never passes a read whose body is all <unclear> (stage 1 of #1346), nor an unparsable answer', () => {
    const unclear = '<warning>Sharada not transcribed</warning>\n<script>mixed</script>\n<unclear>12 lines of Sharada script, not transcribed</unclear>\nॐ';
    expect(bodyLetters(unclear)).toBeLessThan(MIN_BODY_LETTERS);
    expect(checkVerdict(ok, unclear)).toMatchObject({ pass: false, page_verdict: 'fix' });
    expect(checkVerdict(null, read).pass).toBe(false);
    expect(checkVerdict({ ...ok, translatable: false }, read).pass).toBe(false);
  });
  it('counts Indic vowel signs as letters, and gives book_checks defects a `what` and fails a valid review kind', () => {
    expect(bodyLetters('शिवसूत्र')).toBe(8);
    const v = checkVerdict({ ...ok, defects: [{ severity: 'cosmetic', where: 'l1', problem: 'spacing' }] }, read);
    expect(v.defects).toEqual([{ severity: 'cosmetic', what: 'l1: spacing' }]);
    expect(checkVerdict({ ...ok, read_word_for_word: false }, read).errors[0].kind).toBe('other');
  });
  it('parses a bare or fenced JSON answer', () => {
    expect(parseAnswer('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseAnswer('x {"a":2} y')).toEqual({ a: 2 });
    expect(parseAnswer('no json')).toBeNull();
  });
});
