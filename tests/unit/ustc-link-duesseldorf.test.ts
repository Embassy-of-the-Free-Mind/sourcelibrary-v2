/**
 * USTC links to ULB Düsseldorf (Visual Library) fold to its IIIF manifest (#1873). URLs as USTC lists them, 2026-12-05.
 */
import { describe, it, expect } from 'vitest';
import { foldLink, duesseldorfId } from '../../scripts/catalog-coverage/ustc-link-sort.mjs';

describe('USTC links to ULB Düsseldorf', () => {
  it('an /id/ link and an ihd titleinfo link go to the i3f manifest on the current host', () => {
    expect(foldLink('http://digital.ub.uni-duesseldorf.de/id/6471080')).toMatchObject({
      provider: 'duesseldorf', class: 'importable', source: 'duesseldorf', source_id: '6471080',
      manifest_url: 'https://digital.ulb.hhu.de/i3f/v20/6471080/manifest',
    });
    expect(foldLink('http://digital.ub.uni-duesseldorf.de/ihd/content/titleinfo/2402406')).toMatchObject({
      class: 'importable', manifest_url: 'https://digital.ulb.hhu.de/i3f/v20/2402406/manifest',
    });
  });
  it('a URN waits for its redirect; a page naming no object stays an adapter link', () => {
    expect(foldLink('http://nbn-resolving.de/urn:nbn:de:hbz:061:1-72269')).toMatchObject({ provider: 'duesseldorf', class: 'importable', needs_redirect: true });
    expect(foldLink('http://digital.ub.uni-duesseldorf.de/ink/wiki')).toMatchObject({ provider: 'duesseldorf', class: 'adapter' });
  });
  it('finds the object id in a redirected page', () => {
    expect(duesseldorfId('<a href="/i3f/v20/2402406/manifest">IIIF</a>')).toBe('2402406');
    expect(duesseldorfId('https://digital.ulb.hhu.de/urn/urn:nbn:de:hbz:061:1-72269')).toBeNull();
  });
});
