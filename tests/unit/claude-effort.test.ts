// Effort is pinned on every shared `claude -p` call and recorded with it (#2151): without `--effort` the CLI takes a
// default from a catalogue Anthropic serves, which can change with no change in this repo.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error -- plain .mjs module
import { claudeCliArgs, claudeCall, claudeEffort, effortArgs, effortOf, CLAUDE_EFFORT_DEFAULT } from '../../scripts/lib/claude-cli.mjs';

const valueAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

describe('claude -p effort pin', () => {
  const saved = process.env.CLAUDE_CLI_EFFORT;
  afterEach(() => { if (saved === undefined) delete process.env.CLAUDE_CLI_EFFORT; else process.env.CLAUDE_CLI_EFFORT = saved; });

  it('every call carries an explicit --effort, medium (the CLI default on 2026-12-10) by default', () => {
    delete process.env.CLAUDE_CLI_EFFORT;
    expect(CLAUDE_EFFORT_DEFAULT).toBe('medium');
    const args: string[] = claudeCliArgs({ model: 'opus' });
    expect(valueAfter(args, '--effort')).toBe('medium');
  });

  it('a run can set it, a call can set it, and a caller\'s own --effort is not doubled', () => {
    expect(claudeEffort({ CLAUDE_CLI_EFFORT: 'xhigh' })).toBe('xhigh');
    expect(valueAfter(claudeCliArgs({ effort: 'low' }), '--effort')).toBe('low');
    const own: string[] = claudeCliArgs({ extraArgs: ['--effort', 'medium'] });
    expect(own.filter((a) => a === '--effort')).toHaveLength(1);
    expect(effortOf(own)).toBe('medium');
    expect(effortArgs(['--effort', 'max'])).toEqual([]);
    const eq: string[] = claudeCliArgs({ extraArgs: ['--effort=low'] });
    expect(eq.filter((a) => a.startsWith('--effort'))).toEqual(['--effort=low']);
    expect(effortOf(eq)).toBe('low');
    expect(() => claudeCliArgs({ effort: 'hgih' })).toThrow(/not one of/);
  });

  it('an unknown level stops the call instead of running at the CLI default', async () => {
    expect(() => claudeEffort({ CLAUDE_CLI_EFFORT: 'hgih' })).toThrow(/not one of/);
    process.env.CLAUDE_CLI_EFFORT = 'hgih';
    const r = await claudeCall('x', { bin: '/bin/false', usageLog: null });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not one of/);
  });

  it('the level that ran is returned and written to the usage log', async () => {
    delete process.env.CLAUDE_CLI_EFFORT;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'effort-'));
    const bin = path.join(dir, 'claude');
    // A fake CLI that answers with the args it was given, in the CLI's JSON envelope.
    fs.writeFileSync(bin, `#!/usr/bin/env node\nprocess.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({is_error:false,result:JSON.stringify(process.argv.slice(2)),usage:{},modelUsage:{'claude-opus-5-5':{outputTokens:1}}})));\n`);
    fs.chmodSync(bin, 0o755);
    const log = path.join(dir, 'calls.jsonl');
    const r = await claudeCall('hi', { bin, model: 'opus', effort: 'medium', usageLog: log, label: 't' });
    expect(r.ok).toBe(true);
    expect(valueAfter(JSON.parse(r.text), '--effort')).toBe('medium');
    expect(r.effort).toBe('medium');
    expect(JSON.parse(fs.readFileSync(log, 'utf8').trim()).effort).toBe('medium');
  });

  it('the OCR reader and the translator pin it too (they spawn the CLI themselves)', () => {
    const root = path.resolve(__dirname, '../..');
    for (const f of ['scripts/batch/claude-ocr.mjs', 'scripts/batch/claude-translate.mjs']) {
      const src = fs.readFileSync(path.join(root, f), 'utf8');
      for (const line of src.split('\n').filter((l) => /spawn\((CLI|'claude'),/.test(l) || /const args = \['-p'/.test(l))) {
        if (/spawn\('claude', args,/.test(line)) continue; // args built on the line before
        expect(line, `${f}: ${line.trim().slice(0, 80)}`).toMatch(/--effort|effortArgs/);
      }
      expect(src, f).toMatch(/effort: (EFFORT|r\.effort)/); // recorded in the page meta
    }
  });
});
