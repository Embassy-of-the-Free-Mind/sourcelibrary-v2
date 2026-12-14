// #2166: the stage table is generated from the gates; every live route has a row, and a route the generator cannot
// evaluate (a new engine, a new OCR reader) shows as 'unknown', which fails here until route-stages.mjs learns it.
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { routeStageTable, STAGES, cronLines } from '../../scripts/lib/route-stages.mjs';

const ROOT = path.resolve(__dirname, '../..');
const load = (rel: string) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
const TR = load('scripts/lib/translation-routing-table.json');
const OCR = load('scripts/lib/ocr-routing-table.json');
const RUNS = ['yes', 'partial', 'no', 'n/a'];

describe('route-stages (#2166)', () => {
  const t = routeStageTable();

  it('every live route has a stage row, and only live routes do', () => {
    const live = [...TR.rows.map((r: { id: string }) => r.id), 'default', ...(TR.router_cells || []).map((c: { cell: string }) => c.cell),
      ...OCR.router_cells.map((c: { cell: string }) => c.cell)];
    expect(t.routes.map((r: { id: string }) => r.id).sort()).toEqual([...live].sort());
  });

  it('every route has every stage decided, none unknown, each with a reason', () => {
    for (const r of t.routes) {
      for (const s of STAGES) {
        const c = r.stages[s.id];
        expect(c, `${r.id} ${s.id}`).toBeTruthy();
        expect(RUNS, `${r.id} ${s.id}: ${c.why}`).toContain(c.runs);
        expect(c.why.length, `${r.id} ${s.id}`).toBeGreaterThan(5);
      }
    }
  });

  it('every file:line a cell cites exists', () => {
    for (const r of t.routes) {
      for (const c of Object.values(r.stages) as { where: string | null }[]) {
        if (!c.where) continue;
        const [file, line] = c.where.split(':');
        const lines = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
        expect(Number(line), c.where).toBeGreaterThan(0);
        expect(Number(line), c.where).toBeLessThanOrEqual(lines.length);
      }
    }
  });

  it('a new translation engine or OCR reader is unknown until route-stages learns it', () => {
    const tr = { ...TR, rows: [{ id: 'new-cli-row', channel: 'cli', match: { language_prefix: ['latin'] }, engine: 'some-new-model+cli' }, ...TR.rows] };
    const ocr = { ...OCR, router_cells: [{ cell: 'latin-new/print', route: 'new', reads: { first_read: true, reader: 'codex', draft: null, per_call: 1 } }, ...OCR.router_cells] };
    const x = routeStageTable({ tr, ocr });
    const row = (id: string) => x.routes.find((r: { id: string }) => r.id === id);
    expect(Object.values(row('new-cli-row').stages).every((c) => (c as { runs: string }).runs === 'unknown')).toBe(true);
    expect(Object.values(row('latin-new/print').stages).every((c) => (c as { runs: string }).runs === 'unknown')).toBe(true);
  });

  it('seam pass follows the reader argv: a row without seam_pass gets none, Opus gets none', () => {
    const base = TR.rows.find((r: { id: string }) => r.id === 'latin-cli-agy4');
    const tr = { ...TR, rows: [{ ...base, id: 'with-seam', seam_pass: 'edit-before', per_call: 4 }, { ...base, id: 'no-seam', seam_pass: undefined, per_call: 4 },
      { id: 'opus-row', channel: 'cli', match: { language_prefix: ['latin'] }, engine: 'claude-opus-5-5' }] };
    const x = routeStageTable({ tr, ocr: { router_cells: [] } });
    const seam = (id: string) => x.routes.find((r: { id: string }) => r.id === id).stages.seam_pass.runs;
    expect([seam('with-seam'), seam('no-seam'), seam('opus-row')]).toEqual(['yes', 'no', 'no']);
  });

  it('an OCR cell with no CLI reader has no script guard; translation stages are n/a on OCR', () => {
    const x = routeStageTable({ tr: { ...TR, rows: [], router_cells: [] }, ocr: { router_cells: [{ cell: 'latin-x/print', route: 'lite', reads: { reader: null } }] } });
    const r = x.routes.find((y: { id: string }) => y.id === 'latin-x/print');
    expect([r.stages.script_guard.runs, r.stages.seam_pass.runs, r.stages.notes_step.runs]).toEqual(['no', 'n/a', 'n/a']);
  });

  it('cronLines separates live lines from commented-out ones', () => {
    const { active, commented } = cronLines(/lane-judge-sampler\.mjs/);
    expect(active.every((l: { line: string }) => !l.line.startsWith('#'))).toBe(true);
    expect(commented.every((l: { line: string }) => l.line.startsWith('#'))).toBe(true);
  });
});
