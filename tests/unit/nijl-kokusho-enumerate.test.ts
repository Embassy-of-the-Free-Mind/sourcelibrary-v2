/**
 * NIJL Kokusho enumerator (#867, #1505): the rights rule and the subject filter that order the bulk import.
 *
 * PRIOR ART: none — scripts/import/nijl-kokusho-enumerate.mjs had no test; searched tests/unit for nijl, kokusho, ccLicence.
 */
import { describe, it, expect } from 'vitest';
// @ts-expect-error — plain .mjs script, no types
import { ccLicence, classifyRights, hasSubject } from '../../scripts/import/nijl-kokusho-enumerate.mjs';

describe('ccLicence', () => {
  it('accepts PDM, CC0, BY, BY-SA, BY-NC', () => {
    expect(ccLicence('https://creativecommons.org/publicdomain/mark/1.0/')).toBe('Public Domain Mark 1.0');
    expect(ccLicence('https://creativecommons.org/publicdomain/zero/1.0/')).toBe('CC0 1.0');
    expect(ccLicence('https://creativecommons.org/licenses/by-sa/4.0/')).toBe('CC BY-SA 4.0');
    expect(ccLicence('https://creativecommons.org/licenses/by-nc/4.0/')).toBe('CC BY-NC 4.0');
  });
  it('refuses ND and rightsstatements NoC-CR', () => {
    expect(ccLicence('https://creativecommons.org/licenses/by-nd/4.0/')).toBeNull();
    expect(ccLicence('http://rightsstatements.org/vocab/NoC-CR/1.0/')).toBeNull();
  });
  it('refuses a NIJL record whose manifest is on another host', () => {
    expect(classifyRights({ manifest: 'https://dl.ndl.go.jp/api/iiif/1/manifest.json' }, null).ok).toBe(false);
  });
});

describe('hasSubject', () => {
  const SCI = ['和算', '医学', '本草', '天文', '暦'];
  it('matches a listed subject inside a compound keyword', () => {
    expect(hasSubject('和算・暦', SCI)).toBe(true);
    expect(hasSubject('本草', SCI)).toBe(true);
  });
  it('does not match an unlisted subject or an empty keyword', () => {
    expect(hasSubject('俳諧', SCI)).toBe(false);
    expect(hasSubject('', SCI)).toBe(false);
    expect(hasSubject(undefined, SCI)).toBe(false);
  });
});
