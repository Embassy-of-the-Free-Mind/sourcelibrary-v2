import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { buildCatalogueUpdates, buildBatchPrompt, buildClassifyPrompt, outOfScopeFlag, OUT_OF_SCOPE_RULE, DESCRIBE_BOOK_RULE } from '../../scripts/lib/catalogue-classify.mjs';
import { gapFilter, SPEND_HOLD_REASONS, CATALOGUE_GAP_FILTER, ledgerToday, between, CLAUDE_STOP } from '../../scripts/workers/catalogue-agy-lane.mjs';

const book = { id: 'b1', title: 'Liber de arte', language: 'Latin', categories: ['alchemy'] };

describe('out of scope (#1925): a flag for review, never a hide', () => {
  it('is stored as ai_metadata.out_of_scope and changes no public field', () => {
    const { updates } = buildCatalogueUpdates(book, { confidence: 'high', categories: [], out_of_scope: true, out_of_scope_reason: 'New Thought manual' }, { model: 'claude-cli:claude-haiku-5-5' });
    expect(updates.ai_metadata.out_of_scope).toEqual({ flag: true, reason: 'New Thought manual' });
    expect(updates.ai_metadata.out_of_scope_reason).toBeUndefined();
    expect(updates.visible).toBeUndefined();
    expect(updates.hidden).toBeUndefined();
    expect(Object.keys(updates).some((k) => k.startsWith('collections'))).toBe(false);
  });
  it('false keeps a false flag with no reason; no answer stores nothing', () => {
    expect(outOfScopeFlag(false, 'x')).toEqual({ flag: false, reason: null });
    expect(outOfScopeFlag(undefined, null)).toBeNull();
    const { updates } = buildCatalogueUpdates(book, { confidence: 'high' }, { model: 'm' });
    expect(updates.ai_metadata.out_of_scope).toBeUndefined();
  });
  it('is asked only when the caller opts in, so Phase 1.6 prompts are unchanged', () => {
    expect(buildBatchPrompt([book])).not.toContain('out_of_scope');
    expect(buildClassifyPrompt(book, [])).not.toContain('out_of_scope');
    expect(buildBatchPrompt([book], { outOfScope: true })).toContain(OUT_OF_SCOPE_RULE);
    expect(buildClassifyPrompt(book, [], { outOfScope: true, describeBookOnly: true })).toContain(DESCRIBE_BOOK_RULE);
  });
});

describe('subject tags', () => {
  it('drops model tags off the offered list but keeps existing ones', () => {
    const b = { ...book, categories: ['atlas-map'] };
    const { updates } = buildCatalogueUpdates(b, { confidence: 'high', categories: ['almanac', 'astrology', 'archaeology'] }, { model: 'm' });
    expect(updates.categories).toEqual(['atlas-map', 'astrology']);
  });
});

describe('spend holds (--spend-holds)', () => {
  it('off: the gap filter is unchanged and refuses every held book', () => {
    expect(gapFilter()).toBe(CATALOGUE_GAP_FILTER);
    expect(CATALOGUE_GAP_FILTER['pipeline_auto.hold']).toEqual({ $exists: false });
  });
  it('on: admits only the named spend holds, never a containment hold', () => {
    const f = gapFilter({ spendHolds: true });
    expect(f['pipeline_auto.hold']).toBeUndefined();
    const reasons = f.$or[1]['pipeline_auto.hold.reason'].$in;
    expect(reasons).toEqual([...SPEND_HOLD_REASONS]);
    for (const r of reasons) expect(r).not.toMatch(/wrong-leaf|invented|contained|shift|by-eye|tibetan/);
  });
});

describe('claude pacing ledger', () => {
  it('sums only today\'s rows', () => {
    const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cat-')), 'l.jsonl');
    const now = new Date('2026-12-08T10:00:00Z');
    fs.writeFileSync(f, [
      { ts: '2026-12-08T01:00:00.000Z', input: 2, cache_create: 100, cache_read: 0, output: 50, cost_usd: 0.01 },
      { ts: '2026-12-07T23:00:00.000Z', input: 2, cache_create: 9999, output: 1 },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n{torn');
    expect(ledgerToday(f, now)).toEqual({ calls: 1, usd: 0.01, tokens: 152 });
    expect(ledgerToday(f + '.missing', now)).toEqual({ calls: 0, usd: 0, tokens: 0 });
  });
  it('stops a run only on a limit or login reply', () => {
    expect(CLAUDE_STOP.test('Failed to authenticate: this login reached its time limit')).toBe(true);
    expect(CLAUDE_STOP.test("You've hit your limit · resets 3pm")).toBe(true);
    expect(CLAUDE_STOP.test('could not generate an accurate answer')).toBe(false);
    expect(CLAUDE_STOP.test('exit 143')).toBe(false);
  });
  it('reads the answer between the markers', () => {
    expect(between('x <<<BEGIN>>>{"a":1}<<<END>>> y')).toBe('{"a":1}');
    expect(between('{"a":1}')).toBe('{"a":1}');
  });
});
