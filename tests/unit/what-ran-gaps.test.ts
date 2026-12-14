// #2182 step 1, part C: the gap between what a route declares and what ran is the alarm.
import { describe, expect, it } from 'vitest';
import { WAIVERS, findGaps, newGaps, gapPush, waiverFor, normModel } from '../../scripts/lib/what-ran-gaps.mjs';
import { buildAlertPushes } from '../../scripts/lib/stage-coverage.mjs';
import { STAGES } from '../../scripts/lib/route-stages.mjs';
import { AGY_TRANSLATE_ENGINE, CLI_TRANSLATE_LANES } from '../../scripts/lib/translation-routing.mjs';

const AGY_MODEL = normModel(CLI_TRANSLATE_LANES[AGY_TRANSLATE_ENGINE].model);

// A two-route world: Latin on the agy lane (seam pass declared yes), everything else on the agy lane (no seam pass).
const tr = {
  default: { engine: 'gemini-3.1-flash-lite' },
  rows: [
    { id: 'latin-cli', channel: 'cli', engine: AGY_TRANSLATE_ENGINE, match: { language_prefix: ['latin'] } },
    { id: 'everything-cli', channel: 'cli', engine: AGY_TRANSLATE_ENGINE, match: { any: true } },
  ],
};
const cells = (yes: string[]) => Object.fromEntries(STAGES.map((s) => [s.id, { runs: yes.includes(s.id) ? 'yes' : 'no' }]));
const table = {
  stages: STAGES,
  routes: [
    { task: 'translation', kind: 'routing row', id: 'latin-cli', engine: AGY_TRANSLATE_ENGINE, channel: 'cli', languages: ['latin'], stages: cells(['seam_pass', 'script_guard']) },
    { task: 'translation', kind: 'routing row', id: 'everything-cli', engine: AGY_TRANSLATE_ENGINE, channel: 'cli', languages: ['any'], stages: cells(['script_guard']) },
    { task: 'translation', kind: 'default', id: 'default', engine: 'gemini-3.1-flash-lite', channel: 'batch', languages: ['any'], stages: cells(['script_guard']) },
  ],
};
// promptArmFor's shape: the agy model and Flash-Lite keep the inline-notes prompt, Opus takes PLAIN.
const promptArmFor = ({ model }: { model: string }) => ({ arm: /opus/.test(model) ? 'plain' : 'default', why: 'fixture' });
const fired = (over: Record<string, number | null> = {}) => STAGES.map((s) => ({ stage: s.id, count: s.id in over ? over[s.id] : (s.id === 'script_guard' ? null : 0) }));
const read = (model: string, language: string, pages: number, prompt = 'Standard Translation 21', arm = 'inline') => ({ model, prompt, arm, kind: 'read', site: null, lane: null, language, pages, books: 1 });

const day = '2026-12-12';
const pushesFor = (whatRan: any, waivers: any[] = []) => {
  const gaps = findGaps({ whatRan, tr, table, promptArmFor, waivers });
  return buildAlertPushes({ stages: [], stalled: [], collectorAgeHours: 0, agingUncollected: 0, routeGapPush: gapPush(newGaps(gaps, []), day) });
};

describe('findGaps: the positive control', () => {
  it('a day with pages and zero stage firings produces exactly one push', () => {
    const whatRan = { day, translation: [read(AGY_MODEL, 'latin', 1500)], stages: fired() };
    const pushes = pushesFor(whatRan);
    expect(pushes).toHaveLength(1);
    expect(pushes[0].priority).toBe('high');
    expect(pushes[0].body).toContain('seam_pass fired 0 times; route latin-cli declares it and wrote 1,500 pages');
  });
  it('the same day with a waiver for the stage produces none', () => {
    const whatRan = { day, translation: [read(AGY_MODEL, 'latin', 1500)], stages: fired() };
    const waivers = [{ stage: 'seam_pass', route: 'all', reason: 'fixture', issue: '#2182', since: '2026-12-01' }];
    expect(pushesFor(whatRan, waivers)).toHaveLength(0);
  });
  it('a waiver dated after the day does not apply', () => {
    const whatRan = { day, translation: [read(AGY_MODEL, 'latin', 1500)], stages: fired() };
    expect(pushesFor(whatRan, [{ stage: 'seam_pass', route: 'all', reason: 'x', issue: '#1', since: '2026-12-13' }])).toHaveLength(1);
  });
  it('a stage that fired, or has no countable product (null), is no gap', () => {
    expect(pushesFor({ day, translation: [read(AGY_MODEL, 'latin', 1500)], stages: fired({ seam_pass: 3 }) })).toHaveLength(0);
    expect(pushesFor({ day, translation: [read(AGY_MODEL, 'latin', 1500)], stages: fired({ seam_pass: null }) })).toHaveLength(0);
  });
  it('a small batch with no firing is listed but does not page (the seam pass stores only what it rewrote)', () => {
    const whatRan = { day, translation: [read(AGY_MODEL, 'latin', 135)], stages: fired() };
    expect(findGaps({ whatRan, tr, table, promptArmFor, waivers: [] }).map((g) => [g.key, g.loud])).toEqual([['b:seam_pass:latin-cli', false]]);
    expect(pushesFor(whatRan)).toHaveLength(0);
  });
  it('a route that wrote nothing owes no stage', () => {
    expect(pushesFor({ day, translation: [read(AGY_MODEL, 'german', 1500)], stages: fired() })).toHaveLength(0);
  });
});

describe('findGaps (a): an engine + prompt no live route declares', () => {
  it('an engine no route names', () => {
    const gaps = findGaps({ whatRan: { day, translation: [read('claude-sonnet-5-5', 'latin', 5)], stages: fired({ seam_pass: 1 }) }, tr, table, promptArmFor, waivers: [] });
    expect(gaps.map((g) => g.key)).toEqual(['a:claude-sonnet-5-5:inline']);
    expect(gaps[0].text).toContain('no live route names this engine');
  });
  it('a named engine with the other prompt arm', () => {
    const t2 = { ...table, routes: [...table.routes, { task: 'translation', kind: 'routing row', id: 'pali-cli-opus', engine: 'claude-opus-5-5', channel: 'cli', languages: ['pali'], stages: cells([]) }] };
    const tr2 = { ...tr, rows: [{ id: 'pali-cli-opus', channel: 'cli', engine: 'claude-opus-5-5', match: { language_prefix: ['pali'] } }, ...tr.rows] };
    const whatRan = { day, translation: [read('claude-opus-5-5', 'latin', 1635), read('claude-opus-5-5', 'latin', 1632, 'Plain Translation 22', 'plain')], stages: fired({ seam_pass: 1 }) };
    const gaps = findGaps({ whatRan, tr: tr2, table: t2, promptArmFor, waivers: [] });
    expect(gaps.map((g) => g.key)).toEqual(['a:claude-opus-5-5:inline']);
    expect(gaps[0].text).toContain('its routes declare the PLAIN prompt');
  });
  it('-preview and the +agy-cli suffix fold to the route model; edits and corrections are not reads', () => {
    const whatRan = { day, translation: [read('gemini-3.1-flash-lite-preview', 'english', 50, 'English Modernization v1'), { ...read('claude-opus-5-5', 'latin', 4, 'Correction 1', 'other') }, { ...read('x', 'latin', 9), kind: 'edit' }], stages: fired({ seam_pass: 1 }) };
    expect(findGaps({ whatRan, tr, table, promptArmFor, waivers: [] })).toEqual([]);
  });
});

describe('paged once per new gap', () => {
  it('a key PAGED in an earlier snapshot is not pushed again; one only stored (no push sent) is', () => {
    const gaps = [{ key: 'b:seam_pass:latin-cli', loud: true, text: 't', pages: 1 }, { key: 'a:m:inline', loud: true, text: 'u', pages: 1 }, { key: 'a:q:inline', loud: false, text: 'q', pages: 1 }];
    expect(newGaps(gaps, [{ paged: ['b:seam_pass:latin-cli'] }, null, { error: 'x' }]).map((g) => g.key)).toEqual(['a:m:inline']);
    // stored loud but never paged (--no-push, or ntfy refused): pages tonight
    expect(newGaps(gaps, [{ gaps: [{ key: 'a:m:inline', loud: true }] }]).map((g) => g.key)).toEqual(['b:seam_pass:latin-cli', 'a:m:inline']);
    // the same stage silent on a second route pages, though the first route was paged
    expect(newGaps([{ key: 'b:seam_pass:german-cli', loud: true, text: 'g', pages: 1 }], [{ paged: ['b:seam_pass:latin-cli'] }]).map((g) => g.key)).toEqual(['b:seam_pass:german-cli']);
    expect(gapPush([], day)).toBeNull();
  });
});

describe('WAIVERS', () => {
  it('every waiver names a stage, a reason, an issue number and a date', () => {
    const ids = new Set(STAGES.map((s) => s.id));
    for (const w of WAIVERS) {
      expect(ids.has(w.stage), w.stage).toBe(true);
      expect(w.issue, w.stage).toMatch(/#\d+/);
      expect(w.reason.length, w.stage).toBeGreaterThan(10);
      expect(w.since, w.stage).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(w.route).toBeTruthy();
    }
    expect(waiverFor('lane_judge', 'any', '2026-12-12')).toBeTruthy();
    expect(waiverFor('lane_judge', 'any', '2026-11-24')).toBeNull();
  });
});
