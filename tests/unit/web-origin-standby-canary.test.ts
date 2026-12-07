/**
 * The standby canary of the stop detector (#1601): one request a run to Vercel through the front door,
 * its own level, state and page. scripts/audit/web-origin-fallbacks.mjs, "The standby canary".
 */
import { describe, expect, it, vi } from 'vitest';
import {
  STANDBY_COOKIE,
  STANDBY_GRACE_MIN,
  STANDBY_UNKNOWN_RUNS,
  deploymentCommit,
  deploymentIdOf,
  exitCode,
  judgeStandby,
  measureStandby,
  nextReleaseHead,
  nextStandby,
  releaseHead,
  standbyPageFor,
  standbyProbe,
} from '../../scripts/audit/web-origin-fallbacks.mjs';
import { decide } from '../../workers/web-origin/src/index';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const DPL = 'dpl_42DFpLE6bkf9BkyADChKCEkYx9NX';
const PASS = 'f'.repeat(64);
const PAGE = `<html><script src="/_next/static/chunks/x.js?dpl=${DPL}"></script><link href="/_next/static/css/y.css?dpl=${DPL}"></html>`;
const NOW_S = 1_800_000_000;

/** A fetch that answers the /book id with a 301 to its slug, then the slug with `final`. */
function frontDoor(final: () => Response) {
  return vi.fn(async (url: string | URL) => {
    const u = String(url);
    if (u.includes('/book/6952dac677f38f6761bc683a')) {
      return new Response('', { status: 301, headers: { location: 'https://sourcelibrary.org/book/fludd-slug' } });
    }
    return final();
  });
}
const vercelPage = (headers: Record<string, string> = {}) => () =>
  new Response(PAGE, { status: 200, headers: { 'x-vercel-id': 'fra1::fra1::abc', ...headers } });
const okProbe = { ran: true, answered: true, challenged: false, status: 200, deployment: DPL, detail: 'Vercel 200, operator pass sent' };

describe('the request shape stays on Vercel without any Worker change (#1601)', () => {
  it('decide() sends a /book page with the standby cookie to Vercel as `session`, even where everyone else goes to a box', () => {
    const env = {
      BOX_BINDINGS: 'BOX_BOX1=https://box1.sourcelibrary.org', BOX_BOX1: { fetch: async () => new Response('') },
      BOX_SECRET: 's', STAFF_TOKEN: 'staff', PERCENT: '100', BOT_PERCENT: '100',
    } as never;
    const req = (cookie: string) => new Request('https://sourcelibrary.org/book/fludd-slug?sl_standby=1', { headers: { cookie, 'user-agent': 'Mozilla/5.0 (sl web-origin standby canary)' } });
    // The control: without the cookie this request goes to a box (PERCENT 100, staff or bucket).
    expect(decide(req('a=b'), env, 0)).toMatchObject({ target: 'box' });
    expect(decide(req('sl_box_staff=staff'), env, 0)).toMatchObject({ target: 'box', reason: 'staff' });
    expect(decide(req(STANDBY_COOKIE), env, 0)).toMatchObject({ target: 'vercel', reason: 'session' });
    expect(decide(req(`sl_box_staff=staff; ${STANDBY_COOKIE}`), env, 0)).toMatchObject({ target: 'vercel', reason: 'session' });
  });
});

describe('standbyProbe()', () => {
  it('Vercel answers: 200, no X-SL-Origin, x-vercel-id; follows the slug once and reads the deployment', async () => {
    const f = frontDoor(vercelPage());
    const r = await standbyProbe({ fetchImpl: f as never, env: { SL_EDGE_OPERATOR_PASS: PASS } as never, now: 7 });
    expect(r).toMatchObject({ ran: true, answered: true, challenged: false, status: 200, deployment: DPL });
    expect(r.detail).toBe("Vercel 200 (after a 301 to the book's slug), operator pass sent");
    expect(f).toHaveBeenCalledTimes(2);
    const [, init] = f.mock.calls[0] as unknown as [string, { headers: Record<string, string> }];
    expect(init.headers.cookie).toBe(STANDBY_COOKIE);
    expect(init.headers['x-sl-operator-pass']).toBe(PASS);
    expect(String(f.mock.calls[1][0])).toBe('https://sourcelibrary.org/book/fludd-slug?sl_canary=7');
  });

  it('a box answered instead: not answered, and the line says so', async () => {
    const r = await standbyProbe({ fetchImpl: frontDoor(vercelPage({ 'x-sl-origin': 'box' })) as never, env: {} as never });
    expect(r.answered).toBe(false);
    expect(r.detail).toMatch(/a box answered \(X-SL-Origin: box\)/);
  });

  it('a 5xx, or a 200 without x-vercel-id, is not Vercel answering', async () => {
    const five = await standbyProbe({ fetchImpl: frontDoor(() => new Response('', { status: 503, headers: { 'x-vercel-id': 'x' } })) as never, env: {} as never });
    expect(five).toMatchObject({ answered: false, status: 503 });
    const anon = await standbyProbe({ fetchImpl: frontDoor(() => new Response(PAGE, { status: 200 })) as never, env: {} as never });
    expect(anon.answered).toBe(false);
    expect(anon.detail).toMatch(/no x-vercel-id/);
  });

  it('challenged at the edge: challenged, never answered, and the pass never appears in the line', async () => {
    const f = vi.fn(async () => new Response(`blocked ${PASS}`, { status: 403, headers: { 'cf-mitigated': 'challenge' } }));
    const r = await standbyProbe({ fetchImpl: f as never, env: { SL_EDGE_OPERATOR_PASS: PASS } as never });
    expect(r).toMatchObject({ challenged: true, answered: false });
    expect(r.detail).not.toContain(PASS);
  });

  it('a fetch that throws is not answered and does not throw', async () => {
    const r = await standbyProbe({ fetchImpl: vi.fn(async () => { throw new Error('timeout'); }) as never, env: {} as never });
    expect(r).toMatchObject({ ran: true, answered: false, challenged: false });
    expect(r.detail).toMatch(/could not fetch: timeout/);
  });
});

describe('deploymentIdOf()', () => {
  it('reads the most frequent dpl=, HTML-escaped or not; null without one', () => {
    expect(deploymentIdOf(PAGE)).toBe(DPL);
    expect(deploymentIdOf(`<a href="/x.js?v=1&amp;dpl=dpl_Other1">${PAGE}`)).toBe(DPL);
    expect(deploymentIdOf('<html></html>')).toBeNull();
  });
});

describe('judgeStandby(): the cases #1601 lists', () => {
  const head = (sha: string, minAgo: number) => ({ sha, since: NOW_S - minAgo * 60 });

  it('Vercel answers and matches release: ok', () => {
    const j = judgeStandby({ probe: okProbe, served: A, head: head(A, 300), nowS: NOW_S });
    expect(j).toMatchObject({ observed: 'ok' });
    expect(j.detail).toMatch(/on aaaaaaaa = release$/);
  });

  it('an older commit inside the grace: ok, a release building', () => {
    const j = judgeStandby({ probe: okProbe, served: B, head: head(A, STANDBY_GRACE_MIN - 1), nowS: NOW_S });
    expect(j.observed).toBe('ok');
    expect(j.detail).toMatch(/a release building/);
  });

  it('an older commit outside the grace: fail at once (hard), naming both commits', () => {
    const j = judgeStandby({ probe: okProbe, served: B, head: head(A, STANDBY_GRACE_MIN + 1), nowS: NOW_S });
    expect(j).toMatchObject({ observed: 'fail', why: 'release', hard: true });
    expect(j.detail).toMatch(/on bbbbbbbb; release has been aaaaaaaa for 21 min/);
  });

  it('already firing on release: a release that moves again does not restart the grace', () => {
    const j = judgeStandby({ probe: okProbe, served: B, head: head(A, 1), nowS: NOW_S, firing: true });
    expect(j.observed).toBe('fail');
  });

  it('a box answered instead: fail (answer), not hard', () => {
    const j = judgeStandby({ probe: { ...okProbe, answered: false, detail: 'Vercel 200, a box answered (X-SL-Origin: box)' }, nowS: NOW_S });
    expect(j).toMatchObject({ observed: 'fail', why: 'answer', hard: false });
  });

  it('challenged: unknown, never fail', () => {
    const j = judgeStandby({ probe: { ...okProbe, answered: false, challenged: true }, nowS: NOW_S });
    expect(j).toMatchObject({ observed: 'unknown', why: 'challenged' });
  });

  it('the commit cannot be read (no dpl=, the API refused) or release is unreadable: unknown', () => {
    expect(judgeStandby({ probe: { ...okProbe, deployment: null }, nowS: NOW_S }).observed).toBe('unknown');
    expect(judgeStandby({ probe: okProbe, servedError: 'HTTP 403', head: head(A, 1), nowS: NOW_S }).detail).toMatch(/commit unreadable: HTTP 403/);
    expect(judgeStandby({ probe: okProbe, served: A, headError: 'ls-remote failed', nowS: NOW_S }).observed).toBe('unknown');
  });
});

describe('nextStandby(): one page per change of state', () => {
  const fail = { observed: 'fail', why: 'answer', hard: false, detail: 'x' };
  const hardFail = { observed: 'fail', why: 'release', hard: true, detail: 'x' };
  const ok = { observed: 'ok', why: '', hard: false, detail: 'x' };
  const unknown = { observed: 'unknown', why: 'challenged', hard: false, detail: 'x' };

  it('a failed answer is announced on the third run in a row, the all-clear on the third good one', () => {
    let s: Record<string, unknown> = { level: 'ok' };
    const levels = [fail, fail, fail, ok, ok, ok].map((j) => (s = nextStandby(s, j)).level);
    expect(levels).toEqual(['ok', 'ok', 'fail', 'fail', 'fail', 'ok']);
  });

  it('a release past the grace is announced at once', () => {
    expect(nextStandby({ level: 'ok' }, hardFail)).toMatchObject({ level: 'fail', why: 'release' });
  });

  it('unknown after three unreadable runs; the last level stands until then', () => {
    let s: Record<string, unknown> = { level: 'ok' };
    const levels = Array.from({ length: STANDBY_UNKNOWN_RUNS }, () => (s = nextStandby(s, unknown)).level);
    expect(levels).toEqual(['ok', 'ok', 'unknown']);
    expect(nextStandby(s, ok).level).toBe('ok');
    expect(nextStandby({ level: 'fail', why: 'answer' }, unknown).level).toBe('fail');
  });

  it('a forced test is a fail', () => {
    expect(nextStandby({ level: 'ok' }, ok, { test: true })).toMatchObject({ level: 'fail', why: 'test' });
  });
});

describe('standbyPageFor(): its own titles, never confused with a box page', () => {
  it('pages only on a change, every title starts "web-origin standby:"', () => {
    expect(standbyPageFor('ok', 'ok', { detail: 'x' })).toBeNull();
    const pages = [
      standbyPageFor('ok', 'fail', { why: 'answer', detail: 'Vercel 503' }),
      standbyPageFor('ok', 'fail', { why: 'release', detail: 'on bbbbbbbb' }),
      standbyPageFor('ok', 'unknown', { why: 'challenged', detail: 'challenged' }),
      standbyPageFor('fail', 'ok', { detail: 'ok' }),
      standbyPageFor('unknown', 'ok', { detail: 'ok' }),
    ];
    for (const p of pages) expect(p!.title).toMatch(/^web-origin standby: /);
    expect(pages[0]!.priority).toBe('high');
    expect(pages[1]!.title).toMatch(/another release/);
    expect(pages[0]!.body).toMatch(/README\.md, "The standby canary"/);
  });

  it('a forced test pages with a title starting TEST, even when the level was fail already', () => {
    const p = standbyPageFor('fail', 'fail', { why: 'test', detail: 'Vercel 200' }, { test: true })!;
    expect(p.title).toMatch(/^TEST web-origin standby: /);
    expect(p.body).toMatch(/forced test/);
  });
});

describe('measureStandby(), the commit and the release head', () => {
  const env = { VERCEL_API_TOKEN: 'tok', SL_EDGE_OPERATOR_PASS: PASS } as never;
  const withApi = (sha: string, apiStatus = 200) =>
    vi.fn(async (url: string | URL, init?: { headers?: Record<string, string> }) => {
      const u = String(url);
      if (u.startsWith('https://api.vercel.com/')) {
        expect(init?.headers?.Authorization).toBe('Bearer tok');
        expect(u).toContain(`/v13/deployments/${DPL}`);
        return new Response(JSON.stringify({ meta: { githubCommitSha: sha } }), { status: apiStatus });
      }
      return frontDoor(vercelPage())(u);
    });
  const run = (sha: string) => (() => `${sha}\trefs/heads/release\n`) as never;

  it('ok when the deployment that answered is release, and the head is first seen now', async () => {
    const r = await measureStandby({ state: {}, nowS: NOW_S, fetchImpl: withApi(A) as never, env, run: run(A) });
    expect(r.judged.observed).toBe('ok');
    expect(r.head).toEqual({ sha: A, since: NOW_S });
  });

  it('a release first seen 25 min ago that Vercel has not taken fails; the API refusing is unknown', async () => {
    const state = { head: { sha: A, since: NOW_S - 25 * 60 } };
    expect((await measureStandby({ state, nowS: NOW_S, fetchImpl: withApi(B) as never, env, run: run(A) })).judged.observed).toBe('fail');
    expect((await measureStandby({ state, nowS: NOW_S, fetchImpl: withApi(B, 403) as never, env, run: run(A) })).judged.observed).toBe('unknown');
  });

  it('deploymentCommit() needs a token; releaseHead() refuses output with no commit', async () => {
    await expect(deploymentCommit(DPL, { env: {} as never })).rejects.toThrow(/VERCEL_API_TOKEN/);
    expect(() => releaseHead({ run: (() => '') as never })).toThrow(/no commit/);
    expect(releaseHead({ run: run(B) })).toBe(B);
  });

  it('nextReleaseHead() keeps the first-seen time while release stays put', () => {
    const h = nextReleaseHead(null, A, 10);
    expect(nextReleaseHead(h, A, 20)).toBe(h);
    expect(nextReleaseHead(h, B, 30)).toEqual({ sha: B, since: 30 });
    expect(nextReleaseHead(h, null, 30)).toBe(h);
  });
});

describe('exitCode(): the standby is part of the exit', () => {
  it('fail wins, then could-not-measure, then 0', () => {
    expect(exitCode('ok', 'ok')).toBe(0);
    expect(exitCode('ok', 'fail')).toBe(1);
    expect(exitCode('ok', 'unknown')).toBe(2);
    expect(exitCode('unknown', 'fail')).toBe(1);
    expect(exitCode('canary', 'ok')).toBe(1);
    expect(exitCode('idle', 'ok')).toBe(0);
  });
});
