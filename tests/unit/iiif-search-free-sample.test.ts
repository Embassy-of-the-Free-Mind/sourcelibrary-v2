/**
 * IIIF in-book search returns up to 500 characters of each matching page plus
 * context around each match. For an anonymous reader that is a text door past
 * the free sample unless hits outside it are dropped (#1470). The canvas text
 * route already gates; this pins the search route to the same helpers.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import path from 'path';

const SRC = readFileSync(path.join(process.cwd(), 'src/app/api/iiif/[id]/search/route.ts'), 'utf8');

describe('IIIF search applies the free sample to anonymous readers (#1470)', () => {
  it('decides metering with the shared exemption ladder and tenant exemption', () => {
    expect(SRC).toMatch(/isMeteredAnonRequest\(request\)/);
    expect(SRC).toMatch(/getTenantContextFromRequest\(request\)\.id/);
  });

  it('drops hits on pages outside the free sample before building annotations', () => {
    const loop = SRC.slice(SRC.indexOf('for (const page of pages)'));
    const skip = loop.indexOf('isPageFree(');
    const firstBody = loop.indexOf('TextualBody');
    expect(skip).toBeGreaterThan(-1);
    expect(skip).toBeLessThan(firstBody);
  });

  it('projects seo_indexable, which isPageFree needs', () => {
    expect(SRC).toMatch(/seo_indexable: 1/);
  });
});
