/**
 * v3 #1330: every agy call writes one line of what it carried to the per-call usage log beside the job ledger, after
 * it returns, with agy's own token counts. Before this, OCR, the seam pass and split detection logged no tokens
 * anywhere a meter could read, and the 11-29 audit (#1320) had to call them "not logged". A fake `agy` on PATH plays
 * the CLI.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-usage-'));
const bin = path.join(tmp, 'bin');
const quota = path.join(tmp, 'agy-quota');
let agyCall: (args: string[], cwd: string, opts?: { killAfterMs?: number; agyHome?: string }) => Promise<{ text: string; cls: string | null }>;
let logCallUsage: (row: object, opts: { dir: string; now?: Date; job?: string; account?: string }) => boolean;

beforeAll(async () => {
  fs.mkdirSync(bin);
  fs.mkdirSync(quota);
  process.env.PATH = `${bin}:${process.env.PATH}`;
  process.env.AGY_JOB_LEDGER = path.join(quota, 'jobs');
  process.env.AGY_JOB = 'usage-log-test';
  process.env.MODEL_LIMITS_DIR = path.join(tmp, 'limits');
  const reply = JSON.stringify({ status: 'SUCCESS', response: 'read', usage: { input_tokens: 4100, output_tokens: 900, thinking_tokens: 0, cache_read_tokens: 2000, total_tokens: 5000 } });
  fs.writeFileSync(path.join(bin, 'agy'), `#!/bin/sh\nprintf '%s\\n' '${reply}'\n`, { mode: 0o755 });
  // @ts-expect-error — plain .mjs helper, no types
  ({ agyCall, logCallUsage } = await import('../../scripts/lib/agy-cli.mjs'));
});

const rows = () => fs.readdirSync(path.join(quota, 'usage')).flatMap((f) => fs.readFileSync(path.join(quota, 'usage', f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));

describe('per-call agy usage log (#1330)', () => {
  it('writes one row per call with the job, model and agy usage, beside the ledger', async () => {
    const r = await agyCall(['-p', 'x', '--model', 'gemini-3.8-flash-low'], tmp);
    expect(r.cls).toBeNull();
    const got = rows();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ job: 'usage-log-test', account: 'main', model: 'gemini-3.8-flash-low', turns: 1, cls: null, usage: { input_tokens: 4100, cache_read_tokens: 2000, output_tokens: 900 } });
    expect(typeof got[0].at).toBe('string');
    // the ledger still has its row: the two count the same call
    expect(fs.readdirSync(path.join(quota, 'jobs'))).toHaveLength(1);
  });

  it('writes nothing where there is no ledger parent dir (a laptop), and never throws', () => {
    expect(logCallUsage({ model: 'm' }, { dir: path.join(tmp, 'nowhere', 'usage') })).toBe(false);
    expect(fs.existsSync(path.join(tmp, 'nowhere'))).toBe(false);
  });

  it('names the agy account a call ran on (#1514): the agyHome option, else AGY_HOME, else main', async () => {
    const before = rows().length;
    const home = path.join(tmp, '.agy-james');
    fs.mkdirSync(home);
    await agyCall(['-p', 'x', '--model', 'gemini-4-hydrogen-low'], tmp, { agyHome: home });
    process.env.AGY_HOME = path.join(tmp, '.agy-milo');
    try { await agyCall(['-p', 'x', '--model', 'gemini-4-hydrogen-low'], tmp); } finally { delete process.env.AGY_HOME; }
    expect(rows().slice(before).map((r) => r.account)).toEqual(['.agy-james', '.agy-milo']);
  });
});
