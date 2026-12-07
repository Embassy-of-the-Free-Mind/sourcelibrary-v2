import { describe, it, expect } from 'vitest';
import { normalizeDigitalCopyUrl, digitalCopyHost } from '@/lib/bph-digital-copy';
import { EDITABLE_BPH_FIELDS } from '@/lib/bph-catalog';

describe('normalizeDigitalCopyUrl', () => {
  it('keeps a web address a cataloguer pastes', () => {
    expect(normalizeDigitalCopyUrl('https://books.google.com/books?id=abc123')).toBe('https://books.google.com/books?id=abc123');
    expect(normalizeDigitalCopyUrl('  https://gallica.bnf.fr/ark:/12148/bpt6k1234  ')).toBe('https://gallica.bnf.fr/ark:/12148/bpt6k1234');
    expect(normalizeDigitalCopyUrl('http://www.e-rara.ch/zuz/content/titleinfo/123')).toBe('http://www.e-rara.ch/zuz/content/titleinfo/123');
  });

  it('adds https:// to an address that starts with www.', () => {
    expect(normalizeDigitalCopyUrl('www.digitale-sammlungen.de/view/bsb1234')).toBe('https://www.digitale-sammlungen.de/view/bsb1234');
  });

  it('clears the field when it is emptied', () => {
    expect(normalizeDigitalCopyUrl('')).toBeNull();
    expect(normalizeDigitalCopyUrl('   ')).toBeNull();
    expect(normalizeDigitalCopyUrl(null)).toBeNull();
    expect(normalizeDigitalCopyUrl(undefined)).toBeNull();
  });

  it('refuses anything that is not a web link', () => {
    for (const bad of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'ftp://example.org/file',
      'not a link',
      'books.google.com/books?id=1',
      'https://localhost/x',
      'https://user:pass@example.org/',
      `https://example.org/${'a'.repeat(2001)}`,
    ]) {
      expect(() => normalizeDigitalCopyUrl(bad), bad).toThrow(/Digital copy link/);
    }
  });
});

describe('digitalCopyHost', () => {
  it('names the site on the link', () => {
    expect(digitalCopyHost('https://www.e-rara.ch/zuz/123')).toBe('e-rara.ch');
    expect(digitalCopyHost('https://books.google.com/books?id=1')).toBe('books.google.com');
  });

  it('gives null for nothing, or for a stored value that is not a web link', () => {
    expect(digitalCopyHost(null)).toBeNull();
    expect(digitalCopyHost('')).toBeNull();
    expect(digitalCopyHost('javascript:alert(1)')).toBeNull();
    expect(digitalCopyHost('garbage')).toBeNull();
  });
});

describe('editor whitelist', () => {
  it('lets the catalogue editor write digital_copy_url', () => {
    expect(EDITABLE_BPH_FIELDS).toContain('digital_copy_url');
  });
});
