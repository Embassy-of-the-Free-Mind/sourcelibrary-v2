/**
 * recordBookCheck: one book_checks row per book per QA read (#6174).
 *
 * What these pin: a verdict is never recorded without its instrument (method_id + the registry's version), the pages
 * read, the reader and whether it opened the image, the evidence path, and the text it read (model ids per page, or
 * an explicit reason they are unknown). A refused row throws and writes nothing. A rerun of the same run for the same
 * book is a no-op, not a second row and not an overwrite.
 *
 * No live DB: a spy stands in for Mongo. The registry is the real scripts/eval/methods/, so a version bump there
 * without a matching writer change fails here.
 */
import { describe, it, expect, vi } from 'vitest';

// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module, no declarations
import { buildBookCheck, recordBookCheck, attachPageFindings, readMethod, provenanceFromPage, recordPageVerdicts, judgedProvenance } from '../../scripts/lib/book-checks.mjs';

const good = () => ({
  book_id: '69f325ae52a77bb28fdb58e9',
  checked_at: '2026-10-07T10:00:00Z',
  method_id: 'shelf-overview',
  method_version: readMethod('shelf-overview').version,
  run_id: 'overview-2026-10-07-eternity2',
  pages_read: [7, 18],
  reader: { kind: 'model', model: 'opus', image_opened: true },
  verdict: 'fix',
  evidence_path: 'scripts/eval/results/spot-check/overview-2026-10-07-eternity2/reviews/korean.json',
  exposure: [{ page_number: 7, exposure: 'served' }, { page_number: 18, exposure: 'no_english' }],
  text_provenance: [
    { page_number: 7, ocr_model: 'gemini-3.1-flash-lite', translation_model: 'gemini-3-flash-preview' },
    { page_number: 18, ocr_model: 'source:esukhia-derge-tengyur', translation_model: null, unknown_reason: 'not translated' },
  ],
});

describe('buildBookCheck', () => {
  // #6203: a verdict says who could see the text it judged, and names kinds from the shared vocabulary.
  it('refuses a row with no exposure, a page without one, or an exposure outside the vocabulary', () => {
    expect(() => buildBookCheck({ ...good(), exposure: undefined })).toThrow(/exposure must be a list/);
    expect(() => buildBookCheck({ ...good(), exposure: [{ page_number: 7, exposure: 'served' }] })).toThrow(/exposure for page 18/);
    expect(() => buildBookCheck({ ...good(), exposure: [{ page_number: 7, exposure: 'public' }, { page_number: 18, exposure: 'hidden' }] })).toThrow(/served \| withheld \| no_english \| hidden/);
    expect(buildBookCheck({ ...good(), exposure: [7, 18].map((n) => ({ page_number: n, exposure: 'unrecorded' })) }).exposure).toHaveLength(2);
  });
  it('keeps a finding kind from the vocabulary and refuses one that is not', () => {
    const f = (kind: string) => [{ page_number: 7, errors: [{ stage: 'ocr', class: 'O3', kind }] }];
    expect(buildBookCheck({ ...good(), page_findings: f('recitation') }).page_findings[0].errors[0].kind).toBe('recitation');
    expect(() => buildBookCheck({ ...good(), page_findings: f('invented') })).toThrow(/'invented' is not a kind/);
  });

  it('accepts a complete row and stamps recorded_at / recorded_by', () => {
    const row = buildBookCheck(good());
    expect(row.checked_at).toBeInstanceOf(Date);
    expect(row.method_version).toBe(readMethod('shelf-overview').version);
    expect(row.recorded_at).toBeInstanceOf(Date);
    expect(row.recorded_by).not.toContain('/');
  });

  it.each([
    ['method_id', { method_id: undefined }],
    ['method_version', { method_version: undefined }],
    ['run_id', { run_id: undefined }],
    ['pages_read', { pages_read: [] }],
    ['reader', { reader: undefined }],
    ['reader.image_opened', { reader: { kind: 'model', model: 'opus' } }],
    ['reader.model or reader.role', { reader: { kind: 'model', image_opened: true } }],
    ['reader.kind', { reader: { kind: 'robot', model: 'x', image_opened: true } }],
    ['verdict', { verdict: 'do_not_show' }],
    ['evidence_path', { evidence_path: '' }],
    ['text_provenance', { text_provenance: [] }],
  ])('refuses a row missing %s', (what, patch) => {
    expect(() => buildBookCheck({ ...good(), ...patch })).toThrow(new RegExp(what.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });

  it('refuses a version the registry does not hold, and an unregistered method', () => {
    expect(() => buildBookCheck({ ...good(), method_version: '999' })).toThrow(/registry version/);
    expect(() => buildBookCheck({ ...good(), method_id: 'vibes-check' })).toThrow(/not in the registry/);
  });

  it('refuses provenance that misses a page read, or a null model id with no reason', () => {
    expect(() => buildBookCheck({ ...good(), pages_read: [7, 18, 30] })).toThrow(/text_provenance for page 30/);
    const tp = good().text_provenance;
    tp[0] = { page_number: 7, ocr_model: null, translation_model: 'gemini-3-flash-preview' };
    expect(() => buildBookCheck({ ...good(), text_provenance: tp })).toThrow(/ocr_model is null without unknown_reason/);
  });

  it("allows image_opened 'unrecorded' — explicit, never a silent default", () => {
    expect(buildBookCheck({ ...good(), reader: { kind: 'model', role: 'earlier session', image_opened: 'unrecorded' } }).reader.image_opened).toBe('unrecorded');
    // v3#604: the judge calls a row cost, when the writer counted them.
    expect(buildBookCheck({ ...good(), reader: { kind: 'model', model: 'opus', image_opened: true, calls: 5 } }).reader.calls).toBe(5);
    expect(buildBookCheck(good()).reader).not.toHaveProperty('calls');
    for (const calls of [0, -1, 2.5, '5']) expect(() => buildBookCheck({ ...good(), reader: { kind: 'model', model: 'opus', image_opened: true, calls } })).toThrow(/reader\.calls/);
  });
});

describe('recordBookCheck', () => {
  it('inserts into book_checks and nothing else', async () => {
    const insertOne = vi.fn(async () => ({}));
    const collection = vi.fn(() => ({ insertOne }));
    const r = await recordBookCheck({ collection }, good());
    expect(collection).toHaveBeenCalledExactlyOnceWith('book_checks');
    expect(r.inserted).toBe(true);
  });

  it('reports a duplicate run row as not inserted instead of throwing or overwriting', async () => {
    const insertOne = vi.fn(async () => { throw Object.assign(new Error('E11000'), { code: 11000 }); });
    const r = await recordBookCheck({ collection: () => ({ insertOne }) }, good());
    expect(r.inserted).toBe(false);
  });

  it('writes nothing when the row is refused', async () => {
    const insertOne = vi.fn();
    await expect(recordBookCheck({ collection: () => ({ insertOne }) }, { ...good(), verdict: undefined })).rejects.toThrow(/verdict/);
    expect(insertOne).not.toHaveBeenCalled();
  });
});

describe('provenanceFromPage', () => {
  it('labels text no model made as source:<label>, and says why a model id is missing', () => {
    const e = provenanceFromPage({ page_number: 3, id: 'p3', ocr: { source: 'esukhia-derge-tengyur' }, translation: {} }, 'live');
    expect(e.ocr_model).toBe('source:esukhia-derge-tengyur');
    expect(e.translation_model).toBeNull();
    expect(e.unknown_reason).toMatch(/translation\.model/);
  });
});

// page_findings (#6199): what a reader's page-level warning is built from. A finding on a page the check did not read,
// or an entry with nothing serious in it, would put a warning on a page nobody found wrong.
describe('page_findings', () => {
  const finding = { page_number: 7, errors: [{ stage: 'translation', class: 'T8', problem: 'negation dropped' }] };

  it('keeps valid findings on the row, and an empty list (every page read was clean)', () => {
    expect(buildBookCheck({ ...good(), page_findings: [finding] }).page_findings).toEqual([finding]);
    expect(buildBookCheck({ ...good(), page_findings: [] }).page_findings).toEqual([]);
    expect('page_findings' in buildBookCheck(good())).toBe(false);
  });

  it('refuses a finding on a page not read, an entry with nothing serious, and an unknown stage', () => {
    expect(() => buildBookCheck({ ...good(), page_findings: [{ ...finding, page_number: 99 }] })).toThrow(/not in pages_read/);
    expect(() => buildBookCheck({ ...good(), page_findings: [{ page_number: 7, errors: [] }] })).toThrow(/serious error or wrong_page/);
    expect(() => buildBookCheck({ ...good(), page_findings: [{ page_number: 7, errors: [{ stage: 'image' }] }] })).toThrow(/stage/);
    expect(buildBookCheck({ ...good(), page_findings: [{ page_number: 7, wrong_page: true, errors: [] }] }).page_findings).toHaveLength(1);
  });

  it('attachPageFindings only ever fills a row that has none', async () => {
    const updateOne = vi.fn(async () => ({ modifiedCount: 1 }));
    const r = await attachPageFindings({ collection: () => ({ updateOne }) }, { ...good(), page_findings: [finding] });
    expect(r.attached).toBe(true);
    const [filter, update] = updateOne.mock.calls[0] as unknown as [Record<string, unknown>, { $set: Record<string, unknown> }];
    expect(filter.page_findings).toEqual({ $exists: false });
    expect(Object.keys(update.$set).sort()).toEqual(['page_findings', 'page_findings_attached_at', 'page_findings_attached_by']);
    await expect(attachPageFindings({ collection: () => ({ updateOne }) }, { ...good(), page_findings: [{ ...finding, page_number: 99 }] })).rejects.toThrow(/not in pages_read/);
    expect(updateOne).toHaveBeenCalledTimes(1);
  });
});

describe('recordPageVerdicts (#8069)', () => {
  const at = '2026-10-30T14:04:00Z';
  const page = (id: string, book_id: string, page_number: number, over = {}) => ({ id, book_id, page_number,
    ocr: { data: 'ocr', model: 'paddle', updated_at: '2026-10-06T00:00:00Z' },
    translation: { data: 'english', model: 'flash', updated_at: '2026-10-27T00:00:00Z' }, ...over });
  const fakeDb = (pages: object[], insertOne = vi.fn(async () => ({}))) => ({ insertOne, collection: (c: string) => ({
    find: () => ({ toArray: async () => pages }),
    findOne: async () => ({ visible: true, pages_count: 10, language: 'Classical Chinese' }),
    insertOne,
  }) });
  const input = (verdicts: object[], over = {}) => ({
    method_id: 'lane-spot-check', method_version: readMethod('lane-spot-check').version, run_id: 'siku-20261030T1404', checked_at: at,
    selection: 'random', stages: ['ocr', 'translation'], reader: { kind: 'model', model: 'claude-opus-5-5', image_opened: true },
    evidence_path: 'box:clawdbot:/mnt/x/verdicts.json', reader_warning: true, verdicts, ...over,
  });
  const clean = (page_id: string, judged = { ocr: 'ocr', translation: 'english' }) => ({ page_id, outcome: 'clean', page_verdict: 'show', verdict: 'fine', note: 'matches', judged });
  const bad = (page_id: string) => ({ page_id, outcome: 'serious', page_verdict: 'caveat', verdict: 'sense-error', note: 'n', errors: [{ stage: 'translation', kind: 'mistranslation', problem: 'p' }], judged: { ocr: 'ocr', translation: 'english' } });

  it('writes one row per book, keeps clean pages, says how the pages were chosen, and hashes the text judged', async () => {
    const insertOne = vi.fn(async () => ({}));
    const db = fakeDb([page('p1', 'b1', 3), page('p2', 'b1', 9), page('p3', 'b2', 5)], insertOne);
    const r = await recordPageVerdicts(db, input([clean('p1'), bad('p2'), clean('p3')]));
    expect(r).toMatchObject({ inserted: 2, already: 0, failed: [] });
    const [b1, b2] = insertOne.mock.calls.map((c) => (c as unknown as [Record<string, any>])[0]);
    expect(b1).toMatchObject({ book_id: 'b1', pages_read: [3, 9], verdict: 'caveat', verdict_source: 'rule', frame: { selection: 'random', stages: ['ocr', 'translation'] } });
    expect(b1.page_notes.map((n: any) => [n.page_number, n.outcome, n.verdict])).toEqual([[3, 'clean', 'fine'], [9, 'serious', 'sense-error']]);
    expect(b1.page_findings).toEqual([{ page_number: 9, errors: [{ stage: 'translation', kind: 'mistranslation', problem: 'p' }] }]);
    expect(b1.text_provenance[0]).toMatchObject({ page_id: 'p1', hash_of: 'judged text', changed_since_check: false });
    expect(b1.text_provenance[0].translation_hash).toMatch(/^[0-9a-f]{16}$/);
    expect(b1.exposure[0].exposure).toBe('served');
    expect(b1.reader_warning).toBeUndefined();
    expect(b2).toMatchObject({ book_id: 'b2', verdict: 'show', page_findings: [] });
  });

  it('refuses a call that does not say how pages were chosen or whether readers are warned', async () => {
    const db = fakeDb([]);
    await expect(recordPageVerdicts(db, input([], { selection: undefined }))).rejects.toThrow(/selection/);
    await expect(recordPageVerdicts(db, input([], { selection: 'most-read' }))).rejects.toThrow(/selection/);
    await expect(recordPageVerdicts(db, input([], { reader_warning: undefined }))).rejects.toThrow(/reader_warning/);
  });

  it('writes reader_warning: false when told, and nothing at all on a dry run', async () => {
    const insertOne = vi.fn(async () => ({}));
    const dry = await recordPageVerdicts(fakeDb([page('p1', 'b1', 3)], insertOne), input([clean('p1')], { reader_warning: false, selection: 'picked' }), { apply: false });
    expect(insertOne).not.toHaveBeenCalled();
    expect(dry.rows[0]).toMatchObject({ reader_warning: false, frame: { selection: 'picked' } });
  });

  it('reports a failed write, a missing page and an inconsistent verdict, and still writes the rest', async () => {
    const insertOne = vi.fn(async (row: { book_id: string }) => { if (row.book_id === 'b2') throw new Error('Atlas down'); return {}; });
    const db = fakeDb([page('p1', 'b1', 3), page('p3', 'b2', 5), page('p4', 'b3', 7)], insertOne);
    const r = await recordPageVerdicts(db, input([clean('p1'), clean('p3'), clean('gone'), { ...bad('p4'), outcome: 'clean' }]));
    expect(r.inserted).toBe(1);
    expect(r.failed).toEqual([
      { page_id: 'gone', error: 'no page record' },
      expect.objectContaining({ page_id: 'p4' }),
      { book_id: 'b2', error: 'Atlas down' },
    ]);
  });

  it('a rerun of a run does not double it', async () => {
    const insertOne = vi.fn(async () => { throw Object.assign(new Error('dup'), { code: 11000 }); });
    const r = await recordPageVerdicts(fakeDb([page('p1', 'b1', 3)], insertOne), input([clean('p1')]));
    expect(r).toMatchObject({ inserted: 0, already: 1, failed: [] });
  });

  it('a page rewritten since it was judged is stale by construction, and its current models are not credited', () => {
    const e = judgedProvenance(page('p1', 'b1', 3), { ocr: 'ocr', translation: 'older english' }, at);
    expect(e).toMatchObject({ changed_since_check: true, ocr_model: null, translation_model: null, hash_of: 'judged text' });
    expect(e.unknown_reason).toMatch(/rewritten/);
    expect(judgedProvenance(page('p1', 'b1', 3), undefined, at)).toMatchObject({ changed_since_check: false, translation_model: 'flash', hash_of: 'page text, unchanged since the check' });
    expect(judgedProvenance(page('p1', 'b1', 3, { translation: { data: 'x', model: 'flash', updated_at: '2026-11-01T00:00:00Z' } }), undefined, at)).toMatchObject({ changed_since_check: true, translation_hash: null, hash_of: 'unknown' });
  });
});
