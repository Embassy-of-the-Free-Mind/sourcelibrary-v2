// The claude-usage ledger (#367; Derek 2026-12-02: "Can't the count happen when each job is done?"): transcripts are
// counted once, at the source, so they can leave the box in a day or two. These tests hold the ledger to the raw
// readers' own rules (one message over several lines counts once, also across midnight; nothing counted twice when a
// file grows, is read half-way, or a run dies between its writes) and check that /admin/tokens' rollup and
// spend-vs-output's readClaude give the same numbers from the ledger as from the raw files.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain .mjs script, no declarations
import { updateLedger, readLedger, rawTotals, totalsByDay, checkCounted } from '../../scripts/workers/claude-usage-ledger.mjs';
// @ts-expect-error plain .mjs script, no declarations
import { newRollup, feedLine, feedRow, finishRollup } from '../../scripts/maintenance/token-usage-push.mjs';
// @ts-expect-error plain .mjs script, no declarations
import { readClaude } from '../../scripts/analytics/spend-vs-output.mjs';

const tmps: string[] = [];
afterEach(() => { tmps.splice(0).forEach((t) => fs.rmSync(t, { recursive: true, force: true })); });

const usage = (o = 100) => ({ input_tokens: 3, output_tokens: o, cache_read_input_tokens: 1000, cache_creation_input_tokens: 500, cache_creation: { ephemeral_1h_input_tokens: 500, ephemeral_5m_input_tokens: 0 } });
const asst = (id: string, ts: string, o = 100, content: unknown[] = [], model = 'claude-opus-5-5') =>
  JSON.stringify({ type: 'assistant', timestamp: ts, message: { id, model, usage: usage(o), content } });
const user = (text: string, ts: string) => JSON.stringify({ type: 'user', timestamp: ts, message: { content: text } });
const sleepCall = [{ type: 'tool_use', name: 'Bash', input: { command: 'sleep 60' } }];

const setup = () => {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'cul-'));
  tmps.push(t);
  const home = path.join(t, '.claude');
  const dir = path.join(t, 'ledger');
  const proj = path.join(home, 'projects');
  const file = (project: string, session: string, lines: string[], sub = false) => {
    const d = sub ? path.join(proj, project, session, 'subagents') : path.join(proj, project);
    fs.mkdirSync(d, { recursive: true });
    const f = path.join(d, sub ? 'agent-1.jsonl' : `${session}.jsonl`);
    fs.writeFileSync(f, lines.map((l) => `${l}\n`).join(''));
    return f;
  };
  const update = (o: object = {}) => updateLedger({ dir, homes: [home], waitMs: 1000, now: Date.parse('2026-11-30T12:00:00Z'), ...o });
  return { t, home, dir, proj, file, update };
};
const T = '2026-11-29T10:00:00.000Z';

describe('claude-usage-ledger', () => {
  it('counts a message once although its usage repeats on each line, and once across midnight', async () => {
    const s = setup();
    s.file('-root-worktrees-job-a', 's1', [user('go', T), asst('m1', T), asst('m1', T), asst('m2', '2026-11-29T23:59:59.900Z'), asst('m2', '2026-11-30T00:00:00.100Z')]);
    await s.update();
    const t = totalsByDay(readLedger({ dir: s.dir, since: '2026-11-20' }).rows);
    expect(t.reduce((a: number, d: { req: number }) => a + d.req, 0)).toBe(2);
    expect(t.map((d: { day: string }) => d.day)).toEqual(['2026-11-29']);
  });

  it('reads only what was added since the last run, and a half-written line only once it is complete', async () => {
    const s = setup();
    const f = s.file('-root-worktrees-job-a', 's1', [asst('m1', T)]);
    await s.update();
    fs.appendFileSync(f, `${asst('m2', T)}\n${asst('m3', T).slice(0, 40)}`);
    await s.update();
    let rows = readLedger({ dir: s.dir, since: '2026-11-20' }).rows;
    expect(rows.reduce((a: number, r: { req: number }) => a + r.req, 0)).toBe(2);
    expect(checkCounted(s.dir, [path.join(s.proj, '-root-worktrees-job-a')])[0].ok).toBe(false);
    fs.appendFileSync(f, `${asst('m3', T).slice(40)}\n`);
    await s.update();
    rows = readLedger({ dir: s.dir, since: '2026-11-20' }).rows;
    expect(rows.reduce((a: number, r: { req: number }) => a + r.req, 0)).toBe(3);
    expect(checkCounted(s.dir, [path.join(s.proj, '-root-worktrees-job-a')])[0].ok).toBe(true);
  });

  it('voids a run that died between its rows and its offsets: nothing twice, nothing lost', async () => {
    const s = setup();
    s.file('-root-worktrees-job-a', 's1', [asst('m1', T), asst('m2', T)]);
    await s.update();
    // Simulate the crash: the run wrote rows and ids but not its offsets.
    const st = JSON.parse(fs.readFileSync(path.join(s.dir, 'state.json'), 'utf8'));
    const ghost = st.last_run;
    st.pending = 'dead-run';
    for (const f of Object.values(st.files) as { off: number }[]) f.off = 0;
    fs.writeFileSync(path.join(s.dir, 'state.json'), JSON.stringify(st));
    const rowsFile = fs.readdirSync(s.dir).find((n) => n.endsWith('.jsonl'))!;
    const again = fs.readFileSync(path.join(s.dir, rowsFile), 'utf8').replaceAll(ghost, 'dead-run');
    fs.appendFileSync(path.join(s.dir, rowsFile), again);
    fs.appendFileSync(path.join(s.dir, 'seen', '2026-11-29.ids'), 'dead-run m1\ndead-run m2\n');
    // While it is pending, readers skip it.
    expect(readLedger({ dir: s.dir, since: '2026-11-20' }).rows.reduce((a: number, r: { req: number }) => a + r.req, 0)).toBe(2);
    // The original run's ids also say m1, m2 were counted, so the re-read adds nothing; the dead run's rows stay out.
    await s.update();
    const st2 = JSON.parse(fs.readFileSync(path.join(s.dir, 'state.json'), 'utf8'));
    expect(st2.voided).toContain('dead-run');
    expect(readLedger({ dir: s.dir, since: '2026-11-20' }).rows.reduce((a: number, r: { req: number }) => a + r.req, 0)).toBe(2);
  });

  it('recounts the bytes of a voided run when its ids were the only record', async () => {
    const s = setup();
    s.file('-root-worktrees-job-a', 's1', [asst('m1', T)]);
    await s.update();
    const st = JSON.parse(fs.readFileSync(path.join(s.dir, 'state.json'), 'utf8'));
    // The first run itself died after writing: its rows and ids are void, so the next run must count m1 again.
    st.pending = st.last_run;
    for (const f of Object.values(st.files) as { off: number }[]) f.off = 0;
    fs.writeFileSync(path.join(s.dir, 'state.json'), JSON.stringify(st));
    await s.update();
    expect(readLedger({ dir: s.dir, since: '2026-11-20' }).rows.reduce((a: number, r: { req: number }) => a + r.req, 0)).toBe(1);
  });

  it('commits in chunks and still totals the same as one pass', async () => {
    const a = setup(), b = setup();
    for (const s of [a, b]) for (let i = 0; i < 6; i++) s.file(`-root-worktrees-job-j${i}`, `s${i}`, [asst(`m${i}`, T), asst(`m${i}b`, T, 7)]);
    await a.update({ chunkBytes: 100 });
    await b.update();
    const ta = totalsByDay(readLedger({ dir: a.dir, since: '2026-11-20' }).rows);
    const tb = totalsByDay(readLedger({ dir: b.dir, since: '2026-11-20' }).rows);
    expect(ta).toEqual(tb);
    expect(new Set(readLedger({ dir: a.dir, since: '2026-11-20' }).rows.map((r: { run: string }) => r.run)).size).toBeGreaterThan(1);
  });

  it('gives /admin/tokens and spend-vs-output the same numbers as the raw transcripts', async () => {
    const s = setup();
    s.file('-root-worktrees-job-a', 's1', [user('go', T), asst('m1', T, 10, sleepCall), asst('m2', '2026-11-29T11:00:00.000Z'), asst('m2', '2026-11-29T11:00:00.000Z')]);
    s.file('-root-worktrees-job-a', 's1', [asst('m3', T, 5, [], 'claude-sonnet-5-5')], true);
    s.file('-root-jobs-pf-x-tmp-1', 's2', [user('Reply with exactly: OK', T), asst('m4', '2026-11-28T09:00:00.000Z')]);
    await s.update();
    const ledger = readLedger({ dir: s.dir, since: '2026-11-20' });
    expect(totalsByDay(ledger.rows)).toEqual(totalsByDay(await rawTotals({ homes: [s.home], since: '2026-11-20', until: '2026-11-30' })));

    // /admin/tokens: feedRow over ledger rows == feedLine over the raw lines.
    const viaRows = newRollup();
    for (const r of ledger.rows) feedRow(viaRows, r);
    const viaLines = newRollup();
    const since = Date.parse('2026-11-20T00:00:00Z');
    for (const [f, ctx] of [
      [path.join(s.proj, '-root-worktrees-job-a', 's1.jsonl'), { label: 'a', session: 's1', isSub: false }],
      [path.join(s.proj, '-root-worktrees-job-a', 's1', 'subagents', 'agent-1.jsonl'), { label: 'a', session: 's1', isSub: true }],
      [path.join(s.proj, '-root-jobs-pf-x-tmp-1', 's2.jsonl'), { label: 'pf-x', session: 's2', isSub: false }],
    ] as const) {
      const fileState = { afterSleep: false };
      for (const l of fs.readFileSync(f, 'utf8').split('\n')) if (l) feedLine(viaLines, l, { account: 'unknown', since, ...ctx }, fileState);
    }
    const a = finishRollup(viaRows), b = finishRollup(viaLines);
    const byKey = (x: { day: string; account: string; model: string }, y: { day: string; account: string; model: string }) => `${x.day}${x.account}${x.model}`.localeCompare(`${y.day}${y.account}${y.model}`);
    expect([...a.days].sort(byKey)).toEqual([...b.days].sort(byKey));
    expect(a.hours).toEqual(b.hours);
    expect(a.signals).toEqual(b.signals);
    expect(a.jobs.map((j: { req: number; cost: number; polls: number; sub: number }) => [j.req, j.cost, j.polls, j.sub]).sort())
      .toEqual(b.jobs.map((j: { req: number; cost: number; polls: number; sub: number }) => [j.req, j.cost, j.polls, j.sub]).sort());
    expect(a.signals.reduce((t: number, x: { polls: number }) => t + x.polls, 0)).toBe(1);

    // spend-vs-output: readClaude from the ledger == readClaude from the raw files.
    const acc = () => { const m = new Map(); return { m, add: (day: string, stage: string, lane: string, model: string, source: string, { requests = 0, usage = null as null | Record<string, number> } = {}) => {
      const k = [day, stage, lane, model, source].join('|'); const r = m.get(k) ?? { requests: 0, input: 0, output: 0, cache_read: 0, cache_write: 0 };
      r.requests += requests; if (usage) for (const f of ['input', 'output', 'cache_read', 'cache_write']) r[f] += usage[f]; m.set(k, r); } }; };
    const fromLedger = acc(), fromRaw = acc();
    readClaude(fromLedger, [s.home], '2026-11-20', '2026-11-30', ledger);
    readClaude(fromRaw, [s.home], '2026-11-20', '2026-11-30');
    expect(Object.fromEntries(fromLedger.m)).toEqual(Object.fromEntries(fromRaw.m));
    expect([...fromRaw.m.keys()].some((k) => k.includes('claude-preflight'))).toBe(true);
  });
});
