/**
 * The flag-only lease rules for always-on servers (scripts/lib/infra-lease.mjs, #5736). Why: ~€298/month
 * of Hetzner servers sat idle for 20 days after their job moved to leased GPUs, and nothing watched them.
 * The Hetzner server fixture follows the shape of the Hetzner Cloud API's GET /servers response (no
 * token on the box yet to copy a live one); the Scaleway prices are the ones the live dry run read.
 */
import { describe, it, expect } from 'vitest';
import { spawnSync, spawn } from 'child_process';
import http from 'http';
import os from 'os';
import path from 'path';
import fs from 'fs';
import {
  leaseLabels, leaseVerdict, parseLeaseUntil, hetznerMonthlyEur, scalewayMonthlyEur, meanCpuPct, flagLine, standbyOwner,
  // @ts-expect-error — plain .mjs module without type declarations
} from '../../scripts/lib/infra-lease.mjs';
// @ts-expect-error — plain .mjs module without type declarations
import { rowForServer } from '../../scripts/lib/machines.mjs';

const now = new Date('2026-10-04T12:00:00Z');
const daysAgo = (d: number) => new Date(now.getTime() - d * 864e5);
const v = (labels: Record<string, string>, extra: Record<string, unknown> = {}) =>
  leaseVerdict({ labels, running: true, since: daysAgo(20), now, cpuPct: 0.4, ...extra });

describe('leaseVerdict — the rule table', () => {
  it('role=permanent is never flagged, even idle and unleased', () => {
    expect(v({ role: 'permanent' }).action).toBe('skip');
  });
  it('no lease label → flagged (the sl-reocr case: 20 days, no label)', () => {
    expect(v({})).toMatchObject({ action: 'flag', kind: 'no-lease' });
  });
  it('an owner alone is not a lease', () => {
    expect(v({ owner: '4523' })).toMatchObject({ action: 'flag', kind: 'no-lease' });
  });
  it('a stopped server with no lease is still flagged — a stopped Hetzner server bills', () => {
    expect(v({}, { running: false, cpuPct: null })).toMatchObject({ action: 'flag', kind: 'no-lease' });
  });
  it('expired lease → flagged with how long ago', () => {
    const r = v({ 'lease-until': '2026-10-01T00:00:00Z', owner: '4523' });
    expect(r).toMatchObject({ action: 'flag', kind: 'expired' });
    expect(r.reason).toMatch(/lease ended 4 d ago/);
  });
  it('unreadable lease → flagged, not trusted', () => {
    expect(v({ 'lease-until': 'next week' })).toMatchObject({ action: 'flag', kind: 'bad-lease' });
  });
  it('live lease but CPU < 5 % over 24 h → idle', () => {
    expect(v({ 'lease-until': '2026-10-31' }, { cpuPct: 2.1 })).toMatchObject({ action: 'flag', kind: 'idle' });
  });
  it('live lease and busy → ok', () => {
    expect(v({ 'lease-until': '2026-10-31' }, { cpuPct: 40 }).action).toBe('ok');
  });
  it('live lease, up less than 24 h → not judged idle yet', () => {
    expect(v({ 'lease-until': '2026-10-31' }, { since: new Date(now.getTime() - 3 * 3.6e6), cpuPct: 0 }).action).toBe('ok');
  });
  it('live lease, metrics unreadable → ok (an unknown CPU is not evidence of idleness)', () => {
    expect(v({ 'lease-until': '2026-10-31' }, { cpuPct: null }).action).toBe('ok');
  });
  it('live lease on a stopped server → ok (parked within its lease)', () => {
    expect(v({ 'lease-until': '2026-10-31' }, { running: false, cpuPct: null }).action).toBe('ok');
  });
  it('providers without metrics (Scaleway CPU) are judged on the lease only', () => {
    expect(v({ 'lease-until': '2026-10-31' }, { cpuPct: null, checkCpu: false }).action).toBe('ok');
    expect(v({}, { cpuPct: null, checkCpu: false })).toMatchObject({ action: 'flag', kind: 'no-lease' });
  });
});

describe('lease grammar', () => {
  it('Scaleway tags and Hetzner labels read the same', () => {
    expect(leaseLabels(['lease-until=2026-10-31', 'owner=5736', 'gpu'])).toEqual({ 'lease-until': '2026-10-31', owner: '5736' });
    expect(leaseLabels({ role: 'permanent' })).toEqual({ role: 'permanent' });
  });
  it('label-safe dates (Hetzner label values cannot hold ":")', () => {
    expect(parseLeaseUntil('2026-10-10')!.toISOString()).toBe('2026-10-10T23:59:59.000Z');
    expect(parseLeaseUntil('2026-10-10T18-30Z')!.toISOString()).toBe('2026-10-10T18:30:00.000Z');
    expect(parseLeaseUntil('2026-10-10T18:30:00Z')!.toISOString()).toBe('2026-10-10T18:30:00.000Z');
    expect(parseLeaseUntil('soon')).toBeUndefined();
  });
});

describe('cost and CPU', () => {
  const server = {
    datacenter: { location: { name: 'hel1' } },
    server_type: { name: 'cax41', cores: 16, prices: [
      { location: 'fsn1', price_monthly: { net: '31.0000', gross: '36.8900' } },
      { location: 'hel1', price_monthly: { net: '32.0000', gross: '38.0800' } },
    ] },
  };
  it('Hetzner €/month is the net list price at the server\'s own location', () => {
    expect(hetznerMonthlyEur(server)).toBe(32);
    expect(hetznerMonthlyEur({ server_type: { prices: [] } })).toBeNull();
  });
  it('Scaleway €/month from the product list', () => {
    expect(scalewayMonthlyEur({ monthly_price: 14.74, hourly_price: 0.0202 })).toBe(14.74);
    expect(scalewayMonthlyEur({ hourly_price: 0.01 })).toBe(7.3);
    expect(scalewayMonthlyEur(undefined)).toBeNull();
  });
  it('CPU is per-core summed by Hetzner, so it is divided by cores', () => {
    expect(meanCpuPct([[1, '1600'], [2, '0']], 16)).toBe(50);
    expect(meanCpuPct([], 16)).toBeNull();
  });
  it('a flag line carries the cost', () => {
    expect(flagLine({ name: 'sl-reocr-1', provider: 'hetzner', type: 'cax41', location: 'hel1', eur_month: 32, status: 'running', age_days: 20, cpu_24h: 0.3, owner: null, kind: 'no-lease', reason: 'x' }))
      .toContain('€32.00/month');
  });
});

describe('gpu-lease-watchdog --hetzner without a token', () => {
  it('fails loudly — an unreadable provider is not an empty one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infra-wd-'));
    const env = { ...process.env, GPU_WATCHDOG_STATE_DIR: dir } as NodeJS.ProcessEnv;
    delete env.HCLOUD_TOKEN;
    const r = spawnSync('node', ['scripts/maintenance/gpu-lease-watchdog.mjs', '--hetzner'], { env, encoding: 'utf8' });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/Hetzner NOT watched: HCLOUD_TOKEN is not set/);
    expect(r.stdout).toMatch(/would email: watchdog cannot read the Hetzner account/);
    expect(r.stdout).toMatch(/would push 1 flag/);
    expect(fs.existsSync(path.join(dir, 'heartbeat-hetzner'))).toBe(false);
  });
});

describe('standbys: a registry row with a lease date and an owner issue is judged on its lease, not CPU (v3#1161)', () => {
  const row = { lease: '2026-12-15', owner_issue: 'v3#346' };
  it('which rows are standbys', () => {
    expect(standbyOwner(row)).toBe('v3#346');
    expect(standbyOwner({ lease: 'permanent', owner_issue: 'v3#346' })).toBeNull();
    // cloudlayer: earthlove's box, its owner is a project, not an issue → keeps the CPU rule
    expect(standbyOwner({ lease: '2026-12-31', owner_issue: 'earthlove' })).toBeNull();
    expect(standbyOwner({ lease: '2026-12-31', owner_issue: 'earthlove#355' })).toBe('earthlove#355');
    expect(standbyOwner({ lease: '2026-12-31', owner_issue: null })).toBeNull();
    expect(standbyOwner(null)).toBeNull();
  });
  it('lease 10 days out → one lease-ending flag naming the date and the owner', () => {
    const r = v({ 'lease-until': '2026-10-14' }, { cpuPct: 0.3, standbyFor: 'v3#346' });
    expect(r).toMatchObject({ action: 'flag', kind: 'lease-ending' });
    expect(r.reason).toBe('lease ends 2026-10-14 (10 d left), owner v3#346: renew or delete');
  });
  it('lease exactly 14 days out is flagged; 15 days out is not', () => {
    expect(v({ 'lease-until': '2026-10-18T12:00:00Z' }, { standbyFor: 'v3#346' }).kind).toBe('lease-ending');
    expect(v({ 'lease-until': '2026-10-19T12:00:00Z' }, { standbyFor: 'v3#346' }).action).toBe('ok');
  });
  it('a standby at 0.3 % CPU with 66 days left is ok; the same server with no owner issue is idle', () => {
    expect(v({ 'lease-until': '2026-12-09' }, { cpuPct: 0.3, standbyFor: 'v3#632' }).action).toBe('ok');
    expect(v({ 'lease-until': '2026-12-09' }, { cpuPct: 0.3 })).toMatchObject({ action: 'flag', kind: 'idle' });
  });
  it('a standby keeps the other rules: expired, unreadable, no lease label, role=permanent', () => {
    expect(v({ 'lease-until': '2026-10-01' }, { standbyFor: 'v3#346' }).kind).toBe('expired');
    expect(v({ 'lease-until': 'soon' }, { standbyFor: 'v3#346' }).kind).toBe('bad-lease');
    expect(v({}, { standbyFor: 'v3#346' }).kind).toBe('no-lease');
    expect(v({ role: 'permanent' }, { standbyFor: 'v3#346' }).action).toBe('skip');
  });

  // The seven flags of 2026-11-26 13:25Z (ops_reports work-board:infra-hetzner) and the provider lease labels of
  // machines:truth 06:05Z, with the registry rows as they stand after #1161. Captured from Mongo, not written.
  const NOW_1126 = new Date('2026-11-26T13:25:01Z');
  const REG_1126 = { machines: [
    { name: 'sl-web-1', provider: 'hetzner-cloud', provider_name: 'sl-web-1', provider_id: '175011361', lease: '2026-12-15', owner_issue: 'v3#346' },
    { name: 'sl-web-2', provider: 'hetzner-cloud', provider_name: 'sl-web-2', provider_id: '176962665', lease: 'permanent', owner_issue: 'v3#346' },
    { name: 'sl-web-3', provider: 'hetzner-cloud', provider_name: 'sl-web-3', provider_id: '177040637', lease: 'permanent', owner_issue: 'v3#346' },
    { name: 'sl-web-4', provider: 'hetzner-cloud', provider_name: 'sl-web-4', provider_id: '177046092', lease: '2027-01-15', owner_issue: 'v3#346' },
    { name: 'sl-pg-1', provider: 'hetzner-cloud', provider_name: 'sl-pg-1', provider_id: '177107610', lease: '2027-01-31', owner_issue: 'v3#632' },
    { name: 'sl-pg-2', provider: 'hetzner-cloud', provider_name: 'sl-pg-2', provider_id: '177141775', lease: '2027-01-15', owner_issue: 'v3#632' },
    { name: 'small-web-1', provider: 'hetzner-cloud', provider_name: 'small-web-1', provider_id: '177281806', lease: '2027-02-28', owner_issue: 'v3#774' },
  ] };
  const SEVEN = [
    { id: '177107610', name: 'sl-pg-1', lease: '2027-01-31', cpu: 3.06, days: 4 },
    { id: '175011361', name: 'sl-web-1', lease: '2026-12-15', cpu: 0.32, days: 18 },
    { id: '176962665', name: 'sl-web-2', lease: null, cpu: 0.48, days: 5 },
    { id: '177040637', name: 'sl-web-3', lease: null, cpu: 0.46, days: 5 },
    { id: '177046092', name: 'sl-web-4', lease: '2027-01-15', cpu: 3.30, days: 5 },
    { id: '177141775', name: 'sl-pg-2', lease: '2027-01-15', cpu: 0.20, days: 4 },
    { id: '177281806', name: 'small-web-1', lease: '2027-02-28', cpu: 0.66, days: 3 },
  ];
  const replay = (labelsFor: (s: (typeof SEVEN)[number]) => Record<string, string>) => SEVEN.map((s) => {
    const r = leaseVerdict({ labels: labelsFor(s), running: true, since: new Date(NOW_1126.getTime() - s.days * 864e5), now: NOW_1126, cpuPct: s.cpu, standbyFor: standbyOwner(rowForServer(REG_1126, 'hetzner-cloud', s)) });
    return `${s.name}:${r.action}${r.kind ? `:${r.kind}` : ''}`;
  });
  it('replaying 2026-11-26: none of the seven is flagged for CPU; sl-web-2/3 stay no-lease until the provider label is set', () => {
    expect(replay((s) => (s.lease ? { 'lease-until': s.lease } : {}))).toEqual([
      'sl-pg-1:ok', 'sl-web-1:ok', 'sl-web-2:flag:no-lease', 'sl-web-3:flag:no-lease', 'sl-web-4:ok', 'sl-pg-2:ok', 'small-web-1:ok',
    ]);
    expect(replay((s) => (s.lease ? { 'lease-until': s.lease } : { role: 'permanent' })).filter((x) => x.includes('flag'))).toEqual([]);
  });
  it('the same replay without the registry (the rule before #1161) flags the five leased ones idle: the negative control', () => {
    const before = SEVEN.map((s) => leaseVerdict({ labels: s.lease ? { 'lease-until': s.lease } : {}, running: true, since: new Date(NOW_1126.getTime() - s.days * 864e5), now: NOW_1126, cpuPct: s.cpu }).kind);
    expect(before).toEqual(['idle', 'idle', 'no-lease', 'no-lease', 'idle', 'idle', 'idle']);
  });
});

describe('gpu-lease-watchdog --hetzner against a fixture account (dry run)', () => {
  const day = 864e5;
  const iso = (ms: number) => new Date(Date.now() + ms).toISOString();
  const server = (id: string, name: string, labels: Record<string, string>) => ({
    id: Number(id), name, status: 'running', created: iso(-20 * day), labels,
    server_type: { name: 'cax41', cores: 16, prices: [{ location: 'hel1', price_monthly: { net: '48.4900' } }] },
    datacenter: { location: { name: 'hel1' } },
  });
  // Real ids, so the registry names them; one id no row has, so the CPU rule still has a server to judge.
  const servers = [
    server('177046092', 'sl-web-4', { 'lease-until': iso(10 * day).slice(0, 10), owner: '346' }),
    server('177107610', 'sl-pg-1', { 'lease-until': iso(66 * day).slice(0, 10), owner: '632' }),
    server('176962665', 'sl-web-2', { role: 'permanent', owner: '346' }),
    server('999000111', 'scratch-unregistered', { 'lease-until': iso(30 * day).slice(0, 10) }),
  ];
  it('prints one lease line for the standby 10 days out, no idle line for a standby, and keeps the CPU rule for the rest', async () => {
    const srv = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url!.startsWith('/servers?')) return res.end(JSON.stringify({ servers, meta: { pagination: { next_page: null } } }));
      // 1 % of one core summed over 16 cores: idle by any reading
      if (/^\/servers\/\d+\/metrics/.test(req.url!)) return res.end(JSON.stringify({ metrics: { time_series: { cpu: { values: [[1, '16'], [2, '16']] } } } }));
      res.statusCode = 404; res.end('{}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const port = (srv.address() as { port: number }).port;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infra-wd-'));
    const env = { ...process.env, GPU_WATCHDOG_STATE_DIR: dir, HCLOUD_TOKEN: 'fixture', HCLOUD_API_URL: `http://127.0.0.1:${port}` } as NodeJS.ProcessEnv;
    delete env.RESEND_API_KEY;
    const out = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
      const p = spawn('node', ['scripts/maintenance/gpu-lease-watchdog.mjs', '--hetzner'], { env });
      let stdout = '';
      p.stdout.on('data', (d) => { stdout += d; });
      p.on('close', (code) => resolve({ code, stdout }));
    });
    srv.close();
    expect(out.code).toBe(0);
    const lines = out.stdout.split('\n');
    const leaseLines = lines.filter((l) => /LEASE-ENDING/.test(l));
    expect(leaseLines).toHaveLength(1);
    expect(leaseLines[0]).toMatch(new RegExp(`sl-web-4 .*lease ends ${iso(10 * day).slice(0, 10)} \\(\\d+(\\.\\d)? (h|d) left\\), owner v3#346: renew or delete`));
    expect(lines.find((l) => /sl-pg-1/.test(l))).toMatch(/^\s+ok\s+sl-pg-1 .*standby for v3#632/);
    expect(lines.find((l) => /sl-web-2/.test(l))).toMatch(/^\s+skip/);
    expect(lines.find((l) => /scratch-unregistered/.test(l))).toMatch(/^\s+IDLE\s/);
    expect(out.stdout).toMatch(/would email: 2 Hetzner server\(s\) flagged/);
  }, 30_000);
});
