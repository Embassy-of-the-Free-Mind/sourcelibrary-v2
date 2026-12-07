import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs module
import { SELLABLE_HOLD_REASONS, holdExclusion, isSuryaOcr } from '../../scripts/dataset/sellable-rules.mjs';

const held = (reason?: string) => ({ pipeline_auto: { hold: reason === undefined ? {} : { reason } } });

describe('sellable dataset hold allow-list (v2#7823)', () => {
  it('admits exactly the three routing families Derek named', () => {
    expect([...SELLABLE_HOLD_REASONS.keys()].sort()).toEqual([
      'gpu-backlog-5660', 'paddle-zh-5600-ocr-only', 'paddle-zh-6388-ocr-only',
      'scans-only-publish-7176', 'scans-only-publish-7270',
    ]);
    for (const r of SELLABLE_HOLD_REASONS.keys()) expect(holdExclusion(held(r))).toBeNull();
  });

  it('keeps containment, wrong-leaf, Surya and unknown holds out', () => {
    for (const r of ['wrong-leaf-contain-627', 'hebrew-mss-invented-8632', 'harvard-strip-contained-7947',
      'sanskrit-print-surya-lane', 'paddle-zh-6388-excluded', 'acquisition-wave-2026-10-images-only', 'scans-only-publish-9999']) {
      expect(holdExclusion(held(r))).toBe(`held:${r}`);
    }
    expect(holdExclusion(held())).toBe('held:unnamed');
  });

  it('an unheld book passes the hold rule', () => {
    expect(holdExclusion({})).toBeNull();
    expect(holdExclusion({ pipeline_auto: {} })).toBeNull();
  });
});

describe('Surya OCR is never sold (v3 #95)', () => {
  it('matches by source, model or the Sanskrit gpu-print pipeline', () => {
    expect(isSuryaOcr({ source: 'surya' })).toBe(true);
    expect(isSuryaOcr({ model: 'surya-2' })).toBe(true);
    expect(isSuryaOcr({ pipeline: 'gpu-print-sa-2026-11' })).toBe(true);
    expect(isSuryaOcr({ source: 'gpu-print', model: 'paddleocr-vl' })).toBe(false);
    expect(isSuryaOcr(undefined)).toBe(false);
  });
});
