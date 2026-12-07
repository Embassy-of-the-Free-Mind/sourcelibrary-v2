import { describe, it, expect } from 'vitest';
import { layerKeywords, wantsLayerKeywords, loadLayerKeywords } from '../../scripts/lib/layer-keywords.mjs';
import { contentHash } from '../../scripts/lib/write-provenance.mjs';

// #1434 step 1: a PLAIN page (no <keywords>) gets its index terms from its notes-step doc; a page with <keywords> keeps them.

const ann = (type: string, exact: string, start: number) => ({ type, exact, prefix: '', suffix: '', start, end: start + exact.length, body: 'x', kind: 'commentary', tag: 'note' });

function stubDb(docs: object[], calls: object[] = []) {
  return {
    collection: () => ({
      find: (filter: object) => {
        calls.push(filter);
        return { maxTimeMS: () => ({ toArray: async () => docs }) };
      },
    }),
  };
}

describe('layerKeywords', () => {
  it('takes definition and original anchors, in page order, once each, and skips plain notes', () => {
    expect(layerKeywords([ann('original', 'On Fate', 40), ann('definition', 'prima materia', 3), ann('note', 'the Work', 20), ann('definition', 'Prima materia', 60)]))
      .toEqual(['prima materia', 'On Fate']);
  });
  it('drops a phrase longer than a term and an anchor with no letters', () => {
    expect(layerKeywords([ann('definition', 'a'.repeat(61), 0), ann('original', '1094a', 70), ann('original', '—', 80)])).toEqual(['1094a']);
  });
});

describe('loadLayerKeywords', () => {
  const plain = { id: 'p1', translation: { data: 'The prima materia is purified.' } };
  const inline = { id: 'p2', translation: { data: 'Text.\n<keywords>salt</keywords>' } };

  it('asks only for pages with no <keywords>, and only notes-step sources', async () => {
    const calls: Record<string, unknown>[] = [];
    await loadLayerKeywords(stubDb([], calls), [plain, inline, { id: 'p3' }]);
    expect(wantsLayerKeywords(inline)).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ page_id: { $in: ['p1'] }, source: { $regex: '^notes-step\\/' } });
  });

  it('uses the newest doc of the CURRENT text only', async () => {
    const h = contentHash(plain.translation.data);
    const docs = [
      { page_id: 'p1', data_hash: h, annotations: [ann('definition', 'older run', 4)], created_at: new Date('2026-11-01') },
      { page_id: 'p1', data_hash: 'stale', annotations: [ann('definition', 'old', 0)], created_at: new Date('2026-12-01') },
      { page_id: 'p1', data_hash: h, annotations: [ann('definition', 'prima materia', 4)], created_at: new Date('2026-11-02') },
    ];
    const m = await loadLayerKeywords(stubDb(docs), [plain]);
    expect(m.get('p1')).toEqual(['prima materia']);
  });

  it('never throws: a failed read leaves the map empty', async () => {
    const db = { collection: () => ({ find: () => { throw new Error('down'); } }) };
    expect((await loadLayerKeywords(db, [plain])).size).toBe(0);
  });
});
