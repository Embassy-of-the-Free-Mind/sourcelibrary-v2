import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs
import { classifyFix, scriptCounts, sweepBook, detectorFor, DETECTOR_STATUS } from '../../scripts/lib/book-sweep.mjs';
// @ts-expect-error — plain .mjs
import { sweepItems, sweepWhy, sweepRunId, decide } from '../../scripts/batch/wrong-leaf-repair.mjs';

const han = '天地玄黃宇宙洪荒日月盈昃辰宿列張寒來暑往秋收冬藏閏餘成歲律呂調陽雲騰致雨露結為霜金生麗水玉出崑岡'.repeat(3);
const slip = '<margin>文王이敢히遊田애盤티아니ᄒᆞ샤庶邦엣正ᄒᆞᆫ供으로ᄡᅥᄒᆞ시니</margin>';
const ocr = (body: string) => `<language>Classical Chinese</language>\n<page-type>text</page-type>\n${body}`;

describe('scriptCounts', () => {
  it('keeps Hangul apart from Han, and counts a slip in a <margin>', () => {
    const c = scriptCounts(ocr(han + slip));
    expect(c.hangul).toBeGreaterThanOrEqual(10);
    expect(c.han).toBeGreaterThan(100);
  });
  it('does not count the header block', () => {
    expect(scriptCounts('<language>한국어</language>\n' + han).hangul).toBeUndefined();
  });
});

describe('classifyFix', () => {
  it('a fix that restores a dropped Korean slip is systemic: script-missing:hangul', () => {
    expect(classifyFix({ ocrBefore: ocr(han), ocrAfter: ocr(han + slip), findings: [{ class: 'O10' }] })).toMatchObject({ type: 'script-missing:hangul', systemic: true });
  });
  it('an English that grew past 1.4× with a T1/T9 finding is en-truncated', () => {
    const r = classifyFix({ ocrBefore: ocr(han), ocrAfter: ocr(han), enBefore: 'word '.repeat(100), enAfter: 'word '.repeat(200), findings: [{ class: 'T9' }] });
    expect(r.type).toBe('en-truncated');
  });
  it('the same growth without an omission finding is local', () => {
    expect(classifyFix({ ocrBefore: ocr(han), ocrAfter: ocr(han), enBefore: 'word '.repeat(100), enAfter: 'word '.repeat(200), findings: [{ class: 'T8' }] }).systemic).toBe(false);
  });
  it('misreadings alone are local', () => {
    expect(classifyFix({ ocrBefore: ocr(han), ocrAfter: ocr(han.replace('天', '夫')), findings: [{ class: 'O6' }] })).toMatchObject({ type: 'local', systemic: false });
  });
});

describe('the script-missing detector', () => {
  const page = (n: number, body: string) => ({ id: `p${n}`, page_number: n, ocr: { data: ocr(body) } });
  const pages = [1, 2, 3, 4].map((n) => page(n, han + slip)).concat([page(5, han), page(6, han), page(7, '<page-type>blank</page-type>')]);
  it('finds the pages of the book that lost the slip, and skips the pages already repaired', () => {
    const r = sweepBook(pages, 'script-missing:hangul', { skip: new Set(['p6']) });
    expect(r.hits.map((h: { page_number: number }) => h.page_number)).toEqual([5]);
    expect(r.detector).toBe('book-sweep/script-missing@1');
  });
  it('finds nothing in a book where the script is on fewer than 3 pages', () => {
    expect(sweepBook(pages.slice(3), 'script-missing:hangul').hits).toEqual([]);
  });
  it('is held after Muil chŏngsabon (0 of 20 hits had lost a slip); only en-truncated is measured', () => {
    expect(DETECTOR_STATUS['script-missing'].status).toBe('held');
    expect(Object.entries(DETECTOR_STATUS).filter(([, v]) => (v as { status: string }).status === 'measured').map(([k]) => k)).toEqual(['en-truncated']);
  });
  it('refuses an unknown type', () => {
    expect(() => detectorFor('no-such')).toThrow();
  });
});

describe('wrong-leaf-repair --source=sweep', () => {
  const row = (b: string, t: string) => ({ page_id: 'x', book_id: b, page_number: 1, layer: 'ocr', sweep: { type: t, detector: 'd', evidence: 'p.27' } });
  it('takes one book and one type per run', () => {
    expect(sweepItems([row('a', 't')])[0]).toMatchObject({ source: 'sweep', en_flag: false });
    expect(() => sweepItems([row('a', 't'), row('b', 't')])).toThrow();
    expect(() => sweepItems([row('a', 't'), row('a', 'u')])).toThrow();
  });
  it('two sweeps in the same minute get different run ids (one undo each)', () => {
    const t = new Date('2026-11-25T00:29:10Z');
    expect(sweepRunId('69b5259b2f891867c1ae3d2f', t)).toBe('spare-fix-sweep-20261125002910-c1ae3d2f');
    expect(sweepRunId('69b5259b2f891867c1ae3d2f', t)).not.toBe(sweepRunId('69f3272d52a77bb28fdb6f63', t));
  });
  it('the reason names the type, the evidence and the detector', () => {
    expect(sweepWhy({ type: 'script-missing:hangul', detector: 'book-sweep/script-missing@1', evidence: 'p.27, p.30' })).toBe('v3#930 book sweep (script-missing:hangul): a QA check found this error on p.27, p.30 of this book; detector book-sweep/script-missing@1 found it on this page');
  });
  it('a sweep hit is written on "better twice, not accepted", and left when Opus calls the read right', () => {
    const it = { layer: 'ocr', sweep: { type: 't' }, en_flag: false };
    const v = (fidelity: number, accept = false) => ({ fidelity, accept });
    expect(decide(it, { outcome: 'corrected', stored: v(2), corr: v(4), corr2: v(4) })).toMatchObject({ step: 'write', by_eye: false });
    expect(decide(it, { outcome: 'unchanged' }).step).toBe('done');
  });
});
