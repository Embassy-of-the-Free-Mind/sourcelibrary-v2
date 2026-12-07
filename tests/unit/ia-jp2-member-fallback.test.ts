// IA leaves the IIIF renderer will not serve (#1061): IA answers 500/504 at full/max for some
// leaves on every request, while the JP2 they render downloads fine. The fallback fetches that
// member, which is the same file by construction (no leaf mapping).
import { describe, it, expect } from 'vitest';
import { iaMemberDownloadUrl } from '../../scripts/lib/ia-zip-ledger.mjs';
import { fetchPageMaster } from '../../scripts/lib/iiif-utils.mjs';

const IA = 'https://iiif.archive.org/image/iiif/3/patrologiaecursu150mign%2Fpatrologiaecursu150mign_jp2.zip%2Fpatrologiaecursu150mign_jp2%2Fpatrologiaecursu150mign_0513.jp2/full/max/0/default.jpg';

describe('iaMemberDownloadUrl', () => {
  it('names the zip member the IIIF URL renders', () => {
    expect(iaMemberDownloadUrl(IA)).toBe(
      'https://archive.org/download/patrologiaecursu150mign/patrologiaecursu150mign_jp2.zip/patrologiaecursu150mign_jp2/patrologiaecursu150mign_0513.jp2',
    );
  });
  it('returns null for URLs that do not name a zip member', () => {
    expect(iaMemberDownloadUrl('https://iiif.archive.org/iiif/foo$12/full/full/0/default.jpg')).toBeNull();
    expect(iaMemberDownloadUrl('https://api.digitale-sammlungen.de/iiif/image/v2/bsb1_00001/full/full/0/default.jpg')).toBeNull();
    expect(iaMemberDownloadUrl(undefined as unknown as string)).toBeNull();
  });
});

describe('fetchPageMaster IA member fallback', () => {
  const member = { buffer: Buffer.from('jpeg'), width: 2428, height: 3865, url: 'm' };
  it('falls back to the JP2 member when the IIIF render fails', async () => {
    const out = await fetchPageMaster(IA, {
      download: async () => { throw new Error('HTTP 504'); },
      fetchIaMember: async () => member,
    });
    expect(out.buffer).toBe(member.buffer);
    expect(out.nativeWidth).toBe(2428);
    expect(out.url).toBe('m');
  });
  it('does not fall back on a throttled refusal', async () => {
    const err = Object.assign(new Error('HTTP 429'), { throttled: true });
    let called = false;
    await expect(fetchPageMaster(IA, {
      download: async () => { throw err; },
      fetchIaMember: async () => { called = true; return member; },
    })).rejects.toBe(err);
    expect(called).toBe(false);
  });
  it('does not fall back for a host that is not IA', async () => {
    let called = false;
    await expect(fetchPageMaster('https://example.org/iiif/x/full/full/0/default.jpg', {
      download: async () => { throw new Error('HTTP 500'); },
      fetchIaMember: async () => { called = true; return member; },
    })).rejects.toThrow('HTTP 500');
    expect(called).toBe(false);
  });
  it('reports both failures when the member fails too', async () => {
    await expect(fetchPageMaster(IA, {
      download: async () => { throw new Error('HTTP 504'); },
      fetchIaMember: async () => { throw new Error('HTTP 404 fetching JP2 member'); },
    })).rejects.toThrow('HTTP 504; JP2 member fallback: HTTP 404 fetching JP2 member');
  });
});
