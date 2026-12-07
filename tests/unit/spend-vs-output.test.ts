/**
 * scripts/analytics/spend-vs-output.mjs (v3 #1330): the fold that marks each token figure measured or estimated, and
 * the name rules that put a lane in a stage. The estimate is the part a reader cannot check from the email, so it is
 * pinned here: missing ledger requests are priced at the measured mean, never silently counted as zero.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error — plain .mjs script, no types
import { fold, stageOf, laneOf, normUsage, claudeLane, writeStage, boxOfHost, readUsageLog } from '../../scripts/analytics/spend-vs-output.mjs';

const row = (o: Record<string, unknown>) => ({ day: '2026-11-26', stage: 'translate', lane: 'cli-translate-finish', model: 'gemini-3.8-flash-low', source: 'run-log', calls: 0, requests: 0, measured_requests: 0, input: 0, output: 0, thinking: 0, cache_read: 0, cache_write: 0, ...o });

describe('fold', () => {
  it('prices the ledger requests the logs missed at the measured mean, and says so', () => {
    const t = fold([
      row({ source: 'agy-ledger', lane: 'cli-translate-finish-8482', calls: 10 }),
      row({ requests: 4, measured_requests: 4, input: 3000, output: 1000 }),
    ]);
    expect(t).toHaveLength(1);
    expect(t[0].calls).toBe(10);
    expect(t[0].tokens_basis).toBe('measured+estimated');
    expect(t[0].tokens).toBe(10_000); // 4 measured at 1,000 a request, 6 more at the same mean
    expect(t[0].basis).toMatch(/measured 4 of 10/);
  });

  it('prices a stage with no measured request at the model-wide mean, labelled estimated with n', () => {
    const t = fold([
      row({ stage: 'ocr:split', lane: 'split-book', source: 'agy-ledger', calls: 5 }),
      row({ stage: 'ocr:first', requests: 2, measured_requests: 2, input: 30_000, cache_read: 10_000 }),
    ]);
    const split = t.find((r: { stage: string }) => r.stage === 'ocr:split');
    expect(split.tokens_basis).toBe('estimated');
    expect(split.tokens).toBe(100_000);
    expect(split.basis).toMatch(/n=2/);
  });

  it('keeps Claude lanes measured, with calls = measured requests', () => {
    const t = fold([row({ stage: 'qa', model: 'claude-opus-5-5', source: 'claude-transcript', calls: 3, requests: 3, measured_requests: 3, cache_read: 900, output: 30 })]);
    expect(t[0]).toMatchObject({ calls: 3, tokens: 930, tokens_basis: 'measured' });
  });

  it('marks an agy stage with nothing to price it by as none, not zero-measured', () => {
    const t = fold([row({ model: 'gemini-4-argon-high', source: 'agy-ledger', calls: 3 })]);
    expect(t[0].tokens_basis).toBe('none');
  });
});

describe('readUsageLog', () => {
  it('counts a whole day only, and never a call a locked model refused', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svo-'));
    const row = (o: object) => JSON.stringify({ job: 'cli-ocr-lane-2026-11-30', model: 'gemini-3.8-flash-low', turns: 1, usage: { input_tokens: 100, output_tokens: 10 }, ...o });
    fs.writeFileSync(path.join(dir, '2026-11-30.jsonl'), row({ at: '2026-11-30T20:00:00Z' }) + '\n'); // first, partial day
    fs.writeFileSync(path.join(dir, '2026-12-01.jsonl'), [row({ at: '2026-12-01T01:00:00Z', turns: 2 }), row({ at: '2026-12-01T02:00:00Z', not_called: true, usage: null })].join('\n') + '\n');
    const rows = new Map();
    const acc = { m: rows, add: (day: string, stage: string, lane: string, model: string, source: string, o: { calls: number; usage: object }) => rows.set(`${day}|${source}`, { day, stage, lane, model, source, ...o }) };
    const { n, days } = readUsageLog(acc, dir, '2026-11-30', '2026-12-01');
    expect([...days]).toEqual(['2026-12-01']);
    expect(n).toBe(1);
    expect(rows.get('2026-12-01|agy-usage-log')).toMatchObject({ stage: 'ocr:lane', calls: 2 });
  });
});

describe('names', () => {
  it('puts lanes in stages', () => {
    expect(stageOf('cli-translate-finish-8482')).toBe('translate');
    expect(stageOf('cli-translate-first-read')).toBe('translate');
    expect(stageOf('cli-ocr-first-read-7701')).toBe('ocr:first');
    expect(stageOf('cli-ocr-lane-7089')).toBe('ocr:lane');
    expect(stageOf('split-book')).toBe('ocr:split');
    expect(stageOf('pipeline-orchestrator')).toBe('ocr:split');
    expect(stageOf('enrich-agy')).toBe('enrich');
    expect(stageOf('spare-pf-20261127-main-1')).toBe('qa');
    expect(stageOf('seam-lean-6742')).toBe('seam');
    expect(stageOf('loop-reread-1013')).toBe('ocr:reread');
    expect(stageOf('posthog-dump-822')).toBe('other');
    expect(stageOf('image-extract-worker')).toBe('pictures'); // priced on its own line by pipeline-runway (#1577)
  });
  it('drops dates from lane names', () => {
    expect(laneOf('cli-ocr-lane-2026-11-27')).toBe('cli-ocr-lane');
    expect(laneOf('cli-ocr-20261127082020-3691362')).toBe('cli-ocr');
  });
  it('names Claude transcript lanes from their project dir', () => {
    expect(claudeLane('-mnt-HC-Volume-105839809-worktrees-job-loeb-split-1256')).toBe('loeb-split-1256');
    expect(claudeLane('-mnt-HC-Volume-105839809-jobs-spare-audit-tmp-second-reader-sealed-x')).toBe('spare-audit');
    expect(claudeLane('-root-sourcelibrary', 'Reply with exactly: OK')).toBe('claude-preflight');
  });
  it('reads usage in agy, claude -p and Anthropic shapes', () => {
    expect(normUsage({ input_tokens: 5, output_tokens: 2, thinking_tokens: 1, cache_read_tokens: 3 })).toMatchObject({ input: 5, output: 2, thinking: 1, cache_read: 3 });
    expect(normUsage({ input: 1, cache_creation: 4, cache_read: 2, output: 3 })).toMatchObject({ cache_write: 4 });
    expect(normUsage({ cache_creation_input_tokens: 7, cache_read_input_tokens: 9 })).toMatchObject({ cache_write: 7, cache_read: 9 });
    expect(normUsage({})).toBeNull();
  });
  it('maps page writes to stages and hosts to boxes', () => {
    expect(writeStage('translation', { site: 'scripts/lib/seam-pass.mjs' })).toBe('seam');
    expect(writeStage('ocr', { pipe: 'opus-correct-en-1273', site: 'scripts/batch/cli-ocr.mjs' })).toBe('repair');
    expect(writeStage('ocr', { pipe: 'agy-first-read-7701' })).toBe('ocr:first');
    expect(writeStage('ocr', { site: 'scripts/batch/cli-ocr.mjs', job: 'cli-ocr' })).toBe('ocr:lane');
    const m = [{ name: 'gex45', aliases: ['gex45-1'] }];
    expect(boxOfHost('gex45-1', m)).toBe('gex45');
    expect(boxOfHost(undefined, m)).toBe('unattributed');
  });
});
