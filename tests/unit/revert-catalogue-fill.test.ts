import { describe, it, expect } from 'vitest';
// @ts-expect-error — .mjs module without types
import { planRevert } from '../../scripts/maintenance/revert-catalogue-fill.mjs';
// @ts-expect-error — .mjs module without types
import { buildCatalogueUpdates } from '../../scripts/lib/catalogue-classify.mjs';
// @ts-expect-error — .mjs module without types
import { rejectReason, spreadSample } from '../../scripts/maintenance/catalogue-held-ids-1729.mjs';

// What the lane does to one book: buildCatalogueUpdates + the audit row it inserts (catalogue-agy-lane.mjs settle()).
const FILL_AT = new Date('2026-12-03T15:00:00Z');
function fill(before: Record<string, unknown>, answer: Record<string, unknown>) {
  const { updates, changes, confidence } = buildCatalogueUpdates(before, answer, { model: 'agy:flash', pagesChecked: 0, method: 'summary-batch', now: FILL_AT });
  const after = { ...before, ...updates };
  const audit = changes.length ? { book_id: before.id, action: 'book_metadata_updated', metadata: { source: 'ai_enrichment', model: 'agy:flash', method: 'summary-batch', confidence, changes }, created_at: updates.ai_metadata.enriched_at } : null;
  return { after, audit };
}
const LATIN = { id: 'b1', title: 'De occulta philosophia', display_title: 'De occulta philosophia', language: 'Latin', field_provenance: { title: { source: 'catalogue' } } };
const ANSWER = { display_title: 'On Occult Philosophy', description: 'A treatise on magic.', categories: ['natural-magic', 'Ritual Magic'], subject_keywords: ['magic', 'Agrippa'], confidence: 'high' };
const SNAP = { fields: { categories: null, description: null, display_title: 'De occulta philosophia', subject_keywords: null }, field_provenance: { categories: null, description: null, display_title: null, subject_keywords: null } };
const WINDOW = { since: '2026-12-03T14:00:00Z', until: '2026-12-03T16:00:00Z', now: new Date('2026-12-04T00:00:00Z') };

function apply(doc: Record<string, unknown>, plan: { set: Record<string, unknown>; unset: Record<string, string> }) {
  const out = structuredClone(doc) as Record<string, any>;
  for (const [k, v] of Object.entries(plan.set)) {
    const [a, b] = k.split('.');
    if (b) { out[a] = { ...(out[a] ?? {}) }; out[a][b] = v; } else out[a] = v;
  }
  for (const k of Object.keys(plan.unset)) { const [a, b] = k.split('.'); if (b) delete out[a]?.[b]; else delete out[a]; }
  return out;
}

describe('planRevert', () => {
  it('puts every field the fill wrote back as it was', () => {
    const { after, audit } = fill(LATIN, ANSWER);
    const plan = planRevert(after, audit, SNAP, WINDOW);
    expect(plan.skip).toBeUndefined();
    const back = apply(after, plan);
    for (const f of ['categories', 'description', 'subject_keywords']) expect(back[f]).toBeUndefined();
    expect(back.display_title).toBe('De occulta philosophia');
    expect(back.field_provenance).toEqual({ title: { source: 'catalogue' } });
    expect(plan.restored.sort()).toEqual(['categories', 'description', 'display_title', 'subject_keywords']);
  });

  it('strips the served content from ai_metadata but keeps enriched_at so the lane does not take the book again', () => {
    const { after, audit } = fill(LATIN, ANSWER);
    const back = apply(after, planRevert(after, audit, SNAP, WINDOW));
    expect(back.ai_metadata.enriched_at).toEqual(FILL_AT);
    expect(back.ai_metadata.description).toBeUndefined();
    expect(back.ai_metadata.display_title).toBeUndefined();
    expect(back.ai_metadata.changes).toBeUndefined();
    expect(back.ai_metadata.reverted_by).toBe('revert-catalogue-fill');
    expect(back.updated_at).toEqual(WINDOW.now);
  });

  it('restores categories and provenance a book already had', () => {
    const before = { ...LATIN, categories: ['alchemy'], field_provenance: { ...LATIN.field_provenance, categories: { source: 'curator' } } };
    const { after, audit } = fill(before, ANSWER);
    const snap = { fields: { ...SNAP.fields, categories: ['alchemy'] }, field_provenance: { ...SNAP.field_provenance, categories: { source: 'curator' } } };
    const back = apply(after, planRevert(after, audit, snap, WINDOW));
    expect(back.categories).toEqual(['alchemy']);
    expect(back.field_provenance.categories).toEqual({ source: 'curator' });
  });

  it('leaves a field a person edited after the fill, and its provenance', () => {
    const { after, audit } = fill(LATIN, ANSWER);
    const edited = { ...after, description: 'Hand-written.' };
    const plan = planRevert(edited, audit, SNAP, WINDOW);
    const back = apply(edited, plan);
    expect(back.description).toBe('Hand-written.');
    expect(back.field_provenance.description).toBeDefined();
    expect(plan.left[0]).toMatch(/^description/);
  });

  it('without a snapshot, subject_keywords is left and reported; categories falls back to the audit value', () => {
    const { after, audit } = fill(LATIN, ANSWER);
    const plan = planRevert(after, audit, null, WINDOW);
    const back = apply(after, plan);
    expect(back.subject_keywords).toEqual(['magic', 'Agrippa']);
    expect(back.categories).toEqual([]);
    expect(plan.left.some((l: string) => l.startsWith('subject_keywords'))).toBe(true);
  });

  it('refuses fills outside the window, already reverted, tier 3, or with foreign fields', () => {
    const { after, audit } = fill(LATIN, ANSWER);
    expect(planRevert(after, audit, SNAP, { ...WINDOW, since: '2026-12-03T15:30:00Z' }).skip).toMatch(/window/);
    expect(planRevert(after, audit, SNAP, { ...WINDOW, until: '2026-12-03T15:00:00Z' }).skip).toBeUndefined(); // whole-second until is inclusive
    const late = fill(LATIN, ANSWER); late.after.ai_metadata = { ...late.after.ai_metadata, enriched_at: new Date('2026-12-03T15:00:01Z') };
    expect(planRevert(late.after, null, SNAP, { ...WINDOW, until: '2026-12-03T15:00:00Z' }).skip).toMatch(/window/);
    const back = apply(after, planRevert(after, audit, SNAP, WINDOW));
    expect(planRevert(back, audit, SNAP, WINDOW).skip).toMatch(/already/);
    const t3 = { ...after, ai_metadata: { ...after.ai_metadata, enrichment_method: 'text' } };
    expect(planRevert(t3, audit, SNAP, WINDOW).skip).toMatch(/tier-2/);
    const foreign = { ...audit, metadata: { ...audit!.metadata, changes: [...audit!.metadata.changes, { field: 'author', previous: 'Unknown', new_value: 'X' }] } };
    expect(planRevert(after, foreign, SNAP, WINDOW).skip).toMatch(/author/);
    expect(planRevert(after, null, SNAP, WINDOW).skip).toMatch(/no audit_log/);
  });
});

describe('catalogue-held-ids-1729', () => {
  const ok = {
    id: 'b1', visible: true, pages_count: 10, content_type: 'book', summary: 'S.',
    pipeline_auto: { hold: { reason: 'scans-only-publish-7270', issue: 7270 } },
    _catalogued: false, _has_summary: true, _chapters_n: 3, _subjects_n: 0, _cover: 'https://x/y.jpg', author_id: 'a',
    translation_state: { rung: 'complete', english_original: true }, pages_archived: 10,
  };
  it('admits a held, summarised, uncatalogued book and refuses the rest', () => {
    expect(rejectReason(ok)).toBeNull();
    expect(rejectReason({ ...ok, _chapters_n: 0 })).toMatch(/core_missing/);
    expect(rejectReason(ok, { withheld: new Set(['b1']) })).toMatch(/contained/);
    expect(rejectReason(ok, { contained: new Set(['b1']) })).toMatch(/contained/);
    expect(rejectReason({ ...ok, pipeline_auto: { hold: { reason: 'wrong-leaf-auto', issue: 627 } } })).toMatch(/hold reason/);
    expect(rejectReason({ ...ok, pipeline_auto: { hold: { reason: 'scans-only-publish-7270', issue: 7176 } } })).toMatch(/hold issue/);
    expect(rejectReason({ ...ok, ai_metadata: { enriched_at: new Date() } })).toMatch(/catalogued/);
    expect(rejectReason({ ...ok, summary: '' })).toMatch(/summary/);
    expect(rejectReason({ ...ok, visible: false })).toMatch(/visible/);
  });
  it('spreads a sample over both holds', () => {
    const books = Array.from({ length: 30 }, (_, i) => ({ id: `b${i}`, language: i % 3 ? 'Latin' : 'German', read_count: i, pipeline_auto: { hold: { reason: i % 2 ? 'scans-only-publish-7270' : 'scans-only-publish-7176' } } }));
    const s = spreadSample(books, 10);
    expect(s.length).toBe(10);
    expect(s.filter((b: any) => b.pipeline_auto.hold.reason.endsWith('7270')).length).toBe(5);
  });
});
