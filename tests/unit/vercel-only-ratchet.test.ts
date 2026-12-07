/**
 * New app code must not lean on things only Vercel has (#1559 item e, from #903).
 *
 * The reader pages are moving to web boxes that run plain `next start` behind Cloudflare
 * (infrastructure/web-box/README.md). On a box there is no `x-vercel-*` request header, no
 * `VERCEL_*` variable, no OIDC token, no `@vercel/request-context`, and no Vercel cron. Code that
 * reads one of them does not crash there: it quietly takes its fallback (a country of null, a
 * self-call to `https://undefined`, a commit sha of 'dev'), which is the kind of break readers find
 * before we do.
 *
 * Today's uses are a recorded baseline (tests/unit/vercel-only-baseline.json): per file, per token,
 * a count. The count may fall; it may not rise, and a token in a file that had none fails with a
 * message that says what to use instead. When a count falls the baseline must be lowered too, so a
 * removed use cannot quietly come back:
 *
 *   VERCEL_RATCHET_WRITE=1 npx vitest run tests/unit/vercel-only-ratchet.test.ts
 *
 * rewrites the baseline, and refuses while any count is above it. Comments are stripped before
 * matching, so a comment that NAMES a header is not a use of it (tests-that-are-not-guards.md).
 *
 * vercel.json must carry no crons: they live in the boxes' crontabs since #1447.
 */
import { execFileSync } from 'child_process';
import { readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { describe, it, expect } from 'vitest';

const ROOT = path.resolve(__dirname, '../..');
const BASELINE_PATH = path.join(__dirname, 'vercel-only-baseline.json');
/** App code: what a web box builds and runs. */
const SCANNED = (f: string) =>
  (f.startsWith('src/') && /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(f) && !/\.d\.ts$/.test(f)) ||
  /^(next\.config|middleware|instrumentation|proxy)\.(ts|js|mjs|cjs|mts)$/.test(f);

// This file is under tests/, which is not scanned, so its own examples do not count.
const PATTERNS: RegExp[] = [
  /\bx-vercel-[a-z0-9-]+/gi, // request/response headers
  /\b(?:[A-Z0-9]+_)*VERCEL(?:_[A-Z0-9]+)+\b/g, // VERCEL_URL, VERCEL_OIDC_TOKEN, NEXT_PUBLIC_VERCEL_ENV, ...
  /(?<![\w$])VERCEL(?![\w$])/g, // process.env.VERCEL, env?.['VERCEL'], const { VERCEL } = process.env
  /@vercel\/[a-z0-9-]+/g, // runtime helpers: imports, Symbol.for('@vercel/request-context')
];

/**
 * Code with comments removed. String-aware, so a `//` or `/*` inside a string or template literal is
 * kept (a URL, a glob). `'` and `"` strings end at a newline, so a stray apostrophe (JSX text, a regex
 * class) can mislead it for the rest of that line only. Approximate, on purpose.
 */
export function stripComments(src: string): string {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1];
    if (c === '/' && next === '/') {
      while (i < src.length && src[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 2;
      out += ' ';
    } else if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c && !(c !== '`' && src[j] === '\n')) j += src[j] === '\\' ? 2 : 1;
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === '\\') {
      out += src.slice(i, i + 2);
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** Token -> count for one file's text, read from code only. */
export function vercelOnlyUses(text: string): Record<string, number> {
  const code = stripComments(text);
  const out: Record<string, number> = {};
  for (const re of PATTERNS) {
    for (const m of code.matchAll(re)) {
      let token = m[0];
      if (/^x-vercel-/i.test(token)) token = token.toLowerCase();
      out[token] = (out[token] || 0) + 1;
    }
  }
  return out;
}

/** What to use instead, for the failure message. */
export function insteadOf(token: string): string {
  if (token.startsWith('x-vercel-ip-')) return 'clientCountry() / trustedClientIp() from src/lib/client-ip.ts (they read CF-IPCountry / CF-Connecting-IP on a box)';
  if (token === 'x-vercel-cache') return 'cf-cache-status: every reader request crosses Cloudflare, boxes included';
  if (token === 'x-vercel-oidc-token' || token === 'VERCEL_OIDC_TOKEN' || token === '@vercel/oidc' || token === '@vercel/request-context')
    return 'gatewayToken() from src/lib/search/question-search.ts (a box has no OIDC token; it uses AI_GATEWAY_API_KEY)';
  if (token === 'VERCEL_URL') return "NEXT_PUBLIC_URL with 'https://sourcelibrary.org' as its fallback (every box sets it: infrastructure/web-box/make-env.mjs), or src/lib/public-origin.ts for a redirect";
  if (token === 'VERCEL_GIT_COMMIT_SHA') return 'codeVersion() from src/lib/write-provenance.ts';
  if (token === 'VERCEL_REGION') return 'host() from src/lib/write-provenance.ts';
  if (token === 'VERCEL_AUTOMATION_BYPASS_SECRET' || token === 'x-vercel-protection-bypass')
    return 'selfCallHeaders() from src/lib/self-call.ts, the one place that knows about Deployment Protection';
  if (token === 'VERCEL_ENV' || token === 'VERCEL') return 'a setting of our own, set on Vercel and on every box alike (NODE_ENV says production on both)';
  if (token.startsWith('@vercel/')) return 'plain Node / Next.js: a box runs `next start`, where Vercel runtime helpers do nothing (files: storagePut() in src/lib/storage.ts)';
  return 'something that exists on a web box too (infrastructure/web-box/README.md)';
}

type Uses = Record<string, Record<string, number>>;

export function compare(baseline: Uses, current: Uses): { rises: string[]; falls: string[] } {
  const rises: string[] = [];
  const falls: string[] = [];
  for (const [file, tokens] of Object.entries(current)) {
    for (const [token, n] of Object.entries(tokens)) {
      const was = baseline[file]?.[token] || 0;
      if (n > was) rises.push(`${file}: ${token} ${was} -> ${n}. Use ${insteadOf(token)}.`);
    }
  }
  for (const [file, tokens] of Object.entries(baseline)) {
    for (const [token, was] of Object.entries(tokens)) {
      const n = current[file]?.[token] || 0;
      if (n < was) falls.push(`${file}: ${token} ${was} -> ${n}`);
    }
  }
  return { rises, falls };
}

function scanTree(): Uses {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n')
    .filter(SCANNED)
    .sort();
  const uses: Uses = {};
  for (const f of files) {
    let text: string;
    try { text = readFileSync(path.join(ROOT, f), 'utf8'); } catch { continue; }
    const found = vercelOnlyUses(text);
    if (Object.keys(found).length) uses[f] = Object.fromEntries(Object.entries(found).sort(([a], [b]) => a.localeCompare(b)));
  }
  return uses;
}

describe('vercelOnlyUses', () => {
  it('counts a VERCEL_URL read in a new file, and says what to use instead', () => {
    const current = { 'src/lib/new.ts': vercelOnlyUses('const u = `https://${process.env.VERCEL_URL}/api`;') };
    const { rises } = compare({}, current);
    expect(rises).toHaveLength(1);
    expect(rises[0]).toContain('VERCEL_URL 0 -> 1');
    expect(rises[0]).toContain('NEXT_PUBLIC_URL');
  });
  it('catches the other idioms: bracket access, destructuring, bare VERCEL', () => {
    expect(vercelOnlyUses("const e = process.env['VERCEL_ENV'];")).toEqual({ VERCEL_ENV: 1 });
    expect(vercelOnlyUses('const { VERCEL_REGION: r } = process.env;')).toEqual({ VERCEL_REGION: 1 });
    expect(vercelOnlyUses("if (process.env.VERCEL) x(); if (env['VERCEL'] === '1') y();")).toEqual({ VERCEL: 2 });
    expect(vercelOnlyUses("const { VERCEL } = process.env; process.env?.['VERCEL'];")).toEqual({ VERCEL: 2 });
    expect(vercelOnlyUses('const e = process.env.NEXT_PUBLIC_VERCEL_ENV;')).toEqual({ NEXT_PUBLIC_VERCEL_ENV: 1 });
  });
  it('a // or /* inside a string does not hide the code after it', () => {
    expect(vercelOnlyUses("const p = 'a//b' + process.env.VERCEL_URL;")).toEqual({ VERCEL_URL: 1 });
    expect(vercelOnlyUses('const u = `a ${x}//${process.env.VERCEL_URL}`;')).toEqual({ VERCEL_URL: 1 });
    expect(vercelOnlyUses("const g = 'src/*'; const u = process.env.VERCEL_URL; const h = '*/';")).toEqual({ VERCEL_URL: 1 });
    expect(vercelOnlyUses("const r = /https?:\\/\\//; const u = process.env.VERCEL_URL;")).toEqual({ VERCEL_URL: 1 });
  });
  it('counts a header in a string, case-folded, and a runtime helper import', () => {
    expect(vercelOnlyUses("h.get('X-Vercel-IP-Country'); h.get('x-vercel-ip-country')")).toEqual({ 'x-vercel-ip-country': 2 });
    expect(vercelOnlyUses("import { getOidcToken } from '@vercel/oidc';")).toEqual({ '@vercel/oidc': 1 });
  });
  it('does not count a comment that names one, nor a vercel.app URL', () => {
    expect(vercelOnlyUses('// reads x-vercel-ip-country\n/* VERCEL_URL */ const a = "https://x.vercel.app/";')).toEqual({});
  });
  it('a rise in a file already on the baseline fails; a fall is reported separately', () => {
    const baseline = { 'src/a.ts': { VERCEL_URL: 2 } };
    expect(compare(baseline, { 'src/a.ts': { VERCEL_URL: 3 } }).rises).toHaveLength(1);
    expect(compare(baseline, { 'src/a.ts': { VERCEL_URL: 1 } })).toEqual({ rises: [], falls: ['src/a.ts: VERCEL_URL 2 -> 1'] });
  });
});

describe('app code', () => {
  it('adds no new use of a Vercel-only header, variable or runtime helper', () => {
    const current = scanTree();
    const baseline: Uses = JSON.parse(readFileSync(BASELINE_PATH, 'utf8')).uses;
    const { rises, falls } = compare(baseline, current);
    if (process.env.VERCEL_RATCHET_WRITE === '1' && rises.length === 0) {
      const doc = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
      doc.uses = current;
      writeFileSync(BASELINE_PATH, `${JSON.stringify(doc, null, 2)}\n`);
      return;
    }
    expect(rises, 'new code leans on something only Vercel has; a web box does not have it (#1559)').toEqual([]);
    expect(
      falls,
      'a use was removed: lower the baseline so it cannot come back — VERCEL_RATCHET_WRITE=1 npx vitest run tests/unit/vercel-only-ratchet.test.ts',
    ).toEqual([]);
  });

  it('vercel.json schedules no crons (they live in the boxes\' crontabs, #1447)', () => {
    const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
    expect(
      vercel.crons ?? [],
      'add the line to infrastructure/<box>-crontab with scripts/workers/run-cron-route.mjs instead',
    ).toEqual([]);
  });
});
