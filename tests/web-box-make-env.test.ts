// PRIOR ART: none — git grep "make-env" over tests/ finds nothing; tests/mongo-selfhost-follower.test.ts tests an
// infrastructure lib by import, but make-env.mjs is a script that runs on load, so this spawns it.
// #904 review 909-1: a reader-policy variable that is missing or unreadable must stop make-env, never fall back to a
// default (METERED_READER unset = the box serves the whole text that production withholds).
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const SCRIPT = path.join(__dirname, '..', 'infrastructure', 'web-box', 'make-env.mjs');

const BASE = {
  BOX_MONGODB_URI: 'mongodb://webbox:pw@10.0.0.2:27017,10.0.0.3:27017/?replicaSet=rs0&authSource=admin',
  GUARD_MONGO_HOSTS: '10.0.0.2,10.0.0.3',
  MONGODB_DB: 'bookstore',
  SUPABASE_URL: 'https://example.supabase.co',
  SUPABASE_ANON_KEY: 'anon',
  PROVENANCE_SECRET_KEY: 'test-provenance-key',
};
const POLICY = { METERED_READER: '1', API_AUTH_ENFORCE: '1', API_ANON_LIMIT_PER_HOUR: '120', AUTHOR_THESAURUS_READPATH: '1' };

function run(extra: Record<string, string | undefined>) {
  const env: Record<string, string> = { PATH: process.env.PATH ?? '' };
  for (const [k, v] of Object.entries({ ...BASE, ...POLICY, ...extra })) if (v !== undefined) env[k] = v;
  const r = spawnSync(process.execPath, [SCRIPT], { env, encoding: 'utf8' });
  const lines = r.stdout.split('\n').filter(Boolean);
  const out = Object.fromEntries(lines.map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  return { status: r.status, out, stdout: r.stdout, stderr: r.stderr };
}

describe('make-env reader policy', () => {
  it('writes the four values it was given, and nothing for the keys production leaves unset', () => {
    const r = run({});
    expect(r.status).toBe(0);
    expect(r.out).toMatchObject(POLICY);
    expect(r.out.READ_PAGE_BUDGET).toBeUndefined();
    expect(r.out.IMAGE_GATE_ENFORCE).toBeUndefined();
  });

  // #1314: without the key a box serves translated text with no provenance marks, silently.
  it('copies PROVENANCE_SECRET_KEY, and stops without it', () => {
    expect(run({}).out.PROVENANCE_SECRET_KEY).toBe('test-provenance-key');
    const r = run({ PROVENANCE_SECRET_KEY: undefined });
    expect(r.status).not.toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('PROVENANCE_SECRET_KEY');
  });

  for (const k of Object.keys(POLICY)) {
    it(`stops when ${k} is missing, and writes nothing`, () => {
      const r = run({ [k]: undefined });
      expect(r.status).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain(`${k} is missing`);
    });
    it(`stops when ${k} is empty (unreadable)`, () => {
      const r = run({ [k]: '' });
      expect(r.status).toBe(1);
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain(`${k} is empty`);
    });
  }

  it('refuses METERED_READER=0 unless the operator says so explicitly', () => {
    expect(run({ METERED_READER: '0' }).status).toBe(1);
    const r = run({ METERED_READER: '0', BOX_ALLOW_UNMETERED: '1' });
    expect(r.status).toBe(0);
    expect(r.out.METERED_READER).toBe('0');
  });

  it('refuses a malformed value', () => {
    expect(run({ METERED_READER: 'yes' }).status).toBe(1);
    expect(run({ API_ANON_LIMIT_PER_HOUR: '0' }).status).toBe(1);
    expect(run({ API_AUTH_ENFORCE: 'true' }).status).toBe(1);
  });

  it('copies a gating key production sets, and stops when it is set but empty', () => {
    expect(run({ READ_PAGE_BUDGET: 'off' }).out.READ_PAGE_BUDGET).toBe('off');
    const r = run({ IMAGE_GATE_ENFORCE: '' });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('IMAGE_GATE_ENFORCE is set but empty');
  });

  it('leaves an unreadable rendering-only switch to the code default, with a note', () => {
    const r = run({ CANONICAL_ENTITIES_READPATH: '' });
    expect(r.status).toBe(0);
    expect(r.out.CANONICAL_ENTITIES_READPATH).toBeUndefined();
    expect(r.stderr).toContain('CANONICAL_ENTITIES_READPATH not readable');
    expect(run({ CANONICAL_ENTITIES_READPATH: '1' }).out.CANONICAL_ENTITIES_READPATH).toBe('1');
  });

  // #1446: the gateway key reaches a box only when the box can write the meters that cap the re-ranker's spend.
  it('copies AI_GATEWAY_API_KEY only when the guard allows the spend-meter writes', () => {
    const KEY = 'test-gateway-key';
    const left = run({ AI_GATEWAY_API_KEY: KEY });
    expect(left.status).toBe(0);
    expect(left.out.AI_GATEWAY_API_KEY).toBeUndefined();
    expect(left.stderr).toContain('AI_GATEWAY_API_KEY left out');
    expect(left.stderr).toContain('bookstore.ai_usage:insert');
    expect(left.stderr).not.toContain(KEY);

    const half = run({ AI_GATEWAY_API_KEY: KEY, BOX_GUARD_MONGO_WRITES: 'bookstore.ai_usage:insert' });
    expect(half.out.AI_GATEWAY_API_KEY).toBeUndefined();
    expect(half.stderr).toContain('bookstore.rate_limits:findandmodify');

    const metered = run({
      AI_GATEWAY_API_KEY: KEY,
      BOX_GUARD_MONGO_WRITES: 'bookstore.api_usage:insert,createIndexes;bookstore.ai_usage:insert;bookstore.rate_limits:findAndModify,createIndexes',
    });
    expect(metered.status).toBe(0);
    expect(metered.out.AI_GATEWAY_API_KEY).toBe(KEY);
    expect(metered.stderr).not.toContain(KEY);

    expect(run({}).out.AI_GATEWAY_API_KEY).toBeUndefined();
  });
});
