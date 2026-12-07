// claude-job.sh: each new DECISION line is also posted on the issue it names (#8551).
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../scripts/workers/claude-job.sh');
// Source the wrapper's functions, point JD/LOGD at a temp tree, and put a fake `gh` first on PATH that
// writes each call's issue number and body to calls/<n>.<i>.
const setup = (logLines: string[], brief = 'Lands: #9000\nPR: no\n') => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cjd-'));
  for (const d of ['jd', 'log', 'bin', 'calls']) fs.mkdirSync(path.join(root, d));
  fs.writeFileSync(path.join(root, 'jd', 'j1.brief.txt'), brief);
  fs.writeFileSync(path.join(root, 'log', 'j1.log'), logLines.join('\n') + '\n');
  fs.writeFileSync(path.join(root, 'bin', 'gh'),
    `#!/bin/bash\n[ "$1 $2" = "issue comment" ] || exit 0\nn=$3; shift 3\nwhile [ $# -gt 0 ]; do [ "$1" = --body ] && b=$2; shift; done\n` +
    `i=$(ls "${root}/calls" | wc -l); printf '%s' "$b" > "${root}/calls/$n.$i"\n`, { mode: 0o755 });
  return root;
};
const run = (root: string, env: Record<string, string> = {}) => {
  const r = spawnSync('bash', ['-c', `CLAUDE_JOB_LIB=1 source "${SCRIPT}" 2>/dev/null; JD="${root}/jd"; LOGD="${root}/log"; collect_decisions j1`],
    { encoding: 'utf8', env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}`, ...env } });
  return r.status;
};
const calls = (root: string) => fs.readdirSync(path.join(root, 'calls')).sort()
  .map((f) => ({ issue: f.split('.')[0], body: fs.readFileSync(path.join(root, 'calls', f), 'utf8') }));

describe('claude-job.sh collect_decisions posts each new DECISION on its issue', () => {
  it('groups lines by the last #NNNN in the line, falling back to the Lands issue', () => {
    const root = setup([
      'DECISION: merge PR #8116 first? — default: yes (#7263)',
      'DECISION: second question — default: no (#7263)',
      'DECISION: a line with no issue — default: wait',
    ]);
    expect(run(root)).toBe(0);
    const c = calls(root);
    expect(c.map((x) => x.issue).sort()).toEqual(['7263', '9000']);
    const main = c.find((x) => x.issue === '7263')!.body;
    expect(main).toContain('- DECISION: merge PR #8116 first? — default: yes (#7263)');
    expect(main).toContain('- DECISION: second question — default: no (#7263)');
    expect(c.find((x) => x.issue === '9000')!.body).toContain('a line with no issue');
    expect(fs.readFileSync(path.join(root, 'jd', 'decisions.txt'), 'utf8').split('\n').filter(Boolean)).toHaveLength(3);
  });
  it('posts nothing for a line already in decisions.txt (a resumed job re-reads its whole log)', () => {
    const root = setup(['DECISION: q — default: yes (#7263)']);
    run(root);
    run(root);
    expect(calls(root)).toHaveLength(1);
  });
  it('posts nothing when DECISION_COMMENTS=0, and still records the line', () => {
    const root = setup(['DECISION: q — default: yes (#7263)']);
    run(root, { DECISION_COMMENTS: '0' });
    expect(calls(root)).toHaveLength(0);
    expect(fs.readFileSync(path.join(root, 'jd', 'decisions.txt'), 'utf8')).toContain('| j1 | DECISION: q');
  });
  it('a line with no issue and `Lands: none` is recorded but not posted', () => {
    const root = setup(['DECISION: q — default: wait'], 'Lands: none\n');
    run(root);
    expect(calls(root)).toHaveLength(0);
  });
});

describe('claude-job.sh collect_decisions marks a reworded repeat (#520)', () => {
  const FIRST = 'DECISION: resume the remaining Tibetan pages after the weekly reset on this account — default: yes (#6740)';
  const REWORDED = 'DECISION: resume the remaining Tibetan pages after the weekly reset — default: wait (#6740)';
  const rows = (root: string) => fs.readFileSync(path.join(root, 'jd', 'decisions.txt'), 'utf8').split('\n').filter(Boolean);
  const seed = (root: string, row: string) => fs.writeFileSync(path.join(root, 'jd', 'decisions.txt'), row + '\n');

  it('writes a reworded question as [REPEAT of <date>], uncounted and not posted', () => {
    const root = setup([REWORDED]);
    seed(root, `2026-11-01 | j1 | ${FIRST}`);
    expect(run(root)).toBe(0);
    expect(rows(root)[1]).toMatch(/^\[REPEAT of 2026-11-01\] \d{4}-\d\d-\d\d \| j1 \| DECISION: resume/);
    expect(calls(root)).toHaveLength(0);
  });
  it('finds the earlier row when it is already marked, and from the job before a move', () => {
    const root = setup([REWORDED]);
    seed(root, `[DECIDED 2026-11-18 yes] 2026-11-01 | j1-mv | ${FIRST}`);
    run(root);
    expect(rows(root)[1]).toMatch(/^\[REPEAT of 2026-11-01\] /);
  });
  it('keeps a different question on the same issue', () => {
    const root = setup(['DECISION: merge the Latin router table before the release window closes — default: yes (#6740)']);
    seed(root, `2026-11-01 | j1 | ${FIRST}`);
    run(root);
    expect(rows(root)[1]).toMatch(/^\d{4}-\d\d-\d\d \| j1 \| DECISION: merge/);
    expect(calls(root)).toHaveLength(1);
  });
  it('keeps the same words on another issue, from another job, or with no issue at all', () => {
    for (const [line, row] of [
      [REWORDED.replace('#6740', '#7263'), `2026-11-01 | j1 | ${FIRST}`],
      [REWORDED, `2026-11-01 | other-job | ${FIRST}`],
      [REWORDED.replace(' (#6740)', ''), `2026-11-01 | j1 | ${FIRST.replace(' (#6740)', '')}`],
    ]) {
      const root = setup([line]);
      seed(root, row);
      run(root);
      expect(rows(root)[1]).toMatch(/^\d{4}-\d\d-\d\d \| j1 \| DECISION: /);
    }
  });
  it('keeps two different questions asked in one run', () => {
    const root = setup([FIRST, 'DECISION: merge the Latin router table before the release window closes — default: yes (#6740)']);
    run(root);
    expect(rows(root).filter((r) => r.startsWith('[REPEAT'))).toHaveLength(0);
    expect(rows(root)).toHaveLength(2);
  });
});

// Review-and-take (v3#1718): a change taken after an independent read is reported, not asked.
describe('claude-job.sh review-and-take lines and the reader model (v3#1718)', () => {
  const taken = (root: string) => fs.readFileSync(path.join(root, 'jd', 'taken.txt'), 'utf8').trim().split('\n');
  it('keeps a `TAKEN after review:` line in taken.txt with its words, beside plain TAKEN lines, and asks nothing', () => {
    const root = setup([
      'TAKEN after review: six books show no English until a lane can read them — undo: unset the hold (#437)',
      'TAKEN: used the smaller sample — why: same answer at a tenth of the calls (#437)',
    ]);
    expect(run(root)).toBe(0);
    const t = taken(root);
    expect(t).toHaveLength(2);
    expect(t.some((r) => / \| j1 \| TAKEN after review: six books .* — undo: unset the hold \(#437\)$/.test(r))).toBe(true);
    expect(t.some((r) => / \| j1 \| TAKEN: used the smaller sample/.test(r))).toBe(true);
    expect(calls(root)).toHaveLength(0);
    expect(fs.existsSync(path.join(root, 'jd', 'decisions.txt'))).toBe(false);
    run(root);
    expect(taken(root)).toHaveLength(2);
  });

  const model = (root: string, fable: number | null, env: Record<string, string> = {}) => {
    const limits = path.join(root, 'limits.json');
    const home = path.join(root, 'home');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ oauthAccount: { emailAddress: 'box@example.org' } }));
    if (fable != null) fs.writeFileSync(limits, JSON.stringify({ accounts: [
      { email: 'other@example.org', ok: true, limits: [{ key: 'weekly_scoped:Fable', percent: 99 }] },
      { email: 'box@example.org', ok: true, limits: [{ key: 'weekly_all:all', percent: 95 }, { key: 'weekly_scoped:Fable', percent: fable }] },
    ] }));
    const r = spawnSync('bash', ['-c', `CLAUDE_JOB_LIB=1 source "${SCRIPT}" 2>/dev/null; reader_model`],
      { encoding: 'utf8', env: { ...process.env, CLAUDE_LIMITS_FILE: limits, CLAUDE_CONFIG_DIR: home, READER_MODEL: '', ...env } });
    return r.stdout.trim();
  };
  it('reads on Fable under 80% of this login\'s Fable week, on Opus at 80% or more, and on Fable with no meter', () => {
    const root = setup([]);
    expect(model(root, 79)).toBe('claude-fable-5-2');
    expect(model(root, 80)).toBe('claude-opus-5-5');
    expect(model(setup([]), null)).toBe('claude-fable-5-2');
    expect(model(root, 10, { READER_MODEL: 'claude-opus-5-5' })).toBe('claude-opus-5-5');
  });

  it('the rules a job is given name the three kinds, the reader command and the report line', () => {
    const r = spawnSync('bash', ['-c', `CLAUDE_JOB_LIB=1 source "${SCRIPT}" 2>/dev/null; rules j1`], { encoding: 'utf8' });
    for (const s of ['REVIEW-AND-TAKE', "DEREK'S WORD", 'claude-job.sh reader <packet-file>', 'TAKEN after review: <what it means', 'DECISION: <question>']) {
      expect(r.stdout).toContain(s);
    }
  });
});

describe('claude-job.sh run_reader counts only an answer with a verdict (v3#1718)', () => {
  const read = (answer: object | string) => {
    const root = setup([]);
    const fake = path.join(root, 'bin', 'fakeclaude');
    fs.writeFileSync(fake, `#!/bin/bash\ncat >/dev/null\ncat "${root}/answer"\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(root, 'answer'), typeof answer === 'string' ? answer : JSON.stringify(answer));
    fs.writeFileSync(path.join(root, 'packet.md'), 'ITEM 1: a change\n');
    const r = spawnSync('bash', ['-c', `CLAUDE_JOB_LIB=1 source "${SCRIPT}" 2>/dev/null; JD="${root}/jd"; claude_capped() { "${fake}" "$@"; }; run_reader "${root}/packet.md"`],
      { encoding: 'utf8', env: { ...process.env, TMPDIR: root, READER_MODEL: 'claude-fable-5-2' } });
    return { status: r.status, out: r.stdout, root };
  };
  it('prints the read, the tokens and where the copy is kept', () => {
    const r = read({ type: 'result', result: 'ITEM 1: NO BLOCKING OBJECTION\nReasons not to do it: none found', num_turns: 3, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 } });
    expect(r.status).toBe(0);
    expect(r.out).toMatch(/READ: model=claude-fable-5-2 tokens=115 turns=3 kept=\S+\/jd\/reads\/\S+\.txt/);
    const kept = fs.readdirSync(path.join(r.root, 'jd', 'reads'));
    expect(kept).toHaveLength(1);
    expect(fs.readFileSync(path.join(r.root, 'jd', 'reads', kept[0]), 'utf8')).toContain('ITEM 1: NO BLOCKING OBJECTION');
  });
  it('fails on a limit notice, an error result and an unreadable answer: no READ line', () => {
    for (const a of [{ type: 'result', result: "You've hit your usage limit. It resets at 22:00." }, { type: 'result', is_error: true, result: 'ITEM 1: NO BLOCKING OBJECTION' }, 'not json']) {
      const r = read(a);
      expect(r.status).toBe(4);
      expect(r.out).toContain('READ FAILED');
      expect(r.out).not.toMatch(/^READ: /m);
    }
  });
});
