/**
 * model-prior (#1557): step 0 of the new-model test prices a model from list price x tokens over the stored list
 * dollars one account-week buys. These pin the arithmetic on the stored #1476 / #1397 files (the dry run the issue
 * names as done) and the one refusal: no price from a single meter block under one point of a week.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { baseModel, listCostOfRow, summarize, calibrate, blocksFrom, readRows, weekConstant, predictShare, priceRecord, recordUsdPerItem, perPageAt, COSTS_FILE } from '../../scripts/eval/model-prior.mjs';

const R = path.join(__dirname, '../../scripts/eval');
const records = JSON.parse(fs.readFileSync(COSTS_FILE, 'utf8')).price_records;
const tokens1476 = readRows(path.join(R, 'gemini4-1476/results/tokens.jsonl'));
const NEON = { input: 3, output: 15 };

describe('model-prior', () => {
  it('maps a thinking level to its catalogue model', () => {
    expect(baseModel('gemini-4-neon-low')).toBe('gemini-4-neon');
    expect(baseModel('gemini-4-hydrogen-low+agy-cli')).toBe('gemini-4-hydrogen');
    expect(priceRecord(records, 'gemini-4-carbon-low').list_price.output).toBe(20);
  });

  it('bills Gemini thinking once (agy output already includes it, #1924), and prices claude -p usage with cache write 2x and cache read 0.1x', () => {
    expect(listCostOfRow({ input: 1e6, output: 1e6, thinking: 1e6 }, NEON)).toBeCloseTo(18, 6);
    // a stored #1397 Haiku call: in 2, cw 13193, cr 649, out 6594 -> its own list_usd 0.00594229
    expect(listCostOfRow({ in: 2, cw: 13193, cr: 649, out: 6594 }, { input: 0.1, output: 0.5 })).toBeCloseTo(0.00594229, 6);
    expect(listCostOfRow({ list_usd: 0.004 }, NEON)).toBe(0.004);
  });

  it("agy's output already includes thinking: Neon Medium's output less thinking is Carbon Low's text, page by page (#1924)", () => {
    // Carbon Low does not think. If `output` excluded thinking, Neon Medium would write five times Carbon's text for the
    // same page read; less its thinking, the two are the same length.
    const reads = (arm: string) => new Map(tokens1476.filter((r) => r.task === 'ocr' && r.arm === arm).map((r) => [r.item, r]));
    const carbon = reads('gemini-4-carbon-low');
    const neon = reads('gemini-4-neon-medium');
    const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
    const shared = [...carbon.keys()].filter((k) => neon.has(k));
    expect(shared.length).toBe(57);
    expect(Math.abs(median(shared.map((k) => neon.get(k).output - neon.get(k).thinking - carbon.get(k).output)))).toBeLessThan(150);
    expect(median(shared.map((k) => neon.get(k).output - carbon.get(k).output))).toBeGreaterThan(3000);
    expect(tokens1476.every((r) => (r.output ?? 0) >= (r.thinking ?? 0))).toBe(true);
  });

  it("prices Neon Low's #1476 calls at list (0.061 / 0.054 / 0.053, medians; #1557 read 0.084 / 0.080 / 0.071 with thinking counted twice)", () => {
    const s = summarize(tokens1476, 'gemini-4-neon-low', NEON);
    expect(s.ocr.median_usd.toFixed(3)).toBe('0.061');
    expect(s.translation.median_usd.toFixed(3)).toBe('0.054');
    expect(s.picture.median_usd.toFixed(3)).toBe('0.053');
  });

  it('derives list $ per account-week from pooled blocks, and Haiku from the #1397 window', () => {
    const tasks = ['ocr', 'translation'];
    const neon = calibrate(blocksFrom(path.join(R, 'gemini4-1476/results/scores.json'), 'gemini-4-neon-low', tokens1476, NEON, tasks));
    expect(Math.round(neon.usd_per_week)).toBe(1591);
    expect(neon.under_price_floor).toBe(true);
    const arms = { 'gemini-4-hydrogen-low': { input: 1.5, output: 7.5 }, 'gemini-4-neon-low': NEON, 'gemini-4-carbon-low': { input: 4, output: 20 }, 'gemini-4-neon-medium': NEON };
    const pooled = calibrate(Object.entries(arms).flatMap(([a, p]) => blocksFrom(path.join(R, 'gemini4-1476/results/scores.json'), a, tokens1476, p, tasks)));
    expect(Math.round(pooled.usd_per_week)).toBe(records.plans.agy.list_usd_per_account_week.mid);
    const haiku = calibrate(blocksFrom(path.join(R, 'haiku-uses-1397/results/part-a.json'), 'haiku', [], null));
    expect(Math.round(haiku.usd_per_week)).toBe(819);
  });

  it('refuses a price from one meter block under one point', () => {
    expect(() => calibrate([{ label: 'one block', points: 0.28, list_usd: 4.87 }])).toThrow(/refusing/);
    expect(() => calibrate([{ label: 'one block', points: 3, list_usd: 24 }])).not.toThrow();
  });

  it('uses Haiku its own constant and every other model its plan, and predicts a range', () => {
    expect(weekConstant(records, 'claude-haiku-5-5').mid).toBe(819);
    expect(weekConstant(records, 'claude-sonnet-5-5').mid).toBe(2080);
    // agy: the four #1476 arms pooled (read + translation blocks), not one 0.13-point Hydrogen block
    const agy = weekConstant(records, 'gemini-4-hydrogen-low');
    expect([agy.lo, agy.mid, agy.hi]).toEqual([1591, 2057, 2496]);
    const w = weekConstant(records, 'gemini-4-neon-low');
    const s = predictShare(0.085, w);
    expect(s.lo).toBeLessThan(s.mid);
    expect(s.mid).toBeLessThan(s.hi);
    expect(recordUsdPerItem(priceRecord(records, 'gemini-4-hydrogen-low'), 'gemini-4-hydrogen-low', 'ocr')).toBeCloseTo(0.027766, 5);
  });

  it("stores Hydrogen's tokens per page on 4-page calls as #1548's calls give them, and never another call size (#1572)", () => {
    const calls = zlib.gunzipSync(fs.readFileSync(path.join(R, 'route-judge-6740/results/haiku-cell-1548/calls-hydrogen.jsonl.gz')))
      .toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((c) => c.pages && c.usage?.length);
    const pages = calls.reduce((t, c) => t + c.pages.length, 0);
    const sum = (k: string) => calls.reduce((t, c) => t + c.usage.reduce((u: number, x: Record<string, number>) => u + (x[k] ?? 0), 0), 0);
    const rec = priceRecord(records, 'gemini-4-hydrogen-low');
    const t = perPageAt(rec, 'gemini-4-hydrogen-low', 'ocr', 4);
    expect([t.n_calls, t.n_pages]).toEqual([calls.length, pages]);
    expect([t.input, t.output, t.thinking]).toEqual([Math.round(sum('input') / pages), Math.round(sum('output') / pages), Math.round(sum('thinking') / pages)]);
    expect(t.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(t.source).toMatch(/#1548/);
    expect(t.usd_per_item).toBeCloseTo(listCostOfRow(t, rec.list_price), 9);
    expect(perPageAt(rec, 'gemini-4-hydrogen-low', 'ocr', 10)).toBeNull();
    expect(perPageAt(rec, 'gemini-4-hydrogen-low', 'translation', 4)).toBeNull();
  });

  it('keeps list-price priors out of the cash price table', async () => {
    const { MODEL_PRICING } = await import('../../scripts/lib/model-pricing.mjs');
    for (const m of Object.keys(records.models).filter((k) => k.startsWith('gemini-4'))) {
      expect(Object.keys(MODEL_PRICING).some((k) => k.startsWith(m))).toBe(false);
    }
  });
});
