/**
 * /give and /pledge pick a donor's default payment/tax route from their country,
 * so a wrong country shows the wrong option. Both pages read it through
 * clientCountry() (src/lib/client-ip.ts), which works on Vercel AND on a web box,
 * where Caddy strips x-vercel-ip-country and only cf-ipcountry arrives (#1445).
 *
 * PRIOR ART: tests/unit/reader-origin-box-traps-8384.test.ts pins clientCountry's
 * spoofing rules (forged headers, XX/T1); this file pins the four header shapes the
 * giving pages see and that nothing in src/ reads the Vercel header around the helper.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { clientCountry } from '@/lib/client-ip';

const CF_EDGE = '172.70.248.13'; // a Cloudflare edge node: the peer behind the CDN
const DIRECT = '81.2.69.160'; // a direct caller on a *.vercel.app host

describe('clientCountry: the four header shapes (#1445)', () => {
  afterEach(() => {
    delete process.env.SL_BOX_CLIENT_IDENTITY;
  });

  describe('on Vercel', () => {
    it('Vercel header only → that country', () => {
      expect(clientCountry(new Headers({ 'x-vercel-ip-country': 'NL', 'x-forwarded-for': DIRECT }))).toBe('NL');
    });

    it('CF-IPCountry only → that country', () => {
      expect(clientCountry(new Headers({ 'cf-ipcountry': 'MX', 'x-forwarded-for': CF_EDGE }))).toBe('MX');
    });

    it('both, behind the CDN → CF-IPCountry (Vercel geolocated the edge node, not the reader)', () => {
      const h = new Headers({ 'x-vercel-ip-country': 'US', 'cf-ipcountry': 'MX', 'x-forwarded-for': CF_EDGE });
      expect(clientCountry(h)).toBe('MX');
    });

    it('both, off the CDN → the Vercel header (cf-ipcountry is client-written there)', () => {
      const h = new Headers({ 'x-vercel-ip-country': 'NL', 'cf-ipcountry': 'US', 'x-forwarded-for': DIRECT });
      expect(clientCountry(h)).toBe('NL');
    });

    it('neither → null, so the page falls back to its default route', () => {
      expect(clientCountry(new Headers({ 'x-forwarded-for': DIRECT }))).toBeNull();
      expect(clientCountry(new Headers())).toBeNull();
    });
  });

  describe('on a web box (SL_BOX_CLIENT_IDENTITY=cloudflare)', () => {
    it('CF-IPCountry only → that country (the case the pages used to miss)', () => {
      process.env.SL_BOX_CLIENT_IDENTITY = 'cloudflare';
      expect(clientCountry(new Headers({ 'cf-ipcountry': 'DE' }))).toBe('DE');
    });

    it('Vercel header only → null: nothing on a box vouches for it', () => {
      process.env.SL_BOX_CLIENT_IDENTITY = 'cloudflare';
      expect(clientCountry(new Headers({ 'x-vercel-ip-country': 'US' }))).toBeNull();
    });

    it('both → CF-IPCountry', () => {
      process.env.SL_BOX_CLIENT_IDENTITY = 'cloudflare';
      expect(clientCountry(new Headers({ 'x-vercel-ip-country': 'US', 'cf-ipcountry': 'DE' }))).toBe('DE');
    });

    it('neither → null', () => {
      process.env.SL_BOX_CLIENT_IDENTITY = 'cloudflare';
      expect(clientCountry(new Headers())).toBeNull();
    });
  });
});

describe('every country read in src/ goes through clientCountry', () => {
  it('/give and /pledge call clientCountry', () => {
    for (const page of ['src/app/give/page.tsx', 'src/app/pledge/page.tsx']) {
      expect(readFileSync(page, 'utf8'), page).toMatch(/clientCountry\(await headers\(\)\)/);
    }
  });

  it('only src/lib/client-ip.ts reads the x-vercel-ip-country header', () => {
    // A quoted header name is a read; the name in a comment is not.
    const hits = execFileSync('git', ['grep', '-nE', `['"\`]x-vercel-ip-country['"\`]`, '--', 'src'], {
      encoding: 'utf8',
    }).trim().split('\n').filter(Boolean);
    const outside = hits.filter((l) => !l.startsWith('src/lib/client-ip.ts:') && !/^\S+:\d+:\s*(\/\/|\*)/.test(l));
    expect(outside).toEqual([]);
  });
});
