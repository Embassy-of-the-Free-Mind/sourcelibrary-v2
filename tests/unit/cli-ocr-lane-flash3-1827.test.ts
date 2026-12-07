// #1827: the re-read of Latin print pages that serve the old 3 Flash text (cli-ocr-lane.mjs --reread-source=flash3).
import { describe, expect, it } from 'vitest';
import {
  parseRereadSource, REREAD_SOURCES, REREAD_LANE, REREAD_FLASH3_LANE, LITE_MODELS, correctablePageMatch, rereadReadArgs, rereadApplyArgs,
} from '../../scripts/batch/cli-ocr-lane.mjs';
import { servedByReread } from '../../scripts/lib/router-binding.mjs';
import { LANES } from '../../scripts/eval/lane-judge-sampler.mjs';
import { DEFAULT_EXCLUDE } from '../../scripts/batch/english-repair-lane.mjs';

describe('--reread-source (#1827)', () => {
  it('defaults to the Flash-Lite re-read, unchanged', () => {
    const s = parseRereadSource(undefined);
    expect([s.key, s.lane, s.cell]).toEqual(['lite', REREAD_LANE, 'lite']);
    expect(REREAD_SOURCES.lite.models).toEqual([...LITE_MODELS]);
    expect(correctablePageMatch('b', [])['ocr.model']).toEqual({ $in: LITE_MODELS });
    expect(correctablePageMatch('b', [])['ocr.pipeline']).toEqual({ $ne: REREAD_LANE });
  });
  it('flash3 takes the 3 Flash pages, stamps its own lane, and only Latin', () => {
    const s = parseRereadSource('flash3');
    expect([s.lane, s.cell, s.languages]).toEqual([REREAD_FLASH3_LANE, 'flash3', ['Latin']]);
    const m = correctablePageMatch('b', [], { models: s.models, lane: s.lane });
    expect([m['ocr.model'], m['ocr.pipeline'], m['ocr.edited_by']]).toEqual([{ $in: ['gemini-3-flash-preview'] }, { $ne: REREAD_FLASH3_LANE }, { $exists: false }]);
    expect(() => parseRereadSource('opus')).toThrow(/--reread-source/);
  });
  it('the reader and the writer carry the lane, and the writer marks the English stale under it', () => {
    const r = rereadReadArgs({ cli: 'c', ids: 'i', dir: 'd', job: 'j', perCall: 4, lane: REREAD_FLASH3_LANE });
    const a = rereadApplyArgs({ cli: 'c', ids: 'i', dir: 'd', reason: 'x', apply: true, lane: REREAD_FLASH3_LANE });
    expect(r).toContain(`--lane=${REREAD_FLASH3_LANE}`);
    expect(a).toEqual(expect.arrayContaining([`--lane=${REREAD_FLASH3_LANE}`, `--mark-stale=${REREAD_FLASH3_LANE}`, '--print-only', '--apply']));
    expect(rereadApplyArgs({ cli: 'c', ids: 'i', dir: 'd', reason: 'x', apply: false })).toContain(`--lane=${REREAD_LANE}`);
  });
  it('the route check names the latin-flash3/print cell', () => {
    expect(servedByReread({ languages: ['Latin'], perCall: 4, source: 'flash3', model: 'gemini-4-hydrogen-low' }))
      .toEqual([{ lane: 'reread-flash3', cell: 'latin-flash3/print', route: 'agy-h4-low@4-read' }]);
    expect(servedByReread({ languages: ['Latin'], perCall: 4, model: 'gemini-4-hydrogen-low' })[0].cell).toBe('latin-lite/print');
  });
  it('the lane judge draws it beside the 3 Flash text it replaced; the English repair lane leaves its pages to the stale lane', () => {
    const L = LANES.find((l) => l.lane === REREAD_FLASH3_LANE);
    expect([L?.enabled, L?.cell('Latin'), L?.draft_route, L?.reason.test('#1827 Latin 3 Flash re-read lane, route x')]).toEqual([true, 'latin-flash3', '3flash', true]);
    expect(DEFAULT_EXCLUDE).toContain(REREAD_FLASH3_LANE);
  });
});
