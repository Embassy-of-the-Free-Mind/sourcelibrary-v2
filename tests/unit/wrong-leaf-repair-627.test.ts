// PRIOR ART: tests/unit/wrong-leaf-containment-627.test.ts (part 1: what is contained) and
// tests/unit/repair-queue-routing-627.test.ts (part 3: how the queue routes). Neither covers what the repair lane takes
// from the queue, or what it writes after the second read.
//
// Fixtures are copied, not invented: the page_notes entries are from a paired-fifths-check v2 book_checks row
// (pfc-p5-2026-11-10-8518-w0, read 2026-11-20), and the judge verdicts are the agy gemini-3.8-flash-low replies of the
// 2026-11-20 dry run of this lane on two French pages (69f6accf78ec39b89ca67024 p.11, …701f p.12).
import { describe, expect, it } from 'vitest';
import { repairReason, evidenceFor, planFor, decide, pageVerdict, rel, bookOpen, METHOD_ID, METHOD_VERSION } from '../../scripts/batch/wrong-leaf-repair.mjs';
import { buildBookCheck, readMethod } from '../../scripts/lib/book-checks.mjs';

// paired-fifths-check v2, p.28: a carry-over and broken margin markup, both `misleads`; transcription fidelity 4.
const noteMisleads = {
  page_number: 28, outcome: 'serious', verdict: 'fidelity 4; English not accepted',
  defects: [
    { layer: 'transcription', class: 'O12', severity: 'cosmetic', what: 'The foot of the page continues a footnote from the previous page, but it is tagged as a margin note.' },
    { layer: 'english', class: 'T5', severity: 'misleads', what: "The English runs on past the page's last word, 'sub-', and renders text printed only on p02." },
    { layer: 'english', class: 'D1', severity: 'misleads', what: 'The margin tag is empty and closed straight away.' },
  ],
};
// p.29: a footnote left out of the English, `wrong_text`; the transcription is fidelity 5.
const noteWrongText = {
  page_number: 29, outcome: 'serious', verdict: 'fidelity 5; English not accepted',
  defects: [{ layer: 'english', class: 'T9', severity: 'wrong_text', what: "Footnote ‡ is missing from the English." }],
};
const noteLowFidelity = { page_number: 11, outcome: 'serious', verdict: 'fidelity 2; English not accepted', defects: [] };
const noteBreakWrongLeaf = { page_number: 40, outcome: 'serious', verdict: 'fidelity 1; English not accepted; page break: wrong_leaf', defects: [] };

// The dry run's verdicts (judge.jsonl): p.11 stored, and both reads of its correction; p.12's correction.
const p11Stored = { accept: false, fidelity: 2, defects: [{ class: 'O5', severity: 'wrong_text', what: 'Truncated after the first title of the catalogue listing, omitting all prices.' }] };
const p11Corr = { accept: true, fidelity: 5, defects: [] };
const p11Corr2 = { accept: true, fidelity: 5, defects: [{ class: 'O8', severity: 'cosmetic', what: "page has 'Fragments glanés' with broken 'l'" }] };
const p12Corr = { accept: true, fidelity: 5, defects: [{ class: 'O8', severity: 'cosmetic', what: "Original leaf has typographical error 'posthune' which candidate faithfully retains" }] };
const p12Corr2 = { accept: false, fidelity: 4, defects: [{ class: 'O14', severity: 'wrong_text', what: 'leader dots replaced by ellipsis placeholder [...] across three entries' }] };

describe('which checked pages the repair lane takes (Derek, #627, 2026-11-20: fix-level or wrong_text, not misleads)', () => {
  it('a page whose serious defects are all `misleads` stays out', () => {
    expect(repairReason(noteMisleads, { page_number: 28, errors: [{ stage: 'translation', class: 'T5' }] })).toBeNull();
  });
  it('a `wrong_text` in the English is an English repair; in the transcription, an OCR repair', () => {
    expect(repairReason(noteWrongText, undefined)).toEqual({ why: 'wrong_text', layer: 'english' });
    const inOcr = { ...noteWrongText, defects: [{ ...noteWrongText.defects[0], layer: 'transcription' }] };
    expect(repairReason(inOcr, undefined)).toEqual({ why: 'wrong_text', layer: 'ocr' });
  });
  it('fidelity ≤ 2 (read from the verdict line) is an OCR repair', () => {
    expect(repairReason(noteLowFidelity, undefined)).toEqual({ why: 'fidelity', layer: 'ocr' });
    expect(repairReason({ ...noteLowFidelity, verdict: 'fidelity 3; English not accepted' }, undefined)).toBeNull();
  });
  it('a wrong_page finding, or a wrong_leaf break at fidelity ≤ 2, is a wrong leaf', () => {
    expect(repairReason(noteMisleads, { page_number: 28, wrong_page: true, errors: [] })).toEqual({ why: 'wrong_leaf', layer: 'ocr' });
    expect(repairReason(noteBreakWrongLeaf, undefined)).toEqual({ why: 'wrong_leaf', layer: 'ocr' });
  });
  it('the newest check that read the page decides, and a rewrite since that check leaves it out', () => {
    const older = { method_id: 'paired-fifths-check', run_id: 'old', checked_at: '2026-11-01T00:00:00Z', pages_read: [29], page_notes: [noteWrongText], page_findings: [] };
    const newer = { method_id: 'paired-fifths-check', run_id: 'new', checked_at: '2026-11-10T00:00:00Z', pages_read: [29], page_notes: [{ ...noteMisleads, page_number: 29 }], page_findings: [] };
    const page = { page_number: 29, ocr: { updated_at: '2026-10-01T00:00:00Z' }, translation: { updated_at: '2026-10-02T00:00:00Z' } };
    expect(evidenceFor([newer, older], page).skip).toMatch(/misleads-only/);
    expect(evidenceFor([older], page)).toMatchObject({ row: { run_id: 'old' }, reason: { why: 'wrong_text', layer: 'english' } });
    expect(evidenceFor([older], { ...page, translation: { updated_at: '2026-11-05T00:00:00Z' } }).skip).toBe('translation rewritten since the check');
    expect(evidenceFor([older], { ...page, page_number: 30 }).skip).toBe('no book_checks row read this page');
  });
  it('a wrong leaf gets the wrong-leaf instruction; an English-only page skips the correction', () => {
    expect(planFor({ why: 'wrong_leaf', layer: 'ocr' })).toBe('correct-leaf');
    expect(planFor({ why: 'fidelity', layer: 'ocr' })).toBe('correct');
    expect(planFor({ why: 'wrong_text', layer: 'english' })).toBe('translate');
  });
});

describe('what is written after the blind second read', () => {
  const item = { why: 'fidelity', layer: 'ocr', contained: false };
  it('a correction both calls accept and the first rates better than stored is written (dry run p.11)', () => {
    expect(rel(p11Corr, p11Stored)).toBe('better');
    expect(decide(item, { outcome: 'corrected', stored: p11Stored, corr: p11Corr, corr2: p11Corr2 })).toEqual({ step: 'write' });
  });
  it('a correction the second call does not accept is not written (dry run p.12)', () => {
    expect(decide(item, { outcome: 'corrected', stored: p11Stored, corr: p12Corr, corr2: p12Corr2 }).step).toBe('left');
  });
  it('a correction not better than the stored text is not written: a worse never reaches the page', () => {
    expect(decide(item, { outcome: 'corrected', stored: p11Corr, corr: p11Corr2, corr2: p11Corr2 })).toEqual({ step: 'left', why: 'correction no better than the stored text' });
    expect(decide(item, { outcome: 'corrected', stored: p11Corr, corr: { accept: true, fidelity: 4 }, corr2: p11Corr })).toMatchObject({ step: 'left', why: 'correction worse than the stored text' });
  });
  it('a missing verdict (quota, a hung call) writes nothing', () => {
    expect(decide(item, { outcome: 'corrected', stored: p11Stored, corr: p11Corr })).toEqual({ step: 'left', why: 'second read incomplete' });
  });
  it('UNCHANGED on a wrong leaf means the English was the other leaf: re-translate; on a misread, nothing to do', () => {
    expect(decide({ why: 'wrong_leaf', layer: 'ocr', contained: true }, { outcome: 'unchanged' }).step).toBe('translate');
    expect(decide(item, { outcome: 'unchanged' }).step).toBe('done');
  });
  it('CONTAIN or no answer leaves the page as it is (a contained page stays withheld)', () => {
    expect(decide({ why: 'wrong_leaf', layer: 'ocr', contained: true }, { outcome: 'contain' })).toEqual({ step: 'left', why: 'contain' });
    expect(decide(item, { outcome: 'no-answer' }).step).toBe('left');
  });
  it('an English-only page is re-translated without a second read', () => {
    expect(decide({ why: 'wrong_text', layer: 'english' }, {})).toEqual({ step: 'translate' });
  });
});

describe('the row the next queue reads', () => {
  it('maps the final verdict onto show / caveat / fix', () => {
    expect(pageVerdict(p11Corr)).toEqual({ outcome: 'clean', page_verdict: 'show' });
    expect(pageVerdict({ accept: true, fidelity: 3, defects: [] })).toEqual({ outcome: 'minor', page_verdict: 'caveat' });
    expect(pageVerdict(p11Stored)).toMatchObject({ outcome: 'serious', page_verdict: 'fix', errors: [{ stage: 'ocr', problem: p11Stored.defects[0].what }] });
    expect(pageVerdict(null)).toBeNull();
  });
  it('the method is in the registry at the version the lane writes, and its row is accepted', () => {
    expect(readMethod(METHOD_ID).version).toBe(METHOD_VERSION);
    const row = buildBookCheck({
      book_id: 'b1', checked_at: new Date('2026-11-20T15:00:00Z'), method_id: METHOD_ID, method_version: METHOD_VERSION, run_id: 'wrong-leaf-repair-test',
      pages_read: [11], reader: { kind: 'model', model: 'agy gemini-3.8-flash-low', image_opened: true, via: 'agy' }, verdict: 'show', verdict_source: 'rule',
      evidence_path: '/tmp/ledger.jsonl', text_provenance: [{ page_number: 11, ocr_model: 'claude-opus-5-5', translation_model: 'gemini-3.8-flash-low' }],
      exposure: [{ page_number: 11, exposure: 'served' }], page_notes: [{ page_number: 11, outcome: 'clean', defects: [] }], reader_warning: false,
    });
    expect(row).toMatchObject({ method_id: 'wrong-leaf-repair', reader_warning: false });
  });
});

describe('which books the lane may work on', () => {
  const held = (reason: string) => ({ pipeline_auto: { status: 'held', hold: { reason } } });
  it('an unheld book, and a book held for this repair', () => {
    expect(bookOpen({ pipeline_auto: { status: 'queued' } })).toBe(true);
    expect(bookOpen(held('wrong-leaf-auto'))).toBe(true);
  });
  it('not a book held for anything else, and repair-627’s hold only when asked', () => {
    expect(bookOpen(held('leaf-shift-5021'))).toBe(false);
    expect(bookOpen(held('wrong-leaf-contain-627'))).toBe(false);
    expect(bookOpen(held('wrong-leaf-contain-627'), { includeContain627: true })).toBe(true);
  });
  it('the hold MARKER decides, as pipeline-hold.mjs isHeld does, not the status word', () => {
    expect(bookOpen({ pipeline_auto: { status: 'ocr_complete', hold: { reason: 'leaf-shift-5021' } } })).toBe(false);
  });
});
