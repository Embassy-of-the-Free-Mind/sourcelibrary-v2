/**
 * The session-record key scanner (#1730) must never emit a matched value.
 *
 * Every fixture here is invented and built at run time from split pieces, so this file
 * holds no key-shaped literal (the repo is mirrored publicly, and the PR secret scan
 * reads it). Each fixture's body carries FAKE so a human reading one knows what it is.
 *
 * The first block is the reason the scanner exists in this form: it feeds every fixture
 * through the CLI and the library, captures stdout, stderr, the report file and any
 * thrown error, and asserts that no 6-character window of any fixture appears in any of
 * them. Everything else (shapes, chunk overlap) comes after.
 */
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { spawnSync } from 'child_process';
import { Readable } from 'stream';
import { describe, it, expect, afterAll } from 'vitest';
import {
  PATTERNS,
  scanStream,
  scanFile,
  newTally,
} from '../../scripts/audit/session-record-key-scan.mjs';

const SCRIPT = join(__dirname, '../../scripts/audit/session-record-key-scan.mjs');

// A deterministic, obviously fake body of `n` characters from `alphabet`, seeded so each
// fixture differs. It always contains FAKE (when the alphabet allows) plus digits.
function fake(seed: number, n: number, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789'): string {
  let x = seed * 2654435761 >>> 0;
  let out = '';
  const marker = /[A-Z]/.test(alphabet) && alphabet.includes('F') ? 'FAKE' : '';
  while (out.length < n - marker.length) {
    x = (x * 1103515245 + 12345) >>> 0;
    out += alphabet[x % alphabet.length];
  }
  return (marker + out).slice(0, n);
}
const lowerHex = '0123456789abcdef';
const upperAlnum = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const lowerAlnum = 'abcdefghijklmnopqrstuvwxyz0123456789';
const b64url = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-';

// [expected kind, the whole string as it would sit in a record, the value part]
type Fx = { kind: string; text: string; value: string };
function fx(kind: string, before: string, value: string, after = ''): Fx {
  return { kind, text: before + value + after, value };
}
const J = (s: string) => s; // keeps prefixes visibly split in source
const jwtBody = J('ey') + 'J' + fake(1, 30, b64url) + '.' + J('ey') + 'J' + fake(2, 60, b64url) + '.' + fake(3, 43, b64url);
const FIXTURES: Fx[] = [
  fx('JWT', 'token: ', jwtBody),
  fx('AWS key id', 'id=', J('AK') + 'IA' + fake(4, 16, upperAlnum)),
  fx('AWS signing key', J('aws_secret') + '_access_key = ', fake(5, 40)),
  fx('Anthropic API key', '', J('sk-') + J('ant-') + 'api03-' + fake(6, 80, b64url)),
  fx('Anthropic OAuth token', '', J('sk-') + J('ant-') + 'oat01-' + fake(7, 80, b64url)),
  fx('OpenAI key', '', J('sk-') + 'proj-' + fake(8, 60, b64url)),
  fx('Google API key', '', J('AI') + 'za' + fake(9, 35, b64url)),
  fx('Google OAuth token', '', J('ya') + '29.' + fake(10, 60, b64url)),
  fx('GitHub token', '', J('gh') + 'p_' + fake(11, 36, 'ABCDEFGHJKabcdefghjk0123456789')),
  fx('Database URL password', J('postgres') + 'ql://reader:', fake(12, 24), '@db.example.invalid:5432/x'),
  fx('Private key block', '', J('-----BEGIN ') + 'RSA ' + J('PRIVATE ') + 'KEY-----\n' + fake(13, 64, b64url)),
  fx('Vercel token', '', J('vc') + 'p_' + fake(14, 48, 'ABCDEFGHJKabcdefghjk0123456789')),
  fx('Supabase key', '', J('sb') + 'p_' + fake(15, 40, lowerHex)),
  fx('Hetzner token', J('HCLOUD') + '_TOKEN=', fake(16, 64)),
  fx('Cloudflare token', J('CLOUDFLARE') + '_API_TOKEN=', fake(17, 40, b64url)),
  fx('Resend key', '', J('re') + '_' + fake(18, 8) + '_' + fake(19, 24)),
  fx('Replicate token', '', J('r8') + '_' + fake(20, 37)),
  fx('Hugging Face token', '', J('hf') + '_' + fake(21, 34)),
  fx('ntfy token', '', J('tk') + '_' + fake(22, 29, lowerAlnum)),
  fx('npm token', '', J('np') + 'm_' + fake(23, 36)),
  fx('HTTP auth header (bearer)', 'Authorization: ' + J('Bea') + 'rer ', fake(24, 48)),
  fx('NAME=value (credential-named)', J('MY_SERVICE') + '_SECRET="', fake(25, 32), '"'),
];

// Every window of `w` characters of every fixture string.
function windows(w = 6): string[] {
  const out = new Set<string>();
  for (const f of FIXTURES) for (let i = 0; i + w <= f.text.length; i++) out.add(f.text.slice(i, i + w));
  return [...out];
}
function leaks(haystack: string): string[] {
  // The report names its place roots, which sit under the test's temp dir; that dir's
  // own name (e.g. a job named after this very scan) is not a fixture leak.
  const h = haystack.split(tmpdir()).join('<tmp>');
  return windows().filter((win) => h.includes(win));
}

const dirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), 'keyscan-'));
  dirs.push(d);
  return d;
}
afterAll(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

// A place full of records: jsonl lines with JSON escaping, an env dump, a big file.
function buildPlace(): { dir: string; env: string } {
  const dir = tmp();
  const recs = join(dir, 'records');
  mkdirSync(recs);
  const lines = FIXTURES.map((f, i) => JSON.stringify({ i, type: 'tool_result', content: `out ${i}\n${f.text}\nend` }));
  writeFileSync(join(recs, 'session.jsonl'), lines.join('\n') + '\n');
  writeFileSync(join(recs, 'plain.txt'), FIXTURES.map((f) => f.text).join('\n\n'));
  writeFileSync(join(recs, 'big.log'), 'x'.repeat(3_000_000) + '\n' + FIXTURES[0].text + '\n' + 'y'.repeat(1_000_000));
  writeFileSync(join(recs, 'blob.bin'), Buffer.from([0, 1, 2, 0, 3]));
  const env = join(dir, 'envfile');
  writeFileSync(env, `${J('MY_SERVICE')}_SECRET=${FIXTURES[FIXTURES.length - 1].value}\nOTHER=nothing-here-at-all\n`);
  return { dir, env };
}

describe('no matched value is ever emitted', () => {
  it('the fixtures themselves are what the leak check looks for (the check can fail)', () => {
    // Guard against a vacuous test: the leak check must fire on a string that does carry one.
    expect(leaks('prefix ' + FIXTURES[3].text.slice(0, 12)).length).toBeGreaterThan(0);
  });

  it('CLI: stdout, stderr and the report file carry no fixture window', () => {
    const { dir, env } = buildPlace();
    const out = join(tmp(), 'report.json');
    const md = join(tmp(), 'report.md');
    const r = spawnSync(process.execPath, [SCRIPT, '--place', `fixtures=${dir}`, '--env-file', env,
      '--out', out, '--md', md, '--progress-every', '1'], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    const report = readFileSync(out, 'utf8');
    const table = readFileSync(md, 'utf8');
    expect(leaks(r.stdout)).toEqual([]);
    expect(leaks(r.stderr)).toEqual([]);
    expect(leaks(report)).toEqual([]);
    expect(leaks(table)).toEqual([]);
    // And it did find them: every kind counted at least once.
    const j = JSON.parse(report);
    for (const f of FIXTURES) expect(j.places.fixtures.kinds[f.kind]?.hits ?? 0, f.kind).toBeGreaterThan(0);
    // The env value was recognised as in use here, by hash only.
    expect(j.places.fixtures.kinds['NAME=value (credential-named)'].hits_matching_env_value).toBeGreaterThan(0);
    // The binary file was skipped and counted, not dropped.
    expect(j.places.fixtures.skipped.binary).toBe(1);
  });

  it('the report never records a file path below the place', () => {
    const { dir } = buildPlace();
    const out = join(tmp(), 'report.json');
    spawnSync(process.execPath, [SCRIPT, '--place', `fixtures=${dir}`, '--out', out], { encoding: 'utf8' });
    const report = readFileSync(out, 'utf8');
    expect(report).not.toContain('session.jsonl');
    expect(report).not.toContain('records');
  });

  it('a stream error whose message carries a value does not carry it out', async () => {
    const value = FIXTURES[5].text;
    const s = new Readable({
      read() {
        this.push('some text ' + value + ' more');
        this.destroy(new Error('boom near ' + value));
      },
    });
    const tally = newTally();
    let thrown: unknown;
    try { await scanStream(s, tally, {}); } catch (e) { thrown = e; }
    const said = thrown ? `${(thrown as Error).message} ${(thrown as Error).stack ?? ''} ${String(thrown)}` : '';
    expect(leaks(said)).toEqual([]);
    expect(leaks(JSON.stringify(tally, (_, v) => (v instanceof Set ? v.size : v)))).toEqual([]);
  });

  it('a file that cannot be read is counted by error code, and no path or value is thrown', async () => {
    const tally = newTally();
    const res = await scanFile(join(tmp(), 'missing-' + FIXTURES[2].value), tally, {});
    expect(res.skipped).toBe('ENOENT');
    expect(leaks(JSON.stringify(res))).toEqual([]);
  });

  it('a bad argument fails without echoing the argument', () => {
    const r = spawnSync(process.execPath, [SCRIPT, '--place', FIXTURES[3].text], { encoding: 'utf8' });
    expect(r.status).not.toBe(0);
    expect(leaks(r.stdout + r.stderr)).toEqual([]);
  });
});

describe('shapes', () => {
  it('every fixture is found by its own kind', async () => {
    for (const f of FIXTURES) {
      const tally = newTally();
      await scanStream(Readable.from([f.text]), tally, {});
      expect(tally.kinds.get(f.kind)?.hits ?? 0, f.kind).toBeGreaterThan(0);
    }
  });

  it('a value right after an escaped newline in a .jsonl line is found', async () => {
    for (const f of FIXTURES) {
      const tally = newTally();
      await scanStream(Readable.from([JSON.stringify({ c: `line one\n${f.text}\nline three` })]), tally, {});
      expect(tally.kinds.get(f.kind)?.hits ?? 0, f.kind).toBeGreaterThan(0);
    }
  });

  it('JSON-escaped forms are found too', async () => {
    const tally = newTally();
    const esc = JSON.stringify(JSON.stringify({ a: `${J('MY_SERVICE')}_TOKEN="${fake(30, 24)}"` }));
    await scanStream(Readable.from([esc]), tally, {});
    expect(tally.kinds.get('NAME=value (credential-named)')?.hits).toBe(1);
  });

  it('prose and placeholders do not fire', async () => {
    const tally = newTally();
    const text = [
      'the API_KEY=${API_KEY} is read from env',
      'PASSWORD=aaaaaaaaaaaaaaaaaaaaaaaa',
      `Authorization: ${J('Bea')}rer $(cat /some/file)`,
      `${J('postgres')}ql://user:<password>@host/db`,
      'a sentence about tokens and secrets with no value in it at all',
    ].join('\n');
    await scanStream(Readable.from([text]), tally, {});
    expect([...tally.kinds.values()].reduce((n, k) => n + k.hits, 0)).toBe(0);
  });

  it('kind names come from the pattern table only', () => {
    const kinds = PATTERNS.map((p: { kind: string }) => p.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    for (const f of FIXTURES) expect(kinds).toContain(f.kind);
  });
});

describe('chunk overlap', () => {
  it('a value split across a chunk boundary is counted exactly once, at any chunk size', async () => {
    const corpus = FIXTURES.map((f, i) => 'z'.repeat(37 + i * 11) + ' ' + f.text + ' ').join('\n');
    const counts: number[] = [];
    for (const size of [7, 16, 31, 64, 257, 1 << 20]) {
      const tally = newTally();
      const parts: string[] = [];
      for (let i = 0; i < corpus.length; i += size) parts.push(corpus.slice(i, i + size));
      await scanStream(Readable.from(parts), tally, { chunkChars: size });
      counts.push([...tally.kinds.values()].reduce((n, k) => n + k.hits, 0));
    }
    expect(new Set(counts).size).toBe(1);
    expect(counts[0]).toBeGreaterThanOrEqual(FIXTURES.length);
  });

  it('distinct values are counted once however often they repeat', async () => {
    const t = FIXTURES[8].text;
    const tally = newTally();
    await scanStream(Readable.from([`${t}\n${t}\n${t}`]), tally, {});
    const k = tally.kinds.get('GitHub token')!;
    expect(k.hits).toBe(3);
    expect(k.distinct.size).toBe(1);
  });
});
