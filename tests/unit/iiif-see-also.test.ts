import { describe, it, expect } from 'vitest';
import { buildManifestSeeAlso } from '@/lib/iiif-see-also';

describe('buildManifestSeeAlso', () => {
  it('links the JSON record and the JSON-LD description, both under /api/', () => {
    const s = buildManifestSeeAlso('abc123');
    expect(s.map((x) => x.id)).toEqual([
      'https://sourcelibrary.org/api/books/abc123',
      'https://sourcelibrary.org/api/dts/collection?id=abc123',
    ]);
    const ld = s[1];
    expect(ld.type).toBe('Dataset');
    expect(ld.format).toBe('application/ld+json');
    expect(ld.profile).toMatch(/^https:\/\//);
    expect(ld.label).toEqual({ en: [expect.any(String)] });
  });

  it('appends the original manifest when the book was imported from one', () => {
    const s = buildManifestSeeAlso('abc123', 'https://example.org/iiif/m.json');
    expect(s).toHaveLength(3);
    expect(s[2]).toMatchObject({ id: 'https://example.org/iiif/m.json', type: 'Manifest' });
  });

  it('encodes ids that are not URL-safe', () => {
    expect(buildManifestSeeAlso('a b')[1].id).toBe('https://sourcelibrary.org/api/dts/collection?id=a%20b');
  });
});
