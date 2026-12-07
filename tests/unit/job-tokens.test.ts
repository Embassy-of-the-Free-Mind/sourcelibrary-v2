// job-tokens.mjs (#1879): one job's token total from its transcripts, its claudeCall() log and its agy rows.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain .mjs script
import { jobTokens } from '../../scripts/workers/job-tokens.mjs';
// @ts-expect-error plain .mjs script
import { defaultUsageLog } from '../../scripts/lib/claude-cli.mjs';

const jl = (rows: object[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
const msg = (id: string, model: string, u: object) => ({ type: 'assistant', message: { id, model, usage: u } });

describe('job-tokens.mjs', () => {
  it('sums session (once per message id, subagents included), claudeCall and agy rows of this job only', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jt-'));
    const tr = path.join(dir, 'proj');
    fs.mkdirSync(path.join(tr, 's1', 'subagents'), { recursive: true });
    fs.writeFileSync(path.join(tr, 's1.jsonl'), jl([
      msg('m1', 'claude-opus-5-5', { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 }),
      msg('m1', 'claude-opus-5-5', { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100, cache_creation_input_tokens: 50 }), // same message, second line
      msg('m2', '<synthetic>', { input_tokens: 999 }),
      { type: 'user', message: { content: 'hi' } },
    ]) + '{"type":"assistant","message":{"id":"partial');
    fs.writeFileSync(path.join(tr, 's1', 'subagents', 'a.jsonl'), jl([msg('m3', 'claude-sonnet-5-5', { input_tokens: 1, output_tokens: 2 })]));
    const calls = path.join(dir, 'claude-calls.jsonl');
    fs.writeFileSync(calls, jl([{ model: 'haiku', ok: true, input: 2, cache_read: 0, cache_create: 632, output: 4 }, { model: 'haiku', ok: false, input: 1, output: 0 }]));
    const agy = path.join(dir, 'agy');
    fs.mkdirSync(agy);
    fs.writeFileSync(path.join(agy, '2026-12-04.jsonl'), jl([{ at: '2026-12-04T09:00:00Z', claude_job: 'j1', model: 'g', usage: { input_tokens: 1000 } }]));
    fs.writeFileSync(path.join(agy, '2026-12-05.jsonl'), jl([
      { at: '2026-12-05T09:00:00Z', claude_job: 'j1', account: '.agy-milo', model: 'g', usage: { input_tokens: 7, output_tokens: 3, thinking_tokens: 2, cache_read_tokens: 1, total_tokens: 13 } },
      { at: '2026-12-05T09:01:00Z', claude_job: 'other', model: 'g', usage: { input_tokens: 500 } },
      { at: '2026-12-05T09:02:00Z', claude_job: 'j1', model: 'g', not_called: true, usage: null },
    ]));
    const r = jobTokens({ job: 'j1', transcripts: [tr], calls, agyDir: agy, since: '2026-12-05T08:00:00Z' });
    expect(r.session).toEqual({ 'claude-opus-5-5': { requests: 1, input: 10, output: 5, cache_read: 100, cache_write: 50 }, 'claude-sonnet-5-5': { requests: 1, input: 1, output: 2 } });
    expect(r.calls).toEqual({ haiku: { calls: 2, input: 3, output: 4, cache_write: 632 } });
    expect(r.agy).toEqual({ '.agy-milo/g': { calls: 1, input: 7, output: 3, thinking: 2, cache_read: 1 } });
    expect(r.total_tokens).toBe(165 + 3 + 639 + 13);
  });
  it('missing sources are empty, not errors', () => {
    expect(jobTokens({ job: 'x', transcripts: ['/nope'], calls: '/nope.jsonl', agyDir: '/nope' })).toEqual({ session: {}, calls: {}, agy: {}, total_tokens: 0 });
  });
  it('claudeCall logs to the job scratch folder inside a job, and an explicit log wins', () => {
    expect(defaultUsageLog({ JOB_SCRATCH: '/data/j1' })).toBe('/data/j1/claude-calls.jsonl');
    expect(defaultUsageLog({ JOB_SCRATCH: '/data/j1', CLAUDE_CLI_USAGE_LOG: '/x.jsonl' })).toBe('/x.jsonl');
    expect(defaultUsageLog({})).toBeUndefined();
  });
});
