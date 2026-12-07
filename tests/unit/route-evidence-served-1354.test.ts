/**
 * #1354: served-page book_checks verdicts are credited to the router cell and route that wrote the page's text
 * (route-evidence.mjs), rated apart from the deciding rows, and shown by the router build without letting them decide.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module
import { servedCell, noteDefects, qaVerdicts, servedRouter, routerKey, excludedBecause, evidenceRow, routerIndex, methodsWithoutSeverity, SERVED_BASIS } from '../../scripts/eval/route-evidence.mjs';

const RT = path.resolve(__dirname, '../../scripts/eval/estimator/router-table');
const CELLS = new Set(['latin-lite', 'latin-flash3', 'latin-blank', 'german-lite', 'zh-lite', 'chinese-flash3', 'greek-print-1600on', 'tibetan-yigdzin', 'english-blank-pre1800']);
const at = '2026-11-01T00:00:00.000Z';
const prov = (ocr_model: string, ocr_updated_at = at) => ({ ocr_model, ocr_updated_at });
const page = (pipeline: string | null, updated_at: string | Date = at, call_pages?: number) => ({ ocr: { pipeline, updated_at, engine: call_pages ? { run: { call_pages } } : undefined } });

describe('servedCell: the writer of the text the check read', () => {
  it('stored Flash-Lite and 3 Flash text name their frame by language', () => {
    expect(servedCell(prov('gemini-3.1-flash-lite'), page(null), { language: 'Latin' }, CELLS)).toMatchObject({ cell: 'latin-lite', route: 'lite' });
    expect(servedCell(prov('gemini-3.1-flash-lite-preview'), page(null), { language: 'Chinese' }, CELLS)).toMatchObject({ cell: 'zh-lite', route: 'lite' });
    expect(servedCell(prov('gemini-3-flash-preview'), page(null), { language: 'Chinese' }, CELLS)).toMatchObject({ cell: 'chinese-flash3', route: '3flash' });
  });
  it('a lane stamp names the lane\'s cell and route, the re-read by its call size', () => {
    expect(servedCell(prov('gemini-3.8-flash-low'), page('agy-reread-lite-7853', at, 4), { language: 'German' }, CELLS)).toMatchObject({ cell: 'german-lite', route: 'agy-flash-low@4-read' });
    expect(servedCell(prov('gemini-3.8-flash-low'), page('agy-correct-lite-7558'), { language: 'German' }, CELLS)).toMatchObject({ cell: 'german-lite', route: 'lite>agy-flash-low' });
    expect(servedCell(prov('gemini-3.8-flash-low'), page('agy-first-read-7701', at, 4), { language: 'Latin' }, CELLS)).toMatchObject({ cell: 'latin-blank', route: 'agy-flash-low@4-written' });
    expect(servedCell(prov('gemini-3.8-flash-low'), page('agy-first-read-7701'), { language: 'Greek' }, CELLS)).toMatchObject({ cell: 'greek-print-1600on', route: 'agy-flash-low-read' });
    expect(servedCell(prov('bdrc-yigdzin-v1'), page('reocr_bdrc_4523'), { language: 'Tibetan' }, CELLS)).toMatchObject({ cell: 'tibetan-yigdzin', route: 'yigdzin' });
  });
  it('the page\'s write time and the check\'s compare as instants, a Date or a string', () => {
    expect(servedCell(prov('gemini-3.8-flash-low'), page('agy-correct-lite-7558', new Date(at)), { language: 'German' }, CELLS)).toMatchObject({ cell: 'german-lite' });
    // an unparseable time never throws and never vouches for the lane stamp
    expect(servedCell(prov('gemini-3.8-flash-low', 'not a date'), page('agy-correct-lite-7558', 'not a date'), { language: 'German' }, CELLS).unmapped).toMatch(/no lane|replaced/);
  });
  it('a frame bounded by date takes only books inside it', () => {
    expect(servedCell(prov('lightonai/LightOnOCR-3-1B'), page('gpu-print-en-2026-10'), { language: 'English', published: '1650' }, CELLS)).toMatchObject({ cell: 'english-blank-pre1800' });
    expect(servedCell(prov('lightonai/LightOnOCR-3-1B'), page('gpu-print-en-2026-10'), { language: 'English', published: '1850' }, CELLS).unmapped).toMatch(/after the frame/);
  });
  it('a lane stamp on text written after the check is not the writer of the text judged', () => {
    // the page was re-read since: its lane stamp belongs to the new text; the judged text was 3 Flash
    expect(servedCell(prov('gemini-3-flash-preview'), page('agy-reread-lite-7853', '2026-11-20T00:00:00.000Z'), { language: 'Latin' }, CELLS)).toMatchObject({ cell: 'latin-flash3', route: '3flash' });
    expect(servedCell(prov('gemini-3.8-flash-low'), page('agy-reread-lite-7853', '2026-11-20T00:00:00.000Z'), { language: 'Latin' }, CELLS).unmapped).toMatch(/replaced/);
  });
  it('no guessing: an Opus read with no lane, or a frame with no cell, is unmapped', () => {
    expect(servedCell(prov('claude-opus-5-5'), page(null), { language: 'Latin' }, CELLS).unmapped).toMatch(/no lane/);
    expect(servedCell(prov('gemini-3-flash-preview'), page(null), { language: 'French' }, CELLS).unmapped).toBe('no cell french-flash3');
    expect(servedCell(prov('gemini-3-flash-preview'), page(null), { language: 'Latin-German' }, CELLS).unmapped).toMatch(/no cell for Latin-German/);
  });
});

// a paired-fifths-check row: both stages read, one note a page, the method's own findings in page_findings
const check = (over: Record<string, unknown> = {}) => ({
  _id: 'k1', book_id: 'b1', method_id: 'paired-fifths-check', method_version: '3', run_id: 'r1', evidence_path: 'e', checked_at: at,
  frame: { selection: 'random', stages: ['ocr', 'translation'] }, reader: { model: 'claude-opus-5-5', image_opened: true },
  page_notes: [
    { page_number: 1, outcome: 'serious', verdict: 'fidelity 2; English not accepted', defects: [
      { layer: 'transcription', class: 'O6', severity_v2: 'critical', severity_v2_sure: true },
      { layer: 'english', class: 'T7', severity_v2: 'major', severity_v2_sure: true }] },
    { page_number: 2, outcome: 'serious', verdict: 'fidelity 5; page break: dropped', defects: [] },
    { page_number: 3, outcome: 'minor', verdict: 'fidelity 4; English accepted', defects: [] },
  ],
  page_findings: [
    { page_number: 1, errors: [{ stage: 'ocr', class: 'O6' }, { stage: 'translation', class: 'T7' }] },
    { page_number: 2, errors: [{ stage: 'ocr', kind: 'omission', problem: 'page break: dropped' }] },
  ],
  text_provenance: [1, 2, 3].map((n) => ({ page_number: n, page_id: `p${n}`, hash_of: 'judged text', ocr_hash: `o${n}`, translation_hash: `t${n}`, ocr_model: 'gemini-3.1-flash-lite', ocr_updated_at: at })),
  exposure: [{ page_number: 1, exposure: 'served' }, { page_number: 2, exposure: 'served' }, { page_number: 3, exposure: 'held' }],
  ...over,
});

describe('book_checks verdicts that read both stages', () => {
  it('a page break the defects lack is a wrong_text defect of its class; one the defects hold is not added twice', () => {
    const k = check();
    expect(noteDefects(k, k.page_notes[1])).toEqual([expect.objectContaining({ layer: 'transcription', class: 'O5', severity: 'wrong_text', from: 'page_findings break' })]);
    const held = { page_number: 2, outcome: 'serious', defects: [{ layer: 'transcription', class: 'O5 dropped line', severity: 'misleads' }] };
    expect(noteDefects(k, held)).toHaveLength(1);
  });
  it('a serious page whose only finding is a break, and a minor page with no defects, do not skip the method', () => {
    expect([...methodsWithoutSeverity([check()])]).toEqual([]);
  });
  it('gives the transcription\'s verdict and the English\'s, each with its own layer, hash and _id', () => {
    const vs = qaVerdicts(check(), 'Latin');
    const ocr = vs.filter((v: { task: string }) => v.task === 'ocr'), tr = vs.filter((v: { task: string }) => v.task === 'translation');
    expect(ocr).toHaveLength(3); expect(tr).toHaveLength(3);
    expect(ocr[0]).toMatchObject({ text_hash: 'o1', test: { arm: 'ocr', verdict_id: 'k1:1:ocr' }, verdict: { accept: false, fidelity: 2 }, exposure: 'served' });
    expect(ocr[0].verdict.defects.map((d: { class: string; severity: string }) => [d.class, d.severity])).toEqual([['O6', 'wrong_text']]);
    expect(tr[0]).toMatchObject({ text_hash: 't1', verdict: { accept: false } });
    expect(tr[0].verdict.defects.map((d: { class: string }) => d.class)).toEqual(['T7']);
    expect(ocr[2].verdict.accept).toBe(true); expect(tr[2].verdict.accept).toBe(true);
  });
  it('only a served page\'s OCR verdict, read by Opus, is credited to a router cell', () => {
    const vs = qaVerdicts(check(), 'Latin');
    const ctx = { pages: new Map([['p1', page(null)], ['p2', page(null)], ['p3', page(null)]]), books: new Map([['b1', { language: 'Latin' }]]), cells: CELLS };
    const sr = vs.map((f: Record<string, unknown>) => servedRouter(f, ctx));
    expect(sr.filter(Boolean)).toEqual([{ cell: 'latin-lite', route: 'lite', how: 'model' }, { cell: 'latin-lite', route: 'lite', how: 'model' }]);
    const gemini = qaVerdicts(check({ reader: { model: 'gemini-3.8-flash-low' } }), 'Latin');
    expect(servedRouter(gemini[0], ctx).unmapped).toMatch(/not Opus/);
  });
});

describe('a served row never decides', () => {
  const rules = { inputs: { pilot: 'p.json' }, cells: [{ id: 'latin-lite', routes: [{ id: 'lite' }, { id: 'lite>agy-flash-low' }] }], route_evidence: {} };
  const I = routerIndex(rules);
  const row = (served_router: unknown) => ({ _id: 'x', kind: 'item', origin: 'test', selection: 'random', cell: 'qa:paired-fifths-check', route: 'paired-fifths-check', task: 'ocr', text_hash: 'h', page_id: 'p', book_id: 'b',
    test: { rep: 0 }, verdict: { accept: true, defects: [] }, served_router, router: { cell: 'latin-lite', route: 'lite>agy-flash-low' } });
  it('its basis is served-sample, ahead of any hint that would decide', () => {
    expect(routerKey(row({ cell: 'latin-lite', route: 'lite', how: 'model' }), I)).toMatchObject({ cell: 'latin-lite', route: 'lite', basis: SERVED_BASIS, listed: true });
    expect(evidenceRow(row({ cell: 'latin-lite', route: 'agy-x', how: 'lane' }), I, { words: 100 })).toMatchObject({ basis: SERVED_BASIS, served: { how: 'lane', listed: false } });
  });
  it('an unmapped served page is excluded, never routed by another basis', () => {
    expect(routerKey(row({ unmapped: 'no cell french-flash3' }), I)).toBeNull();
    expect(excludedBecause(row({ unmapped: 'no cell french-flash3' }), I)).toBe('served page, no router cell');
  });
});

const py = spawnSync('python3', ['--version']);
describe('build.py', () => {
  it.skipIf(py.status !== 0)('a served-sample source alone cannot switch a route (test_pick.py ServedSample)', () => {
    const r = spawnSync('python3', ['-m', 'unittest', 'test_pick.ServedSample'], { cwd: RT, encoding: 'utf8' });
    expect(r.status, r.stderr).toBe(0);
  });
});
