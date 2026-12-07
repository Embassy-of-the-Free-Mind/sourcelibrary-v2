import { describe, it, expect } from 'vitest';
import countRules from '../../scripts/eval/error-zoo/count-rules-2026-11-24.json';
import pageErrors from '../../src/data/page-errors.json';
import errorExamples from '../../src/app/quality/error-examples.json';

/** The "What goes wrong" section of /quality (#811) reads these three files. Each check below is a way the section
    could come out wrong without the build failing: a card with a raw class code for a name, a table whose rows do not
    add up to the totals quoted above it, or the closing paragraph silently dropped because a cell was renamed. */
describe('/quality: what goes wrong, by kind', () => {
  const names = new Set(pageErrors.classes.map(c => c.id));
  const v3 = countRules.classes.v3 as { class: string | null; findings: number; sure_critical?: number; critical?: number; major?: number; minor?: number }[];

  it('every example names a kind in the taxonomy, and both groups have examples', () => {
    for (const e of errorExamples.examples) expect(names.has(e.kind), `${e.book} p${e.page}: ${e.kind}`).toBe(true);
    expect(errorExamples.examples.some(e => e.counted)).toBe(true);
    expect(errorExamples.examples.some(e => !e.counted)).toBe(true);
  });

  it('every example says what the page says and links to a page', () => {
    for (const e of errorExamples.examples) {
      expect(e.page_says.length).toBeGreaterThan(0);
      expect(e.we_serve || e.english || !e.counted, `${e.book} p${e.page}: a counted example shows what we serve`).toBeTruthy();
      expect(e.book).toMatch(/^[0-9a-f]{24}$/);
      expect(e.page).toBeGreaterThan(0);
    }
  });

  it('a counted error is never more than the critical findings of its kind, and grades do not exceed findings', () => {
    for (const c of v3) {
      expect(c.sure_critical ?? 0).toBeLessThanOrEqual(c.critical ?? 0);
      expect((c.critical ?? 0) + (c.major ?? 0) + (c.minor ?? 0)).toBeLessThanOrEqual(c.findings);
    }
    expect(v3.reduce((a, c) => a + (c.sure_critical ?? 0), 0)).toBeGreaterThan(0);
  });

  it('the two cells the closing paragraph quotes exist under both versions of the check', () => {
    for (const cell of ['Latin/print', 'German/print']) {
      const c = countRules.same_cell.find(x => x.cell === cell);
      expect(c, cell).toBeTruthy();
      expect(c!.v2.old.transcription).toBeGreaterThan(0);
      expect(c!.v3.critical_major.transcription).toBeGreaterThanOrEqual(c!.v3.sure_critical.transcription);
    }
  });
});
