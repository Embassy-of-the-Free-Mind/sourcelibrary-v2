import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// A partner iframe is sized to fit its page (EmbedResizeReporter -> embed/v1.js),
// so inside it `vh` is a share of a height the page itself sets. A hero with a
// raw 75vh minimum settled at 4x the rest of the page and showed a blown-up crop
// on every book page on the Embassy's site. The real guard is the browser audit,
// scripts/audit/embed-frame-height.mjs; this catches the same mistake at PR time.
const hero = readFileSync('src/components/book/HeroVariants.tsx', 'utf8');
const css = readFileSync('src/app/globals.css', 'utf8');

describe('book hero inside a self-sizing frame', () => {
  it('uses no raw viewport-height units', () => {
    expect(hero.match(/\[[^\]]*\d+(?:s|d|l)?vh[^\]]*\]/g) ?? []).toEqual([]);
  });

  it('sizes from --hero-vh, which is a fixed length in embed mode', () => {
    expect(hero).toContain('var(--hero-vh)');
    expect(css).toMatch(/:root\s*{\s*--hero-vh:\s*1vh;/);
    expect(css).toMatch(/\.embed-mode\s*{\s*--hero-vh:\s*[\d.]+px;/);
  });
});

// The browser audit compares the framed page with the same page in a plain window. On 2026-11-27
// the plain window was Cloudflare's challenge screen (an edge rule challenges a direct visit to a
// partner page since 11-26, #1215): one window tall, so the book read as "too tall" and paged high.
describe('embed-frame-height: a direct load that is not the page is never measured', () => {
  const PASS = 'a'.repeat(64);

  it('a Cloudflare challenge is a reason, and says whether the pass was sent', async () => {
    const { notThePage } = await import('../../scripts/audit/embed-frame-height.mjs');
    expect(notThePage(403, { 'cf-mitigated': 'challenge' }, false)).toMatch(/challenge.*operator pass not sent/);
    expect(notThePage(403, { 'cf-mitigated': 'challenge' }, true)).toMatch(/challenge.*operator pass sent/);
    expect(notThePage(403, {}, true)).toMatch(/HTTP 403/);
    expect(notThePage(502, {}, false)).toMatch(/HTTP 502/);
    expect(notThePage(200, {}, false)).toBeNull();
    expect(notThePage(200, { 'cf-mitigated': 'challenge' }, true)).toMatch(/challenge/);
  });

  it('the operator pass goes only to our own host over https, and only when well formed', async () => {
    const { passFor } = await import('../../scripts/audit/embed-frame-height.mjs');
    const env = { SL_EDGE_OPERATOR_PASS: PASS };
    expect(passFor('https://sourcelibrary.org/embed/bph/book/x', env)).toBe(PASS);
    expect(passFor('https://bph.sourcelibrary.org/book/x', env)).toBe(PASS);
    expect(passFor('https://www.embassyofthefreemind.com/digital-collection-search?book=x', env)).toBe('');
    expect(passFor('https://sourcelibrary.org.evil.test/embed/bph', env)).toBe('');
    expect(passFor('http://sourcelibrary.org/embed/bph', env)).toBe('');
    expect(passFor('https://sourcelibrary.org/embed/bph', {})).toBe('');
    expect(passFor('https://sourcelibrary.org/embed/bph', { SL_EDGE_OPERATOR_PASS: 'short' })).toBe('');
    expect(passFor('not a url', env)).toBe('');
  });

  it('reads the pass from an env file by its own line, and nothing else', async () => {
    const { passFromEnvFile } = await import('../../scripts/audit/embed-frame-height.mjs');
    const dir = mkdtempSync(join(tmpdir(), 'frame-check-'));
    const file = join(dir, 'env');
    writeFileSync(file, `MONGODB_URI=mongodb://x\nSL_EDGE_OPERATOR_PASS=${PASS}\nOTHER=1\n`);
    expect(passFromEnvFile(file)).toBe(PASS);
    writeFileSync(file, `SL_EDGE_OPERATOR_PASS="${PASS}"\n`);
    expect(passFromEnvFile(file)).toBe(PASS);
    writeFileSync(file, `NOT_SL_EDGE_OPERATOR_PASS=${PASS}\nSL_EDGE_OPERATOR_PASS=short\n`);
    expect(passFromEnvFile(file)).toBe('');
    expect(passFromEnvFile(join(dir, 'missing'))).toBe('');
  });
});
