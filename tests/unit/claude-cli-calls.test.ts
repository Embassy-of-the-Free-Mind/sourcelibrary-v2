// Per-item `claude -p` calls run clean (#1863). The rule was prose in JOB-HOSTS.md from 2026-11-03 ("per-item claude -p
// calls run lean") and was broken anyway: the USTC judge (#1804) ran 20,000+ calls from the repo, each carrying about
// 43K tokens of Claude Code preamble. A rule broken twice becomes a check.
//
// A script that spawns the Claude CLI must either use scripts/lib/claude-cli.mjs or pass `--setting-sources` on its
// own call (the flag that drops settings, hooks and the global CLAUDE.md; the rest of the clean call travels with it
// in practice). Scripts written before this check are listed in claude-cli-grandfathered.json; the list may only
// shrink. Convert one, then take it off the list.
import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const GRANDFATHERED: string[] = JSON.parse(fs.readFileSync(path.join(__dirname, 'claude-cli-grandfathered.json'), 'utf8'));

// The same shapes the 2026-12-05 survey used: spawn/execFile of 'claude' or a CLAUDE/claudeBin variable, and Python
// subprocess calls on ["claude", ...]. A file that only names `claude` in a brief or a comment does not match.
const SPAWN = [
  /\b(spawn|spawnSync|execFile|execFileSync|execa)\(\s*['"]claude['"]/,
  /\b(spawn|spawnSync|execFile|execFileSync)\(\s*(CLAUDE|CLAUDE_BIN|claudeBin\(\)|claudeBin)\b/,
  /subprocess\.(run|Popen|check_output)\(\s*\[\s*['"]claude['"]/,
];
const CLEAN = [/--setting-sources/, /lib\/claude-cli\.mjs/];

function offenders(): string[] {
  const files = execFileSync('git', ['ls-files', 'scripts'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 << 20 })
    .split('\n').filter((f) => /\.(mjs|cjs|js|ts|py)$/.test(f));
  return files.filter((f) => {
    let s: string;
    try { s = fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch { return false; }
    return SPAWN.some((r) => r.test(s)) && !CLEAN.some((r) => r.test(s));
  }).sort();
}

describe('claude -p calls from scripts', () => {
  const found = offenders();
  it('a new script that spawns the Claude CLI uses the clean call (scripts/lib/claude-cli.mjs)', () => {
    const fresh = found.filter((f) => !GRANDFATHERED.includes(f));
    expect(fresh, `These scripts spawn \`claude\` without the clean call. Use claudeCall() from scripts/lib/claude-cli.mjs `
      + '(or pass --setting-sources "" --strict-mcp-config --system-prompt "<one line>" and run from an empty folder). #1863').toEqual([]);
  });
  it('the grandfathered list only names scripts that still need it', () => {
    const stale = GRANDFATHERED.filter((f) => !found.includes(f));
    expect(stale, 'These scripts are clean or gone: take them off tests/unit/claude-cli-grandfathered.json').toEqual([]);
  });
});
