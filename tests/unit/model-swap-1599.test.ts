/**
 * v3 #1599: the automatic model swap. The detector fires once, only on a confirmed missing model; the swap's edits
 * (SWAP PIN lines, the translation table, waivers) apply cleanly to the CURRENT repo, so a real withdrawal never meets
 * a pin that has drifted; and the pass rule is the #1557 one.
 */
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { execSync } from 'child_process';
import { parseAgyModels, withdrawalStep, candidateModels, priceCandidates, pairedVerdict, applyPins, swapTranslationTable, swapWaivers, failedTests, newFailures } from '../../scripts/lib/model-swap.mjs';
import { AGY_BULK_DEFAULT, AGY_WITHDRAWN_BULK, AGY_BULK_HISTORY, agyRouteStage, agyTranslateEngine } from '../../scripts/lib/agy-bulk-model.mjs';
import { loadCurrentTable, checkBinding, servedByReread, servedByCorrect, servedByFirstRead, ROUTER_DIR } from '../../scripts/lib/router-binding.mjs';
import { appendWaivers, PIN_GREP } from '../../scripts/maintenance/model-swap.mjs';

const root = path.resolve(__dirname, '../..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');
const LIST = `Fetching available models...
gemini-4-neon-low\tGemini 4 Neon (Low)
gemini-4-neon-high\tGemini 4 Neon (High)
gemini-4-carbon-medium\tGemini 4 Carbon (Medium)
gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)
gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)
gemini-pro-orchestrator\tOrchestrator (Carbon)
claude-opus-5-5-low\tClaude Opus 5.5 (Low)
`;
const TO = 'gemini-4-test-low';

describe('detector', () => {
  const models = parseAgyModels(LIST);
  const t0 = new Date('2026-12-02T10:00:00Z');
  const later = (min: number) => new Date(t0.getTime() + min * 60_000);
  it('parses the agy list', () => {
    expect(models.map((m) => m.id)).toEqual(['gemini-4-neon-low', 'gemini-4-neon-high', 'gemini-4-carbon-medium', 'gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'gemini-pro-orchestrator', 'claude-opus-5-5-low']);
  });
  it('a failed or empty list, or one with no Gemini model, is no read and never fires', () => {
    for (const r of [[{ home: 'a', models: null }], [{ home: 'a', models: [] }], [{ home: 'a', models: [{ id: 'claude-opus-5-5-low' }] }]]) {
      expect(withdrawalStep('gemini-4-hydrogen-low', r, null, t0)).toMatchObject({ status: 'no-read', fire: false });
    }
  });
  it('a listed model clears the state, even if another home failed', () => {
    const s = withdrawalStep('gemini-4-hydrogen-low', [{ home: 'a', models: null }, { home: 'b', models }], { first_missing_at: t0.toISOString() }, later(20));
    expect(s).toMatchObject({ status: 'listed', fire: false, state: null });
  });
  it('fires once, on the read at least 8 minutes after the first missing read', () => {
    const gone = [{ home: 'a', models }];
    let s = withdrawalStep('gemini-4-ghost-low', gone, null, t0);
    expect(s).toMatchObject({ status: 'missing-unconfirmed', fire: false });
    s = withdrawalStep('gemini-4-ghost-low', gone, s.state, later(5));
    expect(s.fire).toBe(false);
    s = withdrawalStep('gemini-4-ghost-low', gone, s.state, later(10));
    expect(s).toMatchObject({ status: 'missing-confirmed', fire: true });
    s = withdrawalStep('gemini-4-ghost-low', gone, s.state, later(20));
    expect(s).toMatchObject({ status: 'fired', fire: false });
    // no read in between keeps the state; listed again clears it
    expect(withdrawalStep('gemini-4-ghost-low', [{ home: 'a', models: null }], s.state, later(30)).state).toEqual(s.state);
  });
  it('candidates: Gemini at low or medium, no orchestrator, never a model that has been the bulk model', () => {
    expect(candidateModels(models, ['gemini-4-hydrogen-low', 'gemini-3.8-flash-low'])).toEqual(['gemini-4-neon-low', 'gemini-4-carbon-medium', 'gemini-4-hydrogen-medium']);
  });
});

describe('step 0 and the pass rule', () => {
  const panel = JSON.parse(read('scripts/eval/model-swap/panel-ocr.json'));
  it('the sealed panel: 57 pages with references, the #1476 stored reads (usable 43/40/40/43/40)', () => {
    expect(panel.pages).toHaveLength(57);
    for (const p of panel.pages) expect(fs.existsSync(path.join(root, p.ref))).toBe(true);
    const k = (m: string) => Object.values(panel.stored[m] as Record<string, { usable: boolean }>).filter((r) => r.usable).length;
    expect([k('gemini-4-hydrogen-low'), k('gemini-4-neon-low'), k('gemini-4-carbon-low'), k('gemini-4-neon-medium'), k('gemini-3.8-flash-low')]).toEqual([43, 43, 40, 40, 40]);
    // the live bulk model must have stored reads, or a withdrawal could not be tested
    expect(panel.stored[AGY_BULK_DEFAULT]).toBeTruthy();
  });
  it('the withdrawn model against its own stored reads passes; losing 10 pages does not', () => {
    const base = panel.stored['gemini-4-hydrogen-low'];
    expect(pairedVerdict(panel.pages, base, base)).toMatchObject({ n: 57, gained: 0, lost: 0, pass: true });
    const worse = Object.fromEntries(Object.entries(base as Record<string, { cer: number; usable: boolean }>).map(([id, r], i) => [id, r.usable && i < 30 ? { cer: 0.5, usable: false, read: true } : r]));
    const v = pairedVerdict(panel.pages, base, worse);
    expect(v.lost).toBeGreaterThanOrEqual(10);
    expect(v.pass).toBe(false);
  });
  it('a usable flip inside the CER noise is a tie, not a loss', () => {
    const p = [{ page_id: 'a' }, { page_id: 'b' }];
    const v = pairedVerdict(p, { a: { cer: 0.149, usable: true }, b: { cer: 0.1, usable: true } }, { a: { cer: 0.151, usable: false }, b: { cer: 0.1, usable: true } });
    expect([v.lost, v.ties_by_noise]).toEqual([0, 1]);
  });
  it('prices candidates cheapest first, from their own stored calls where a run has them', () => {
    const records = JSON.parse(read('scripts/eval/estimator/ocr/route-costs.json')).price_records;
    const tokensRows = read('scripts/eval/gemini4-1476/results/tokens.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const r = priceCandidates(['gemini-4-carbon-low', 'gemini-4-neon-low', 'gemini-9-unknown-low', 'gemini-4-hydrogen-medium'], { records, tokensRows, withdrawn: 'gemini-4-hydrogen-low' });
    expect(r.at(-1)).toMatchObject({ model: 'gemini-9-unknown-low', priced: false });
    expect(r.find((c) => c.model === 'gemini-4-neon-low')?.tokens_from).toBe('its own stored calls');
    expect(r.find((c) => c.model === 'gemini-4-hydrogen-medium')?.tokens_from).toMatch(/hydrogen-low's calls/);
    const priced = r.filter((c) => c.priced).map((c) => c.usd_per_page);
    expect(priced).toEqual([...priced].sort((a, b) => a - b));
  });
});

describe('the swap edits apply to the repo as it is now (rehearsal)', () => {
  const pinFiles = execSync(`git grep -l -E '${PIN_GREP}' -- . ':(exclude)tests'`, { cwd: root, encoding: 'utf8' }).split('\n').filter(Boolean);
  it('every pin agrees with agy-bulk-model.mjs today', () => {
    const guard = read('scripts/workers/agy-guard.sh');
    expect(guard).toContain(`BULK_MODEL="\${AGY_BULK_MODEL:-${AGY_BULK_DEFAULT}}"  # SWAP PIN: bulk model`);
    const withdrawn = guard.match(/^WITHDRAWN_BULK='\^\(([^']*)\)\$'/m)![1].split('|').map((s) => s.replace(/\\\./g, '.'));
    expect(withdrawn).toEqual([...AGY_WITHDRAWN_BULK]);
    const free = new RegExp(guard.match(/^FREE_GEMINI='([^']*)'/m)![1]);
    for (const m of AGY_BULK_HISTORY) expect(free.test(m)).toBe(true);
    for (const f of pinFiles) for (const line of read(f).split('\n').filter((l) => /SWAP PIN: bulk model\b/.test(l))) expect(line).toContain(AGY_BULK_DEFAULT);
  });
  it('moves every pin from the bulk model to a new one, and the result is consistent', () => {
    let edits = 0;
    const after: Record<string, string> = {};
    for (const f of pinFiles) { const r = applyPins(read(f), { from: AGY_BULK_DEFAULT, to: TO }); edits += r.edits; after[f] = r.text; }
    const pins = pinFiles.reduce((n, f) => n + read(f).split('\n').filter((l) => /SWAP PIN: (bulk model|withdrawn bulk models|free models)\b/.test(l)).length, 0);
    expect(edits).toBe(pins);
    const mod = after['scripts/lib/agy-bulk-model.mjs'];
    expect(mod).toContain(`export const AGY_BULK_DEFAULT = '${TO}';`);
    expect(mod).toContain(`Object.freeze([${AGY_WITHDRAWN_BULK.map((m) => `'${m}'`).join(', ')}, '${AGY_BULK_DEFAULT}'])`);
    const g = after['scripts/workers/agy-guard.sh'];
    expect(g).toContain(`BULK_MODEL="\${AGY_BULK_MODEL:-${TO}}"`);
    expect(new RegExp(g.match(/^FREE_GEMINI='([^']*)'/m)![1]).test(TO)).toBe(true);
    expect(new RegExp(g.match(/^WITHDRAWN_BULK='([^']*)'/m)![1]).test(AGY_BULK_DEFAULT)).toBe(true);
    // a second apply changes nothing it should not (withdrawn/free are idempotent)
    expect(() => applyPins(g, { from: AGY_BULK_DEFAULT, to: TO })).toThrow(/does not name/);
  });
  it('moves every agy row of the translation table and keeps the old engine as history', () => {
    const t = read('scripts/lib/translation-routing-table.json');
    const n = (t.match(new RegExp(`"engine": "${agyTranslateEngine(AGY_BULK_DEFAULT).replace(/[.+]/g, '\\$&')}"`, 'g')) || []).length;
    const r = swapTranslationTable(t, { from: AGY_BULK_DEFAULT, to: TO, today: '2026-12-02', why: 'test' });
    expect(r.rows).toBe(n);
    expect(n).toBeGreaterThan(0);
    const j = JSON.parse(r.text);
    const rows = (j.rows as { engine?: string; engine_history?: { engine: string }[] }[]).filter((x) => x.engine === agyTranslateEngine(TO));
    expect(rows).toHaveLength(n);
    for (const x of rows) expect(x.engine_history![0].engine).toBe(agyTranslateEngine(AGY_BULK_DEFAULT));
  });
  it('waives every cell the agy lanes serve for 14 days, so the lanes on the new model read as waived, not mismatch', () => {
    const table = loadCurrentTable(ROUTER_DIR);
    const cells = swapWaivers(table, { from: AGY_BULK_DEFAULT, to: TO, today: '2026-12-02', why: 'test' });
    expect(cells.length).toBeGreaterThan(0);
    for (const c of cells) expect([c.waiver.set, c.waiver.until]).toEqual(['2026-12-02', '2026-12-16']);
    const t2 = { ...table, waivers: [...table.waivers, ...cells.map((c) => c.waiver)] };
    const served = (model: string) => [...servedByReread({ model }), ...servedByCorrect({ model }), ...servedByFirstRead({ languages: ['lat', 'deu', 'fra', 'grc'], perCall: 4, perCallLanguages: ['lat', 'deu', 'fra'], model })];
    const mism = (found: { status: string; lane: string; cell: string }[]) => found.filter((f) => f.status === 'mismatch').map((f) => `${f.lane} ${f.cell}`).sort();
    const day = new Date().toISOString().slice(0, 10);
    // the swap adds no mismatch: a cell bound to Opus whose lane runs agy mismatched before and still does
    const before = mism(checkBinding(table, served(AGY_BULK_DEFAULT), { today: day }));
    const swapped = { ...t2, waivers: [...table.waivers, ...swapWaivers(table, { from: AGY_BULK_DEFAULT, to: TO, today: day, why: 'test' }).map((c) => c.waiver)] };
    // (a cell's waiver covers every lane of the cell, so a lane that mismatched before may read as waived for 14 days)
    const after = mism(checkBinding(swapped, served(TO), { today: day }));
    expect(after.filter((m) => !before.includes(m))).toEqual([]);
    const found = checkBinding(t2, served(TO), { today: '2026-12-10' });
    expect(found.some((f) => f.status === 'waived' && String(f.runs).includes(agyRouteStage(TO)))).toBe(true);
    // they lapse after 14 days
    const lapsed = checkBinding({ ...table, waivers: cells.map((c) => c.waiver) }, served(TO), { today: '2026-12-17' });
    expect(lapsed.filter((f) => f.status === 'waived')).toEqual([]);
    // current.json takes them as one-line entries and stays valid JSON
    const cur = read('scripts/eval/estimator/router-table/current.json');
    const next = appendWaivers(cur, cells.map((c) => c.waiver));
    expect(JSON.parse(next).waivers).toHaveLength(JSON.parse(cur).waivers.length + cells.length);
    expect(next.startsWith(cur.slice(0, cur.lastIndexOf('}', cur.lastIndexOf(']'))))).toBe(true);
  });
});

describe('the swap blames only what it broke', () => {
  it('reads failing tests from a vitest json report and keeps only the new ones', () => {
    const rep = (fails: string[], loadFail = false) => ({ testResults: [
      { name: '/wt/tests/unit/a.test.ts', status: fails.length ? 'failed' : 'passed', assertionResults: [{ fullName: 'a one', status: fails.includes('a one') ? 'failed' : 'passed' }, { fullName: 'a two', status: fails.includes('a two') ? 'failed' : 'passed' }] },
      { name: '/wt/tests/unit/native.test.ts', status: loadFail ? 'failed' : 'passed', assertionResults: [] },
    ] });
    const before = failedTests(rep(['a one'], true), '/wt');
    expect([...before]).toEqual(['tests/unit/a.test.ts > a one', 'tests/unit/native.test.ts']);
    const after = failedTests(rep(['a one', 'a two'], true), '/wt');
    expect(newFailures(before, after)).toEqual(['tests/unit/a.test.ts > a two']);
    expect(newFailures(before, before)).toEqual([]);
  });
});
