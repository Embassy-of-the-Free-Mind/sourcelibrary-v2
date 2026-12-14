// #2182 step 2: one file says which engines can run today (infrastructure/engines.json).
//  1. every engine a routing row, router cell, lane or admitted challenger names has a row in the file;
//  2. an unavailable row carries an issue and a review_by date;
//  3. UNAVAILABLE NEVER FALLS THROUGH: no router reads the file, and the engine each routing row and router cell resolves
//     to is the one it resolved to on origin/main when the file was added (2026-12-11, d204f31d4), with agy unavailable.
//     The paid default (Flash-Lite) takes only the books it took then: Loeb-flagged Greek.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  loadEngines, validateEngines, engineForName, engineForStep, routeStatus, routeSteps, nameStatus, engineSkipLine,
  unavailableEngines, engineDisagreements, formatEngines, challengerEngineName,
} from '../../scripts/lib/engines.mjs';
import { engineCensus, namedEngines, censusSources } from '../../scripts/lib/engines-census.mjs';
import { translateLaneForBook } from '../../scripts/lib/translation-routing.mjs';

const ROOT = path.resolve(__dirname, '../..');
const table = loadEngines();
const read = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

describe('engines.json: the rows', () => {
  it('validates', () => {
    expect(() => validateEngines(table)).not.toThrow();
  });

  it('every unavailable row has an issue and a review_by date', () => {
    for (const e of unavailableEngines(table)) {
      expect(e.issue, e.id).toBeTruthy();
      expect(String(e.review_by), e.id).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    const bad = { engines: [{ id: 'x', status: 'unavailable', since: '2026-12-01', why: 'test', issue: 1 }] };
    expect(() => validateEngines(bad)).toThrow(/review_by/);
    expect(() => validateEngines({ engines: [{ id: 'x', status: 'unavailable', since: '2026-12-01', why: 'test', review_by: '2026-12-20' }] })).toThrow(/issue/);
    expect(() => validateEngines({ engines: [{ id: 'x', status: 'off', since: '2026-12-01', why: 'test', issue: 1 }] })).toThrow(/status/);
  });

  it('agy is unavailable today, Claude on the CLI and Flash-Lite on the API are available', () => {
    expect(engineForName(table, 'gemini-4-hydrogen-low+agy-cli')?.status).toBe('unavailable');
    expect(engineForName(table, 'claude-opus-5-5')?.status).toBe('available');
    expect(engineForName(table, 'gemini-3.1-flash-lite')?.status).toBe('available');
  });
});

describe('no engine without a row', () => {
  it('every engine named by a routing row, router cell, lane or challenger resolves to a row', () => {
    const unknown = namedEngines(table).filter((n) => n.unknown.length).map((n) => `${n.kind} ${n.id}: ${n.unknown.join(', ')}`);
    expect(unknown).toEqual([]);
  });

  it('a new engine with no row fails it (positive control)', () => {
    const src = censusSources();
    const tr = { ...src.tr, rows: [{ id: 'new-row', channel: 'cli', engine: 'gpt-9-turbo', match: { any: true } }, ...src.tr.rows] };
    const ocr = { ...src.ocr, router_cells: [...src.ocr.router_cells, { cell: 'x/print', route: 'mystery>opus' }] };
    const unknown = namedEngines(table, { ...src, tr, ocr }).filter((n) => n.unknown.length).map((n) => n.id);
    expect(unknown).toEqual(['new-row', 'x/print']);
  });

  it('the census counts agy on most routes today', () => {
    const c = engineCensus(table);
    expect(c.unknown).toEqual([]);
    expect(c.by_engine.agy.translation_rows).toBeGreaterThan(0);
    expect(c.by_engine.agy.lanes).toBeGreaterThan(0);
  });
});

describe('route strings', () => {
  it('splits and strips shape marks', () => {
    expect(routeSteps('gpu2>agy-flash-low+diff')).toEqual(['gpu2', 'agy-flash-low']);
    expect(routeSteps('agy-flash-low@4>agy-flash-low@4-written')).toEqual(['agy-flash-low', 'agy-flash-low']);
    expect(routeSteps('paddle (off menu) †')).toEqual(['paddle']);
    expect(routeSteps('lighton-written')).toEqual(['lighton']);
  });

  it('a route is unavailable when any step is', () => {
    expect(routeStatus(table, 'lite>agy-flash-low').available).toBe(false);
    expect(routeStatus(table, 'lite>opus').available).toBe(true);
    expect(routeStatus(table, '3flash>opus').available).toBe(true);
    expect(routeStatus(table, 'paddle>agy-flash-low').unavailable.map((e: { id: string }) => e.id)).toEqual(['agy']);
    expect(engineForStep(table, 'agy-h4-low@4-read')?.id).toBe('agy');
    expect(nameStatus(table, 'gemini-4-hydrogen-low+agy-cli').available).toBe(false);
  });

  it('challengers map to the engine they call', () => {
    expect(challengerEngineName({ id: 'a', cli: 'agy', reader: 'claude-translate', route: 'agy-h4-low-translate@1' })).toBe('agy');
    expect(challengerEngineName({ id: 'b', reader: 'claude-ocr', route: 'haiku-read' })).toBe('haiku-read');
    expect(routeStatus(table, 'haiku-read').steps[0].engine?.id).toBe('claude-cli');
  });

  it('the skip line names the file, and an available engine gives none', () => {
    expect(engineSkipLine(table, 'meter:agy', 'cli-ocr-lane')).toMatch(/^cli-ocr-lane: engine agy is unavailable since 2026-12-05 \(#182, review by \d{4}-\d{2}-\d{2}\) in infrastructure\/engines\.json/);
    expect(engineSkipLine(table, 'agy', 'x')).toMatch(/engine agy is unavailable/);
    expect(engineSkipLine(table, 'claude-opus-5-5', 'x')).toBeNull();
    expect(engineSkipLine(table, 'meter:climits', 'x')).toBeNull();
  });
});

// The routers' answers on origin/main d204f31d4 (2026-12-11), before this file existed.
const PINNED_TRANSLATION: Record<string, [string, string, string]> = {
  pali: ['cli', 'pali-cli-opus', 'claude-opus-5-5'], 'bph-latin': ['cli', 'bph-cli-agy', 'gemini-4-hydrogen-low+agy-cli'],
  tibetan: ['cli', 'tibetan-cli-agy', 'gemini-4-hydrogen-low+agy-cli'], greek: ['cli', 'greek-cli-gemini38', 'gemini-4-hydrogen-low+agy-cli'],
  latin: ['cli', 'latin-cli-agy4', 'gemini-4-hydrogen-low+agy-cli'], german: ['cli', 'german-cli-agy4', 'gemini-4-hydrogen-low+agy-cli'],
  italian: ['cli', 'italian-cli-agy4', 'gemini-4-hydrogen-low+agy-cli'], french: ['cli', 'french-cli-agy4', 'gemini-4-hydrogen-low+agy-cli'],
  hebrew: ['cli', 'flash-measured-cli-agy', 'gemini-4-hydrogen-low+agy-cli'], arabic: ['cli', 'flash-measured-cli-agy', 'gemini-4-hydrogen-low+agy-cli'],
  persian: ['cli', 'flash-measured-cli-agy', 'gemini-4-hydrogen-low+agy-cli'], sanskrit: ['cli', 'flash-measured-cli-agy', 'gemini-4-hydrogen-low+agy-cli'],
  chinese: ['cli', 'flash-measured-cli-agy', 'gemini-4-hydrogen-low+agy-cli'], spanish: ['cli', 'everything-cli-agy', 'gemini-4-hydrogen-low+agy-cli'],
  dutch: ['cli', 'everything-cli-agy', 'gemini-4-hydrogen-low+agy-cli'], english: ['cli', 'everything-cli-agy', 'gemini-4-hydrogen-low+agy-cli'],
  unknown: ['cli', 'everything-cli-agy', 'gemini-4-hydrogen-low+agy-cli'], 'greek-loeb': ['batch', 'default', 'gemini-3.1-flash-lite'],
  'latin-heinemann': ['cli', 'latin-cli-agy4', 'gemini-4-hydrogen-low+agy-cli'],
};
const BOOKS: Record<string, object> = {
  pali: { language: 'Pali' }, 'bph-latin': { language: 'Latin', image_source: { provider: 'bph' } }, tibetan: { language: 'Tibetan' },
  greek: { language: 'Ancient Greek' }, latin: { language: 'Latin' }, german: { language: 'German' }, italian: { language: 'Italian' },
  french: { language: 'French' }, hebrew: { language: 'Hebrew' }, arabic: { language: 'Arabic' }, persian: { language: 'Persian' },
  sanskrit: { language: 'Sanskrit' }, chinese: { language: 'Classical Chinese' }, spanish: { language: 'Spanish' }, dutch: { language: 'Dutch' },
  english: { language: 'English' }, unknown: { language: '' }, 'greek-loeb': { language: 'Greek', title: 'Plutarch Lives (Loeb)' },
  'latin-heinemann': { language: 'Latin', publisher: 'William Heinemann' },
};
const PINNED_OCR_CELLS: Record<string, string> = {
  'arabic-lite/manuscript': 'lite>opus', 'arabic-lite/print': 'lite>opus', 'english-gpu-7263/print': 'gpu2>agy-flash-low+diff',
  'english-lite/print': 'agy-h4-low@4-read', 'french-blank/print': 'agy-flash-low@4-written', 'french-gpu-7263/print': 'gpu-glm>agy-flash-low',
  'french-lite/print': 'agy-flash-low@4-read', 'german-blank/print': 'agy-flash-low@4-written', 'german-flash3/print': '3flash>opus',
  'german-gpu-7263/print': 'gpu>agy-flash-low', 'german-lite/print': 'agy-flash-low@4-read', 'german-lite/unknown': 'lite>agy-flash-low',
  'greek-lite/manuscript': 'lite>opus', 'greek-print-1600on/print': 'agy-h4-low-read', 'greek-print-pre1600/print': 'agy-h4-low-read',
  'italian-gpu-7263/print': 'lite', 'korean-print-845/unknown': 'paddle>agy-flash-low', 'latin-blank/print': 'agy-flash-low@4-written',
  'latin-flash3/print': 'agy-h4-low@4-read', 'latin-gpu-7263/print': 'pero>agy-flash-low', 'latin-lite/print': 'agy-flash-low@4-read',
  'sanskrit-lite/print': 'lite>opus', 'zh-lite/print': 'lite>opus',
};
const PINNED_TR_CELLS: Record<string, string> = { 'german-tr-flash3/unknown': 'flash3', 'german-tr-lite/unknown': 'flash-lite' };

describe('unavailable never falls through', () => {
  it('agy is unavailable in the file under test', () => {
    expect(engineForName(table, 'gemini-4-hydrogen-low+agy-cli')?.status).toBe('unavailable');
  });

  it('every routing row resolves to the engine it resolved to on origin/main', () => {
    const tr = read('scripts/lib/translation-routing-table.json');
    const got = Object.fromEntries(Object.entries(BOOKS).map(([k, b]) => {
      const l = translateLaneForBook(tr, b);
      return [k, [l.channel, l.row?.id ?? 'default', l.engine]];
    }));
    expect(got).toEqual(PINNED_TRANSLATION);
  });

  it('the paid default takes no book it did not take before', () => {
    const tr = read('scripts/lib/translation-routing-table.json');
    const defaulted = Object.entries(BOOKS).filter(([, b]) => translateLaneForBook(tr, b).channel === 'batch').map(([k]) => k);
    expect(defaulted).toEqual(['greek-loeb']);
  });

  it('every router cell keeps its route', () => {
    const ocr = read('scripts/lib/ocr-routing-table.json');
    const tr = read('scripts/lib/translation-routing-table.json');
    expect(Object.fromEntries(ocr.router_cells.map((c: { cell: string; route: string }) => [c.cell, c.route]))).toEqual(PINNED_OCR_CELLS);
    expect(Object.fromEntries(tr.router_cells.map((c: { cell: string; route: string }) => [c.cell, c.route]))).toEqual(PINNED_TR_CELLS);
  });

  it('no router reads the engines file', () => {
    const routers = ['scripts/lib/translation-routing.mjs', 'scripts/lib/ocr-routing.mjs', 'scripts/lib/router-binding.mjs', 'scripts/lib/translate-core.mjs',
      'scripts/lib/ocr-lite-gate.mjs', 'scripts/lib/agy-bulk-model.mjs', 'src/lib/types/ai-models.ts'];
    for (const f of routers) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      expect(src, f).not.toMatch(/engines\.json|engines\.mjs|engines-census/);
    }
  });
});

describe('disagreement check and the block', () => {
  it('available while every reported login is flagged; unavailable while yesterday shows its reads', () => {
    const t = { engines: [
      { id: 'agy', status: 'available', since: '2026-12-01', why: 'x', issue: 1, engine_ids: ['\\+agy-cli$', '^gemini-4-hydrogen-'], route_steps: ['^agy'], meters: ['agy'], box_flags: 'f' },
      { id: 'claude-cli', status: 'unavailable', since: '2026-12-01', why: 'x', issue: 1, review_by: '2026-12-20', engine_ids: ['^claude-'], route_steps: [], meters: [] },
    ] };
    const pools = [{ pool: 'default', read_on: 'gex45', tos_suspended: '2026-12-07' }, { pool: '.agy-milo', read_on: 'l7a', tos_suspended: '2026-12-06' }];
    const whatRan = { day: '2026-12-10', translation: [{ model: 'claude-opus-5-5', kind: 'read', pages: 12 }, { model: 'claude-opus-5-5', kind: 'edit', pages: 5 }], ocr: [] };
    const d = engineDisagreements(t, { pools, whatRan });
    expect(d.rows.map((r: { kind: string }) => r.kind)).toEqual(['flagged', 'wrote']);
    expect(d.rows[1].text).toMatch(/12 page/);
    expect(engineDisagreements(t, { pools: [{ ...pools[0], tos_suspended: null }, pools[1]], whatRan: null }).rows).toEqual([]);
    expect(engineDisagreements(t, { pools: [{ pool: 'default' }] }).unknown[0]).toMatch(/no box reports/);
  });

  it('prints one OFF line per unavailable engine with its counts', () => {
    const L = formatEngines(table, engineCensus(table), { rows: [], unknown: [] });
    expect(L[0]).toMatch(/infrastructure\/engines\.json/);
    expect(L.some((l: string) => /OFF agy .*since 2026-12-05 \(#182/.test(l))).toBe(true);
  });
});
