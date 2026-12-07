/**
 * /admin/pipeline/now (#7759): how a live crontab line becomes a lane row. Fixtures are real lines from the boxes'
 * crontabs on 2026-10-29 (main and gex45), clipped where the tail did not matter.
 */
import { describe, it, expect } from 'vitest';
import {
  collectCorpusStops, discoverStopFiles, expandGlob, flagsOf, flaggedStops, gateTime, isOneShot, laneTotalsOf, logPathOf, modeOf, parseCrontab,
  parseRoutesOff, pipelineLines, readableRows, redSummary, scriptsOf, stageOf, trailingComment,
} from '../../scripts/maintenance/pipeline-now-push.mjs';
import { judgeStops, STOP_ROWS, stopRowFor } from '../../scripts/lib/lanes.mjs';
import { laneTable, linesByStage, redLines, untilText, type CronLine } from '@/lib/pipeline-now';

const CHAINED = `*/5 * * * * cd /root/sourcelibrary && [ -f scripts/lib/translate-batch-chained.mjs ] && flock -n /tmp/sl-translate-chained.lock bash -c "set -a; source .env.production.local; set +a; node scripts/workers/translate-batch-worker.mjs --chained --tick" >> /var/log/sourcelibrary/translate-chained.log 2>&1`;
const SIKU = `*/15 * * * * export PATH=/usr/local/bin:/root/.local/bin:/usr/bin:/bin; f=/root/sourcelibrary/scripts/batch/siku-translate-lane.mjs; [ -f $f ] && cd /root/sourcelibrary && flock -n /tmp/siku-lane.lock timeout 4h node --no-warnings --env-file=.env.production.local $f run --apply --max-minutes=180 --parallel=6 >> /var/log/sourcelibrary/siku-lane.log 2>&1`;
const OFF = `#OCRFIRST-7701 50 * * * * export PATH=/usr/local/bin:/usr/bin:/bin; f=/root/sourcelibrary/scripts/batch/cli-ocr-lane.mjs; [ -f $f ] && cd /root/sourcelibrary && flock -n /tmp/cli-ocr-correct.lock timeout 110m node --no-warnings --env-file=.env.production.local $f correct --out=/root/jobs/cli-ocr-correct/$(date +\\%F) --max-pages=3000 --concurrency=6 >> /var/log/sourcelibrary/cli-ocr-correct.log 2>&1`;
const READER = `5 1-23/2 * * * export PATH=/usr/local/bin:/usr/bin:/bin AGY_HOME=/root/.agy-james; f=/root/sourcelibrary/scripts/batch/reader-request-lane.mjs; [ -f $f ] && cd /root/sourcelibrary && node --env-file=.env.production.local $f run --max-pages=200 --apply >> /var/log/sourcelibrary/reader-request-lane.log 2>&1`;
const KRAKEN = `*/30 * * * * bash /root/sourcelibrary/scripts/workers/syriac-kraken-relaunch.sh >> /root/syriac-kraken/relaunch.log 2>&1 # syriac-kraken-4883 (remove when the lane is done)`;
const IA = `30 3 * * * cd /root/sourcelibrary && node scripts/workers/ia-ocr-nightly.mjs >> /var/log/sourcelibrary/ia-ocr-nightly.log 2>&1`;
const SPARE = `*/30 * * * * f=/root/sourcelibrary/scripts/workers/spare-lane.py; [ -f $f ] && /usr/bin/python3 $f >> /var/log/sourcelibrary/spare-lane.log 2>&1  # #6395`;
const GPU = `*/5 * * * * /root/bin/gpu-queue.sh >> /var/log/sourcelibrary/gpu-queue.log 2>&1`;

describe('scriptsOf / stageOf', () => {
  it('puts the executed script before one that only appears in an existence guard', () => {
    expect(scriptsOf(CHAINED)[0]).toBe('scripts/workers/translate-batch-worker.mjs');
    expect(stageOf(CHAINED)).toBe('translate');
  });
  it('resolves $f lanes and /root/bin scripts', () => {
    expect(scriptsOf(SIKU)).toEqual(['scripts/batch/siku-translate-lane.mjs']);
    expect(scriptsOf(GPU)).toEqual(['/root/bin/gpu-queue.sh']);
    expect(stageOf(GPU)).toBe('ocr');
    expect(stageOf(KRAKEN)).toBe('ocr');
  });
  it('leaves non-pipeline jobs out', () => {
    expect(stageOf(SPARE)).toBeNull();
  });
  it('reads a QC script that names translation as QC, and FT search as research', () => {
    expect(stageOf('30 7 * * * node scripts/maintenance/mark-stale-translations.mjs --apply')).toBe('qc');
    expect(stageOf('30 1 * * * sh scripts/ft-search/nightly.sh')).toBe('research');
  });
});

describe('flagsOf / modeOf / logPathOf / trailingComment', () => {
  it('keeps flags, joins space-separated values, drops node plumbing', () => {
    expect(flagsOf(SIKU).flags).toEqual(['--apply', '--max-minutes=180', '--parallel=6']);
    expect(flagsOf('node x.mjs --phase 9 --batch 400 --state /root/a.json').flags).toEqual(['--phase=9', '--batch=400', '--state']);
  });
  it('shows an allowlisted env name with its value, never other env', () => {
    expect(flagsOf(READER).env).toEqual(['AGY_HOME=/root/.agy-james']);
    expect(flagsOf('GEMINI_API_KEY=abc node x.mjs').env).toEqual([]);
  });
  it('reads the lane subcommand', () => {
    expect(modeOf(SIKU, 'scripts/batch/siku-translate-lane.mjs')).toBe('run');
    expect(modeOf(OFF, 'scripts/batch/cli-ocr-lane.mjs')).toBe('correct');
    expect(modeOf(CHAINED, 'scripts/workers/translate-batch-worker.mjs')).toBeNull();
  });
  it('finds the log and the trailing comment, not a # inside quotes', () => {
    expect(logPathOf(SIKU)).toBe('/var/log/sourcelibrary/siku-lane.log');
    expect(trailingComment(KRAKEN)).toBe('syriac-kraken-4883 (remove when the lane is done)');
    expect(trailingComment(`node x.mjs --title "a # b" >> /l 2>&1`)).toBe('');
  });
});

describe('parseCrontab / pipelineLines', () => {
  const text = [
    'MAILTO=""', '# Siku lane, see #5600', SIKU, OFF, SPARE,
    `5 22 30 10 * crontab -l | sed -e 's/--max-calls-day=2500/--max-calls-day=600/' | crontab - # enrich-agy SPEND-OUT restore`,
  ].join('\n');
  it('keeps commented-out job lines as disabled with their tag, skips prose comments and env lines', () => {
    const rows = parseCrontab(text);
    expect(rows.map(r => [r.schedule, r.disabled, r.tag])).toEqual([
      ['*/15 * * * *', false, null], ['50 * * * *', true, 'OCRFIRST-7701'], ['*/30 * * * *', false, null], ['5 22 30 10 *', false, null],
    ]);
  });
  it('rows every script line in stage order, a script no rule matches under other; a dated sed on a lane is kept as a one-shot', () => {
    const rows = pipelineLines(text);
    expect(rows.map(r => [r.stage, r.script, r.disabled, r.one_shot])).toEqual([
      ['translate', 'scripts/batch/siku-translate-lane.mjs', false, false],
      ['ocr', 'scripts/batch/cli-ocr-lane.mjs', true, false],
      ['enrich', null, false, true],
      ['other', 'scripts/workers/spare-lane.py', false, false],
    ]);
  });
  it('leaves out a line that runs no script file', () => {
    expect(pipelineLines('*/5 * * * * find /tmp -name "*.lock" -mmin +60 -delete')).toEqual([]);
  });
  it('an other line is judged for FAILING only: a silent log and no registry row leave it without a red verdict (v3#428, v3#1153)', () => {
    const now = new Date('2026-11-16T12:00:00Z');
    const rows = pipelineLines('0 3 * * * node scripts/maintenance/backfill-cover-cards.mjs >> /var/log/cards.log 2>&1',
      { box: 'hetzner', now, logAtOf: () => '2026-10-01T00:00:00Z' });
    expect(rows.map(r => [r.stage, r.red])).toEqual([['other', []]]);
    // Positive control: the same silent log on a staged line is red.
    const staged = pipelineLines('0 3 * * * node scripts/workers/enrich-worker.mjs >> /var/log/cards.log 2>&1',
      { box: 'hetzner', now, logAtOf: () => '2026-10-01T00:00:00Z' });
    expect(staged[0].red.map((r: { flag: string }) => r.flag)).toContain('LOG SILENT');
  });
  it('flags a dated line as one-shot', () => {
    expect(isOneShot('5 22 30 10 *')).toBe(true);
    expect(isOneShot('30 4 1 * *')).toBe(false);
  });
});

describe('gateTime', () => {
  it('reads the time out of a gate id', () => {
    expect(gateTime('qg_translate_202610101657_1rqt')).toBe('2026-10-10T16:57:00.000Z');
    expect(gateTime('x')).toBeNull();
  });
});

describe('page helpers', () => {
  it('laneTable sums per lane × model and orders days', () => {
    const t = laneTable([
      { day: '2026-10-29', lane: 'agy-flash-translate', model: 'gemini-3.8-flash-low', pages: 30 },
      { day: '2026-10-28', lane: 'agy-flash-translate', model: 'gemini-3.8-flash-low', pages: 10 },
      { day: '2026-10-29', lane: 'ai', model: 'claude-opus-5-5', pages: 5 },
    ]);
    expect(t.days).toEqual(['2026-10-28', '2026-10-29']);
    expect(t.lanes[0]).toEqual({ lane: 'agy-flash-translate', model: 'gemini-3.8-flash-low', total: 40, perDay: [10, 30] });
    expect(t.lanes[1].perDay).toEqual([0, 5]);
  });
  it('linesByStage puts live lines before disabled ones', () => {
    const l = (stage: CronLine['stage'], disabled: boolean) => ({ stage, disabled, one_shot: false } as CronLine);
    const g = linesByStage([l('ocr', true), l('qc', false), l('ocr', false)]);
    expect(g.map(x => x.stage)).toEqual(['ocr', 'qc']);
    expect(g[0].lines.map(x => x.disabled)).toEqual([false, true]);
  });
  it('untilText', () => {
    const now = new Date('2026-10-29T22:00:00Z');
    expect(untilText('2026-10-30T22:00:00Z', now)).toBe('in 24 h');
    expect(untilText('2026-10-29T21:00:00Z', now)).toBe('–');
  });
});

describe('red cron lines (#8283)', () => {
  const now = new Date('2026-11-09T08:00:00Z');
  const text = [CHAINED, SIKU, READER, IA, OFF, `*/10 * * * * node /root/sourcelibrary/scripts/batch/new-ocr-thing.mjs run >> /l 2>&1`].join('\n');
  const totals = laneTotalsOf({ translated_per_day: [{ day: '2026-11-08', lane: 'agy-flash-translate', model: 'm', pages: 40 }], ocr_per_day: [] });
  const rows = pipelineLines(text, { box: 'hetzner', now, laneTotals: totals });
  const by = (script: string) => rows.find(r => r.script?.endsWith(script))!;
  it('marks a retired line still live, and the paid flash-lite pattern on it', () => {
    expect(by('translate-batch-worker.mjs').registry?.id).toBe('main-chained-tick');
    expect(by('translate-batch-worker.mjs').red.map((r: { flag: string }) => r.flag)).toEqual(['RETIRED BUT LIVE', 'MATCHES A RETIRED PATTERN']);
  });
  it('a registered current line that wrote pages is clean; one that wrote none is IDLE; a paused one is not judged idle', () => {
    expect(by('reader-request-lane.mjs').red).toEqual([]);
    expect(by('ia-ocr-nightly.mjs').red.map((r: { flag: string }) => r.flag)).toEqual(['IDLE 7 DAYS']);
    expect(by('siku-translate-lane.mjs').registry?.status).toBe('paused');
    expect(by('siku-translate-lane.mjs').red).toEqual([]);
  });
  it('an unknown page-work line is UNREGISTERED; a disabled line is never red', () => {
    expect(by('new-ocr-thing.mjs').red.map((r: { flag: string }) => r.flag)).toEqual(['UNREGISTERED']);
    expect(rows.find(r => r.disabled)!.red).toEqual([]);
  });
  it('without a box, lines carry no verdicts (older callers)', () => {
    expect(pipelineLines(text)[0]).not.toHaveProperty('red');
  });
  it('summarises the red lines for the weekly ntfy and the page', () => {
    const docs = [{ box: 'hetzner', lines: rows }];
    expect(redSummary(docs)).toEqual([
      'hetzner: translate-batch-worker.mjs (RETIRED BUT LIVE, MATCHES A RETIRED PATTERN)',
      'hetzner: new-ocr-thing.mjs run (UNREGISTERED)',
      'hetzner: ia-ocr-nightly.mjs (IDLE 7 DAYS)',
    ]);
    expect(redLines([{ box: 'hetzner', doc: { lines: rows } as never }]).length).toBe(3);
  });
});

describe('stops (STOP_ROWS, #8283)', () => {
  const NOW = new Date('2026-11-11T12:00:00Z');
  // An in-memory filesystem: path -> text, with an optional symlink target.
  const fakeFs = (files: Record<string, { text: string; real?: string }>) => ({
    readdirSync: (d: string) => {
      const p = `${d.replace(/\/$/, '')}/`;
      return [...new Set(Object.keys(files).filter(f => f.startsWith(p)).map(f => f.slice(p.length).split('/')[0]))];
    },
    statSync: (f: string) => { if (!files[f]) throw new Error('ENOENT'); return { isFile: () => true, mtime: new Date('2026-10-30T14:06:00Z') }; },
    realpathSync: (f: string) => files[f]?.real ?? f,
    readFileSync: (f: string) => files[f]?.text ?? '',
    existsSync: (f: string) => Object.keys(files).some(k => k.startsWith(f)),
  });
  const row = (over: object) => ({ id: 'r1', kind: 'stop-file', box: 'main', match: { path: '/root/x/STOP' }, issue: 1234, why: 'w', set_at: '2026-11-01', review_by: '2026-12-01', ...over });

  it('positive control: a planted stop with no row is UNREGISTERED', () => {
    const fs = fakeFs({ '/root/planted-lane/STOP': { text: 'planted by the test' } });
    const found = discoverStopFiles('hetzner', { fsApi: fs as never });
    expect(found.map(f => f.key)).toEqual(['/root/planted-lane/STOP']);
    const out = judgeStops(found, { box: 'hetzner', judged: ['stop-file'], now: NOW, rows: [] });
    expect(out.map(s => s.flags.map(f => f.flag))).toEqual([['UNREGISTERED']]);
  });
  it('positive control: a row past review_by is PAST REVIEW; a row without issue is NO OWNER', () => {
    const rows = [row({ review_by: '2026-11-10' }), row({ id: 'r2', match: { path: '/root/y/STOP' }, issue: null })];
    const found = [{ kind: 'stop-file', box: 'main', key: '/root/x/STOP' }, { kind: 'stop-file', box: 'main', key: '/root/y/STOP' }];
    const out = judgeStops(found, { box: 'main', judged: ['stop-file'], now: NOW, rows });
    expect(out[0].flags.map(f => f.flag)).toEqual(['PAST REVIEW']);
    expect(out[1].flags.map(f => f.flag)).toEqual(['NO OWNER']);
  });
  it('negative control: a registered, in-date, owned stop is clean', () => {
    const out = judgeStops([{ kind: 'stop-file', box: 'main', key: '/root/x/STOP' }], { box: 'main', judged: ['stop-file'], now: NOW, rows: [row({})] });
    expect(out).toHaveLength(1);
    expect(out[0].flags).toEqual([]);
    expect(out[0].issue).toBe(1234);
  });
  it('a row whose stop is gone is a STALE ROW, but only for kinds this report read and its own box', () => {
    const rows = [row({}), row({ id: 'g', kind: 'quality-gate', box: 'corpus', match: { gate: 'qg_1' } })];
    const flagsFor = (judged: string[], box: string) => judgeStops([], { box, judged, now: NOW, rows }).map(s => `${s.id}:${s.flags[0].flag}`);
    expect(flagsFor(['stop-file'], 'hetzner')).toEqual(['r1:STALE ROW']);
    expect(flagsFor([], 'hetzner')).toEqual([]);
    expect(flagsFor(['quality-gate'], 'corpus')).toEqual(['g:STALE ROW']);
  });
  it('a symlinked job dir is one stop (first path found wins), and STOP* globs match STOP-IMPORT and STOP.reason', () => {
    const fs = fakeFs({
      '/mnt/HC_Volume_105839809/tengyur-cli-6361/STOP': { text: 'by-eye gate\nsecond line' },
      '/root/tengyur-cli-6361/STOP': { text: 'by-eye gate\nsecond line', real: '/mnt/HC_Volume_105839809/tengyur-cli-6361/STOP' },
      '/root/acq-wave/STOP-IMPORT': { text: 'cap' },
      '/root/ft-batches/2026-11-11-nightly-0130/STOP.meter-blind-pr8540': { text: 'meter blind' },
    });
    const found = discoverStopFiles('hetzner', { fsApi: fs as never });
    expect(found.map(f => f.key).sort()).toEqual([
      '/mnt/HC_Volume_105839809/tengyur-cli-6361/STOP', '/root/acq-wave/STOP-IMPORT', '/root/ft-batches/2026-11-11-nightly-0130/STOP.meter-blind-pr8540',
    ]);
    expect(found.find(f => f.key.includes('tengyur'))!.detail).toBe('by-eye gate');
    expect(expandGlob('/root/ft-batches/*/STOP*', fs as never)).toHaveLength(1);
  });
  it('the shipped rows cover every stop on the hetzner listing of 2026-11-11', () => {
    for (const key of ['/mnt/HC_Volume_105839809/siku-lane-5600/STOP', '/mnt/HC_Volume_105839809/tengyur-cli-6361/STOP', '/root/acq-wave/STOP-IMPORT',
      // 2026-10-29-05/STOP and 2026-11-11-nightly-0130/STOP.meter-blind-pr8540 were retired 2026-11-15 with their rows (v3#376);
      // /root/gpu-backlog-5660/zh went with its dir (v3#384)
      '/root/ft-batches/2026-11-20-nightly-0130/STOP']) {
      expect(stopRowFor({ kind: 'stop-file', box: 'hetzner', key }), key).not.toBeNull();
    }
    expect(stopRowFor({ kind: 'route-off', box: 'gex45', key: 'la-first-read-armc-7701' })).not.toBeNull();
    expect(stopRowFor({ kind: 'route-off', box: 'hetzner', key: 'la-first-read-armc-7701' })).toBeNull();
  });
  it('a STOP renamed to record its removal is not a stop (v3#384)', () => {
    const fs = fakeFs({
      '/root/ft-batches/2026-10-29-05/STOP.removed-2026-11-15-v3-376': { text: '' },
      '/root/ft-batches/2026-11-11-nightly-0130/STOP.meter-blind-pr8540.removed-2026-11-15-v3-376': { text: 'meter blind' },
      '/root/ft-batches/2026-11-12-nightly-0130/STOP.meter-blind': { text: 'still standing' },
    });
    expect(discoverStopFiles('hetzner', { fsApi: fs as never }).map(f => f.key)).toEqual(['/root/ft-batches/2026-11-12-nightly-0130/STOP.meter-blind']);
  });
  it('a glob row with nothing standing is not STALE; a literal row whose job dir is gone is (v3#384)', () => {
    const rows = [row({ id: 'glob', match: { path: '/root/ft-batches/*-nightly-*/STOP' } }), row({ id: 'gone', match: { path: '/root/gpu-backlog-5660/zh/STOP' } })];
    const readable = readableRows(rows as never, { fsApi: fakeFs({ '/root/acq-wave/STOP-IMPORT': { text: '' } }) as never }) as never[];
    expect(readable).toHaveLength(2);
    expect(judgeStops([], { box: 'main', judged: ['stop-file'], now: NOW, rows: readable }).map(s => `${s.id}:${s.flags[0].flag}`)).toEqual(['gone:STALE ROW']);
  });
  it('a v3 or conceptual-histories owner carries its repo; v2 is the default', () => {
    const egang = stopRowFor({ kind: 'hold-reason', box: 'corpus', key: 'egangotri-mss-95' }) as { issue: number; repo: string };
    expect([egang.issue, egang.repo]).toEqual([95, 'v3']);
    const out = judgeStops([{ kind: 'hold-reason', box: 'corpus', key: 'egangotri-mss-95' }, { kind: 'hold-reason', box: 'corpus', key: 'manifest-only-lazy-pages' }], { box: 'corpus', judged: [], now: NOW });
    expect(out.map(s => (s as { issue_repo: string }).issue_repo)).toEqual(['v3', 'v2']);
  });
  it('parses only disabled routes from the tsv and skips comment lines', () => {
    const tsv = '# off\tcommented\tx\t1\non\tzh\tpaddle-zh\t7546\noff\tla-first\teuro-draft\t7701\t/root/jobs/x\n-\tdash\tx\t5\n#off\thidden\tx\t6';
    expect(parseRoutesOff(tsv, 'gex45').map(r => r.key)).toEqual(['la-first', 'dash']);
  });
  it('stale-row judgement waits for a readable directory or tsv (a missing volume is unknown, not lifted)', () => {
    const rows = (STOP_ROWS as { kind: string; id: string }[]).filter(r => ['stop-file', 'route-off'].includes(r.kind));
    expect(readableRows(rows as never, { fsApi: fakeFs({}) as never, routesRead: false })).toEqual([]);
    const ok = readableRows(rows as never, { fsApi: fakeFs({ '/root/acq-wave/x': { text: '' } }) as never, routesRead: true }) as { id: string }[];
    expect(ok.map(r => r.id)).toContain('route-la-first-read-armc-7701');
    expect(ok.map(r => r.id)).not.toContain('siku-translate-stop');
  });
  it('corpus: holds and NO-GO gates are judged; an unread source judges nothing', () => {
    const report = { held: [{ reason: 'zh-x-1', issue: 1, all: { books: 2, pages: 20 } }, { reason: 'zh-x-1', issue: 1, all: { books: 3, pages: 30 } }, { reason: 'mystery', issue: null, all: { books: 1, pages: 5 } }] };
    const gates = [{ id: 'qg_translate_202610101657_1rqt', step: 'translate', verdict: 'NO-GO', window: { books: 40 }, created_at: new Date('2026-10-10T16:57:00Z') }, { id: 'qg_ok', verdict: 'GO' }];
    const out = collectCorpusStops(report, gates, NOW) as { key: string; kind: string; scope: unknown; set_at: string; flags: { flag: string }[] }[];
    const hold = out.find(s => s.key === 'zh-x-1')!;
    expect(hold.scope).toEqual({ books: 5, pages: 50 });
    expect(hold.flags[0].flag).toBe('UNREGISTERED');
    expect(out.find(s => s.key === 'qg_ok')).toBeUndefined();
    const gate = out.find(s => s.key.startsWith('qg_translate'))!;
    expect(gate.set_at).toBe('2026-10-10');
    expect(gate.flags).toEqual([]);
    expect((collectCorpusStops(null, gates, NOW) as { kind: string }[]).some(s => s.kind === 'hold-reason')).toBe(false);
    expect(flaggedStops([{ box: 'corpus', stops: out }])[0].flags.length).toBeGreaterThan(0);
  });
  it('every shipped row has a unique id, a review date, and an issue or an explicit owner-unknown why', () => {
    const ids = new Set<string>();
    for (const r of STOP_ROWS as { id: string; issue: number | null; why: string; review_by: string }[]) {
      expect(ids.has(r.id), `duplicate ${r.id}`).toBe(false);
      ids.add(r.id);
      expect(r.review_by).toMatch(/^\d{4}-\d\d-\d\d$/);
      if (!r.issue) expect(r.why).toMatch(/owner unknown/);
    }
  });
});
