// PRIOR ART: tests/unit/book-checks.test.ts (recordPageVerdicts with a fake db; its fakeDb shape is reused here) and
// tests/paired-fifths.test.ts (pageVerdict). Neither covers what happens to a wrong-page verdict after it is recorded.
//
// The verdicts come from the paired-fifths lane's own mapper (pageVerdict), not hand-written: a wrong_page verdict here
// has exactly the shape the lane gives recordPageVerdicts.
import { describe, expect, it, vi } from 'vitest';
import { recordPageVerdicts, readMethod, containsWrongLeaf } from '../../scripts/lib/book-checks.mjs';
import { pageVerdict } from '../../scripts/eval/paired-fifths-check.mjs';
import { containmentTargets, containWrongLeaf, containHold, CONTAIN_REASON } from '../../scripts/lib/wrong-leaf-containment.mjs';
import { releaseWhenProblem } from '../../scripts/lib/pipeline-hold.mjs';

const page = (id: string, book_id: string, page_number: number, over: Record<string, unknown> = {}) => ({ id, book_id, page_number,
  ocr: { data: `ocr ${id}`, model: 'gemini-3-flash-preview', updated_at: '2026-10-06T00:00:00Z' },
  translation: { data: `english ${id}`, model: 'gemini-3.8-flash', updated_at: '2026-10-27T00:00:00Z' }, ...over });
// The judge's reply for one page, as parseBatch returns it, and a material wrong_leaf break defect naming that page.
const judgeOk = { accept: true, fidelity: 5, en_accept: true, defects: [] };
const judgeBad = { accept: false, fidelity: 1, en_accept: false, defects: [], reader_note: 'the text is of the next leaf' };
const wrongLeaf = [{ kind: 'wrong_leaf', layer: 'transcription', page: 'A', material: true, quote: 'Caput III' }];
const wrongV = (p: ReturnType<typeof page>) => pageVerdict(p, judgeBad, wrongLeaf);
const okV = (p: ReturnType<typeof page>) => pageVerdict(p, judgeOk, []);

describe('which wrong-page verdicts are contained (v3#627 part 1)', () => {
  const p1 = page('p1', 'b1', 12), p2 = page('p2', 'b1', 13);
  it('the lane mapper marks a wrong-leaf break as wrong_page', () => {
    expect(wrongV(p1)).toMatchObject({ wrong_page: true, page_verdict: 'fix' });
  });
  it('a served page with the judged text is contained; a clean page is not', () => {
    const { byBook, skipped } = containmentTargets([wrongV(p1), okV(p2)], new Map([[p1.id, p1], [p2.id, p2]]));
    expect([...byBook.entries()].map(([b, t]) => [b, t.map((x: { page_number: number }) => x.page_number)])).toEqual([['b1', [12]]]);
    expect(skipped).toEqual([]);
  });
  it('text changed since the judgment is not contained', () => {
    const v = wrongV(p1);
    const now = { ...p1, translation: { ...p1.translation, data: 'a newer English' } };
    expect(containmentTargets([v], new Map([[p1.id, now]])).skipped).toEqual([{ page_id: 'p1', why: 'text changed since the judgment' }]);
    const reread = { ...p1, ocr: { ...p1.ocr, data: 'a newer read' } };
    expect(containmentTargets([v], new Map([[p1.id, reread]])).skipped[0].why).toBe('text changed since the judgment');
  });
  it('human-edited English or transcription is never contained', () => {
    const v = wrongV(p1);
    for (const over of [{ translation: { ...p1.translation, edited_by: 'laura' } }, { translation: { ...p1.translation, source: 'manual' } }, { ocr: { ...p1.ocr, edited_by: 'derek' } }]) {
      expect(containmentTargets([v], new Map([[p1.id, { ...p1, ...over }]])).skipped[0].why).toBe('human-edited text');
    }
  });
  it('a page not served, or with no English, is not contained', () => {
    const v = wrongV(p1);
    expect(containmentTargets([v], new Map([[p1.id, p1]]), () => 'hidden').skipped[0].why).toBe('exposure hidden');
    expect(containmentTargets([v], new Map([[p1.id, { ...p1, translation: undefined }]])).skipped[0].why).toBe('no English served');
  });
});

describe('containWrongLeaf: hold first, then withhold (v3#627 part 1)', () => {
  const p1 = page('p1', 'b1', 12), p3 = page('p3', 'b2', 40);
  const pages = new Map([[p1.id, p1], [p3.id, p3]]);
  it('holds wrong-leaf-auto with a release_when the release check can read, then withholds by check', async () => {
    const order: string[] = [];
    const hold = vi.fn(async () => { order.push('hold'); return { outcome: 'held' }; });
    const withhold = vi.fn(async () => { order.push('withhold'); return { summary: { withheld: 1 } }; });
    const r = await containWrongLeaf({}, { method_id: 'paired-fifths-check', run_id: 'pfc-x', verdicts: [wrongV(p1)], pagesById: pages }, { apply: true, hold, withhold });
    expect(order).toEqual(['hold', 'withhold']);
    expect(hold.mock.calls[0][2]).toMatchObject({ reason: 'wrong-leaf-auto', issue: 627, release_when: { kind: 'test' } });
    expect(releaseWhenProblem((hold.mock.calls[0][2] as { release_when: unknown }).release_when)).toBeNull();
    expect(withhold.mock.calls[0][0]).toMatchObject({ book_id: 'b1', pages: [12], check: 'paired-fifths-check:pfc-x', apply: true });
    expect(r.contained).toEqual([{ book_id: 'b1', pages: [12], hold: 'held', withheld: 1 }]);
  });
  it('a dry run places no hold and runs no withhold', async () => {
    const hold = vi.fn(async () => ({ outcome: 'dry_run' })), withhold = vi.fn();
    const r = await containWrongLeaf({}, { method_id: 'paired-fifths-check', run_id: 'pfc-x', verdicts: [wrongV(p1)], pagesById: pages }, { apply: false, hold, withhold });
    expect(hold.mock.calls[0][3]).toEqual({ dryRun: true });
    expect(withhold).not.toHaveBeenCalled();
    expect(r.contained[0]).toMatchObject({ book_id: 'b1', hold: 'dry_run' });
  });
  it('one failing book does not stop the next', async () => {
    const hold = vi.fn(async (_db: unknown, id: string) => { if (id === 'b1') throw new Error('atlas down'); return { outcome: 'held' }; });
    const r = await containWrongLeaf({}, { method_id: 'm', run_id: 'r', verdicts: [wrongV(p1), wrongV(p3)], pagesById: pages }, { apply: true, hold, withhold: async () => ({}) });
    expect(r.failed).toEqual([{ book_id: 'b1', error: 'atlas down' }]);
    expect(r.contained.map((c: { book_id: string }) => c.book_id)).toEqual(['b2']);
  });
  it('the withhold reason is its own, not the by-eye one', () => {
    expect(CONTAIN_REASON).toBe('wrong_leaf_by_check');
    expect(containHold({ method_id: 'm', run_id: 'r', pages: [1] }).release).toMatch(/wrong_leaf_by_check/);
  });
});

describe('recordPageVerdicts contains when the method says so (v3#627 part 1)', () => {
  const fakeDb = (pages: object[], insertOne = vi.fn(async () => ({}))) => ({ insertOne, collection: () => ({
    find: () => ({ toArray: async () => pages }),
    findOne: async () => ({ visible: true, pages_count: 10, language: 'Latin' }),
    insertOne,
  }) });
  const input = (method_id: string, verdicts: object[], over = {}) => ({
    method_id, method_version: readMethod(method_id).version, run_id: 'pfc-p5-2026-11-20-test', checked_at: '2026-11-20T10:00:00Z',
    selection: 'random', stages: ['ocr', 'translation'], reader: { kind: 'model', model: 'claude-opus-5-5', image_opened: true },
    evidence_path: 'scripts/eval/results/paired-fifths-check/x.json', reader_warning: true, verdicts, ...over,
  });
  const p1 = page('p1', 'b1', 12), p2 = page('p2', 'b1', 13);
  const spies = () => ({ hold: vi.fn(async () => ({ outcome: 'held' })), withhold: vi.fn(async () => ({ summary: { withheld: 1 } })) });

  it('paired-fifths-check declares it; judged-pages does not', () => {
    expect(containsWrongLeaf('paired-fifths-check')).toBe(true);
    expect(containsWrongLeaf('judged-pages')).toBe(false);
  });
  it('a recorded wrong page is held and withheld in the same call', async () => {
    const s = spies();
    const r = await recordPageVerdicts(fakeDb([p1, p2]), input('paired-fifths-check', [wrongV(p1), okV(p2)]), { contain: s });
    expect(r.inserted).toBe(1);
    expect(r.containment?.contained).toEqual([{ book_id: 'b1', pages: [12], hold: 'held', withheld: 1 }]);
    expect(s.withhold).toHaveBeenCalledTimes(1);
  });
  it('a re-run of a recorded run contains nothing twice', async () => {
    const s = spies();
    const dup = vi.fn(async () => { throw Object.assign(new Error('dup'), { code: 11000 }); });
    const r = await recordPageVerdicts(fakeDb([p1, p2], dup), input('paired-fifths-check', [wrongV(p1), okV(p2)]), { contain: s });
    expect(r.already).toBe(1);
    expect(s.hold).not.toHaveBeenCalled();
  });
  it('a row kept only for measurement (reader_warning false) contains nothing', async () => {
    const s = spies();
    await recordPageVerdicts(fakeDb([p1, p2]), input('paired-fifths-check', [wrongV(p1), okV(p2)], { reader_warning: false }), { contain: s });
    expect(s.hold).not.toHaveBeenCalled();
  });
  it('a method without the flag contains nothing', async () => {
    const s = spies();
    await recordPageVerdicts(fakeDb([p1, p2]), input('judged-pages', [wrongV(p1), okV(p2)]), { contain: s });
    expect(s.hold).not.toHaveBeenCalled();
  });
});
