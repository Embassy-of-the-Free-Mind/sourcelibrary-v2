import { describe, expect, it } from 'vitest';
import { masterFenceHeaders as appHeaders, withMasterFence as appInit } from '@/lib/master-fence';
// @ts-expect-error plain .mjs mirror for scripts, no type declarations
import { masterFenceHeaders as scriptHeaders, withMasterFence as scriptInit } from '../../scripts/lib/master-fence.mjs';

// scripts/lib/master-fence.mjs mirrors src/lib/master-fence.ts for node scripts (#1464): they must agree.
const env = { MASTER_FENCE_KEY: 'test-key' };
const urls = [
  'https://images.sourcelibrary.org/archived/abc/1.jpg',
  'http://images.sourcelibrary.org/archived/abc/1.jpg',
  'https://archive.org/download/x/page.jpg',
  'https://images.sourcelibrary.org.evil.example/archived/abc/1.jpg',
  'not a url',
];

describe('master-fence script mirror', () => {
  it.each(urls)('same headers as the app helper for %s', (url) => {
    expect(scriptHeaders(url, env)).toEqual(appHeaders(url, env));
    expect(scriptHeaders(url, {})).toEqual({});
  });
  it('does not follow redirects while the key is attached, like the app helper', () => {
    const url = urls[0];
    for (const redirect of ['follow', 'error', 'manual'] as RequestRedirect[]) {
      expect(scriptInit(url, { redirect }, env).redirect).toBe(appInit(url, { redirect }, env).redirect);
    }
    expect(scriptInit(urls[2], { redirect: 'follow' }, env)).toEqual({ redirect: 'follow' });
  });
});
