/**
 * Model scoreboard (#1568). scripts/eval/model-scoreboard.json and MODEL-SCOREBOARD.md are generated from committed
 * files (route-costs.json price_records, the newest router build, current.json). This test rebuilds both in memory and
 * fails when either committed file differs: run `node scripts/eval/model-scoreboard.mjs` and commit the two files.
 * It also pins the rules a reader relies on: every number carries its label and date, a missing value reads
 * "not measured", a chain is credited to its writer and named by both models, and the page renders at /admin/router/models.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { AGY_ROUTE } from '../../scripts/lib/agy-bulk-model.mjs';
import { buildScoreboard, routeEngines, JSON_OUT, MD_OUT } from '../../scripts/eval/model-scoreboard.mjs';

type Row = { cell: string; model: string; models: string; route: string | null; state: string; price: Record<string, unknown>; quality: Record<string, unknown> | null; vs_live: Record<string, unknown> };

describe('model scoreboard (#1568)', async () => {
  const { doc, json, md } = await buildScoreboard();

  it('the committed files are current (run: node scripts/eval/model-scoreboard.mjs)', () => {
    expect(readFileSync(JSON_OUT, 'utf8') === json, `${JSON_OUT} is stale: run node scripts/eval/model-scoreboard.mjs`).toBe(true);
    expect(readFileSync(MD_OUT, 'utf8') === md, `${MD_OUT} is stale: run node scripts/eval/model-scoreboard.mjs`).toBe(true);
  });

  it('is deterministic: same inputs, same bytes', async () => {
    const again = await buildScoreboard();
    expect(again.json).toBe(json);
    expect(again.md).toBe(md);
  });

  it('has a row for each of the six models on Latin print and English print', () => {
    for (const cell of ['latin-lite/print', 'latin-flash3/print', 'english-gpu-7263/print']) {
      const models = new Set((doc.rows as Row[]).filter((r) => r.cell === cell).map((r) => r.model));
      expect([...models].sort()).toEqual(['carbon', 'haiku', 'hydrogen', 'neon', 'opus', 'sonnet']);
    }
  });

  it('every price is labelled and dated, or says not measured', () => {
    for (const p of doc.prices) {
      if (p.per_1000) { expect(p.label).toBe('predicted'); expect(p.date).toMatch(/^\d{4}-\d{2}-\d{2}$/); expect(p.source).toBeTruthy(); }
      else expect(p.why).toBeTruthy();
    }
    for (const r of doc.rows as Row[]) {
      if (r.price.per_1000_items) { expect(r.price.label).toBe('predicted'); expect(r.price.date).toBeTruthy(); }
      else expect(String(r.price.why)).toMatch(/^not measured/);
    }
  });

  it('one price per model and task: a cell row repeats the price table, never a second figure', () => {
    const keys = doc.prices.map((p: { model: string; task: string }) => `${p.model}|${p.task}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const r of doc.rows as Row[]) {
      if (!r.price.per_1000_items) continue;
      const base = r.cell.includes('-tr') ? 'translation' : 'page read';
      expect(String(r.price.priced_as)).toMatch(new RegExp(`^${base}(, \\d+ pages a call)?$`));
      const p = doc.prices.find((x: { model: string; task: string }) => x.model === r.model && x.task === r.price.priced_as);
      expect(r.price.per_1000_items).toEqual(p.per_1000);
      expect(r.price.from).toBe(p.from);
    }
  });

  it('a route that sends N pages a call is priced from stored calls of N pages where they exist (#1572)', () => {
    const live = (doc.rows as Row[]).find((x) => x.cell === 'latin-lite/print' && x.route === 'agy-h4-low@4-read')!;
    expect(live.price.priced_as).toBe('page read, 4 pages a call');
    expect(live.price.note).toBeUndefined();
    expect(String(live.price.from)).toMatch(/calls of 4 pages \(#1548\)/);
    // the lane's measured production figure sits beside the full-call price, not in its place (#1572, #1514)
    expect(String(live.price.production)).toMatch(/^the first read lane in production cost \$0\.\d\d per 1,000 pages written, \$0\.\d\d–\$0\.\d\d per 1,000 usable \(measured, .*#1514\); it writes about 2 pages a call$/);
    // ... and only on the route the lane runs: a rejected or untested row of the same route id carries none
    for (const r of (doc.rows as Row[]).filter((x) => x.state !== 'live')) expect(r.price.production).toBeUndefined();
    const one = doc.prices.find((p: { model: string; task: string }) => p.model === 'hydrogen' && p.task === 'page read');
    const four = doc.prices.find((p: { model: string; task: string }) => p.model === 'hydrogen' && p.task === 'page read, 4 pages a call');
    expect(four.per_1000.mid).toBeLessThan(one.per_1000.mid / 2); // ~4.6K tokens a page against ~13K for a one-page call
    // no stored calls of that size: the one-item price stays, and the row says so
    const opus = (doc.rows as Row[]).filter((x) => x.route?.startsWith('opus-cli') && x.price.per_1000_items);
    expect(opus.length).toBeGreaterThan(0);
    for (const r of opus) expect(String(r.price.note)).toMatch(/^priced from one-item calls; this route sends 10 a call/);
  });

  it('quality is measured with a source, and untested rows carry none', () => {
    for (const r of doc.rows as Row[]) {
      if (r.state === 'untested') expect(r.quality).toBeNull();
      if (r.quality) { expect(r.quality.label).toBe('measured'); expect(r.quality.accept).toMatch(/^\d+\/\d+$/); expect(String(r.quality.source)).toMatch(/^router build /); }
    }
  });

  it('a chain is named by both models and credited to the one that wrote the text', () => {
    expect(routeEngines('lite>opus').map((e: { label: string }) => e.label)).toEqual(['Flash-Lite', 'Opus']);
    expect(routeEngines('3flash>agy-h4-low').at(-1).key).toBe('hydrogen');
    expect(routeEngines('agy-flash-low@4>agy-flash-low').length).toBe(1);
    const chain = (doc.rows as Row[]).find((r) => r.cell === 'latin-flash3/print' && r.route === '3flash>opus');
    // naming and credit only: whether the chain is live is the router table's word and moves with it (#1827 unbound it)
    expect(chain).toMatchObject({ model: 'opus', models: '3 Flash > Opus' });
  });

  it('a live agy route is credited to the bulk model under its own route id, not to Flash 3.8 evidence', () => {
    const r = (doc.rows as Row[]).find((x) => x.cell === 'latin-lite/print' && x.state === 'live');
    expect(r).toMatchObject({ model: routeEngines(AGY_ROUTE).at(-1).key, route: `${AGY_ROUTE}@4-read` });
  });

  it('the page renders the committed JSON, filters by model, and ignores an unknown filter', async () => {
    const { default: Page } = await import('@/app/admin/router/models/page');
    const all = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({}) }));
    expect(all).toContain('latin-lite/print');
    expect(all).toContain('not measured');
    expect(all).toContain('predicted');
    const neon = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ model: 'neon' }) }));
    expect(neon).toContain('Models: Neon');
    expect(neon).not.toContain('3 Flash &gt; Opus');
    const junk = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ model: 'nope' }) }));
    expect(junk).toContain('<h1 class="text-xl font-semibold text-stone-900">Models</h1>');
  });
});
