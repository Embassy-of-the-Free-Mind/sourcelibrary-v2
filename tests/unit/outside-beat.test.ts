/**
 * machines-heartbeat.mjs → the outside watcher (v3 #2326 step 8): settings from the env or the root-only file,
 * nothing at all when unconfigured, and a beat that can fail without throwing.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { outsideBeat, outsideWatchSettings } from '../../scripts/maintenance/machines-heartbeat.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'outside-beat-'));
const file = path.join(tmp, 'outside-watch.env');
const missing = path.join(tmp, 'none.env');

describe('outsideWatchSettings', () => {
  it('is null when neither the env nor the file has both values', () => {
    expect(outsideWatchSettings({}, missing)).toBeNull();
    expect(outsideWatchSettings({ OUTSIDE_WATCH_URL: 'https://w.test' }, missing)).toBeNull();
  });
  it('reads the file, quotes and export allowed', () => {
    fs.writeFileSync(file, '# c\nexport OUTSIDE_WATCH_URL="https://w.test"\nOUTSIDE_WATCH_TOKEN=abc\n');
    expect(outsideWatchSettings({}, file)).toEqual({ url: 'https://w.test', token: 'abc' });
  });
  it('the environment wins over the file', () => {
    expect(outsideWatchSettings({ OUTSIDE_WATCH_URL: 'https://env.test', OUTSIDE_WATCH_TOKEN: 'e' }, file)).toEqual({ url: 'https://env.test', token: 'e' });
  });
});

describe('outsideBeat', () => {
  const settings = { url: 'https://w.test', token: 'tok' };
  it('does nothing unconfigured or with no boxes', async () => {
    let called = 0;
    const f = async () => { called++; return new Response('{}'); };
    expect(await outsideBeat(['main'], { settings: null, f })).toBeNull();
    expect(await outsideBeat([], { settings, f })).toBeNull();
    expect(called).toBe(0);
  });
  it('POSTs /beat with the token and the names', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const f = async (url: URL | string, init: RequestInit) => { seen = { url: String(url), init }; return new Response('{"ok":true}'); };
    expect(await outsideBeat(['main', 'sl-pg-1'], { settings, f })).toBe(200);
    expect(seen!.url).toBe('https://w.test/beat');
    expect((seen!.init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(seen!.init.body).toBe('{"boxes":["main","sl-pg-1"]}');
  });
  it('never throws on a network error or a refusal', async () => {
    expect(await outsideBeat(['main'], { settings, f: async () => { throw new Error('down'); } })).toBeNull();
    expect(await outsideBeat(['main'], { settings, f: async () => new Response('no', { status: 401 }) })).toBe(401);
  });
});
