import { describe, it, expect } from 'vitest';
// @ts-expect-error -- .mjs script without types
import { ineligible, hebrewImprint } from '../../scripts/catalog-coverage/ustc-link-import.mjs';

// #1868: which USTC scan links the importer may take. A link no step has asked is not "does not answer",
// and a Hebrew incunable USTC files as Latin must not be stamped Latin.
const ok = { class: 'importable', link_status: 200, link_ok: true, manifest_url: 'https://x/manifest', holdings: { verdict: 'new' } };

describe('ustc-link-import ineligible()', () => {
  it('takes an answering, importable, unheld link', () => {
    expect(ineligible(ok)).toBeNull();
  });
  it('names a link nobody checked (e.g. a library skipped with --skip)', () => {
    const { link_status, link_ok, ...unchecked } = ok;
    expect(ineligible(unchecked)).toBe('link not checked');
  });
  it('refuses a held object or edition', () => {
    for (const verdict of ['same_object', 'same_edition', 'possible_same_edition', 'other_edition']) {
      expect(ineligible({ ...ok, holdings: { verdict } })).toBe(`held: ${verdict}`);
    }
  });
  it('leaves out a Hebrew imprint that USTC lists as Latin', () => {
    const soncino = { title: 'Torah, Neviim, Ketuvim', printer: 'Soncino, Joshua Solomon', imprint: 'Soncino, Abraham ben Hayyim, for Joshua Solomon Soncino, 22 April 1488' };
    expect(hebrewImprint(soncino)).toBe(true);
    expect(ineligible(ok, soncino)).toMatch(/^not Latin/);
    const latin = { title: 'Sylvarum sex opuscula', printer: 'Bade, Josse', imprint: 'Paris, Josse Bade, 1502' };
    expect(hebrewImprint(latin)).toBe(false);
    expect(ineligible(ok, latin)).toBeNull();
  });
});
