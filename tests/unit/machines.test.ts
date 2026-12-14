/**
 * The machine registry (v3 #630): infrastructure/machines.json, the truth check against the providers, heartbeats,
 * the table, cost by project, the GPU use summary, and the brief / page / board that read them.
 *
 * The truth check is proved both ways with PLANTED data, never by creating or deleting a machine: a provider list
 * with a server no row names must raise the alarm, and so must a row whose server the provider no longer lists.
 * Provider shapes are trimmed from the live Hetzner Cloud / Scaleway / RunPod reads of 2026-11-20.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
// @ts-expect-error — scripts-side module, no types
import { loadRegistry, validateRegistry, canonicalName, findMachine, truthCheck, truthAlarm, parseProbe, heartbeatDoc, machineRows, costByProject, costLine, boardLines, formatMachines } from '../../scripts/lib/machines.mjs';
// @ts-expect-error — scripts-side module, no types
import { parseSamples, windowSummary, gpuSummary, projectOf } from '../../scripts/lib/gpu-use.mjs';
// @ts-expect-error — scripts-side module, no types
import { machineBrokeItems, machineCostText } from '../../scripts/maintenance/situation.mjs';
// @ts-expect-error — scripts-side module, no types
import { CRON_ROWS, CRONTAB_SNAPSHOTS } from '../../scripts/lib/lanes.mjs';
import { machinesBoard } from '../../src/lib/machines-board';
import { fineLines } from '../../src/lib/morning-brief';

const ROOT = path.resolve(__dirname, '../..');
const reg = loadRegistry();
const NOW = Date.parse('2026-11-20T15:00:00Z');
const iso = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString();

type Srv = { id: string; name: string; status: string; lease?: string | null; role?: string | null };
/** What the providers listed on 2026-11-20, built from the registry itself, so it matches by construction. */
function liveObserved() {
  const by: Record<string, Srv[]> = { 'hetzner-cloud': [], 'hetzner-storage-box': [], scaleway: [], runpod: [] };
  for (const m of reg.machines) {
    if (!by[m.provider]) continue;
    by[m.provider].push({ id: m.provider_id, name: m.provider_name, status: 'running', lease: m.lease === 'permanent' ? null : m.lease });
  }
  return {
    'hetzner-cloud': { readable: true, servers: by['hetzner-cloud'] },
    'hetzner-storage-box': { readable: true, servers: by['hetzner-storage-box'] },
    scaleway: { readable: true, servers: by.scaleway },
    runpod: { readable: true, servers: [] },
    'hetzner-robot': { readable: false, error: 'no Robot credential' },
  };
}

describe('the registry file', () => {
  it('is valid and has no address, key or port in it (this repo is mirrored publicly)', () => {
    expect(validateRegistry(reg)).toBe(true);
    const raw = fs.readFileSync(path.join(ROOT, 'infrastructure/machines.json'), 'utf8');
    expect(raw).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(raw).not.toMatch(/ssh-(ed25519|rsa)|BEGIN [A-Z ]*KEY|:\d{2,5}\b(?!\d)/);
    expect(raw).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
  });
  it('names every machine on #630 and pays each to a project', () => {
    for (const n of ['main', 'gex45', 'cloudlayer', 'l7a', 'sl-db-1', 'sl-db-2', 'sl-db-3', 'sl-web-2', 'sl-web-3', 'sl-web-4', 'sl-pg-1']) expect(findMachine(reg, n)).toBeTruthy();
    for (const m of reg.machines) expect(['sourcelibrary', 'earthlove', 'makemode', 'small-sites']).toContain(m.project);
  });
  it('resolves every name a machine answers to, so a rename is one row', () => {
    expect(canonicalName(reg, 'hetzner')).toBe('main');
    expect(canonicalName(reg, 'clawdbot')).toBe('main');
    expect(canonicalName(reg, 'earthai-l7a')).toBe('l7a');
    expect(canonicalName(reg, 'gex45-1')).toBe('gex45');
    expect(canonicalName(reg, 'EARTHAI-LIVE')).toBe('cloudlayer');
    expect(canonicalName(reg, 'nobody')).toBe('nobody');
    const renamed = JSON.parse(JSON.stringify(reg));
    const row = renamed.machines.find((m: { name: string }) => m.name === 'gex45');
    row.aliases.push(row.name); row.name = 'sl-gpu-1';
    expect(canonicalName(renamed, 'gex45')).toBe('sl-gpu-1');
    expect(canonicalName(renamed, 'gex45-1')).toBe('sl-gpu-1');
  });
  it('refuses a name used by two machines, an unknown project, a bad lease', () => {
    const bad = (f: (r: { machines: Record<string, unknown>[] }) => void) => { const r = JSON.parse(JSON.stringify(reg)); f(r); return () => validateRegistry(r); };
    expect(bad((r) => { (r.machines[1].aliases as string[]).push('hetzner'); })).toThrow(/names both/);
    expect(bad((r) => { r.machines[0].project = 'acme'; })).toThrow(/project/);
    expect(bad((r) => { r.machines[0].lease = 'soon'; })).toThrow(/lease/);
  });
});

describe('the truth check (#630 step 2): fires both ways on planted rows', () => {
  it('passes when the providers list exactly the registry', () => {
    const t = truthCheck(reg, liveObserved());
    expect(t.ok).toBe(true);
    expect(t.unregistered).toEqual([]);
    expect(t.gone).toEqual([]);
    expect(t.unverifiable.map((u: { name: string }) => u.name)).toEqual(['gex45']);
    expect(truthAlarm(t)).toBeNull();
  });
  it('PLANTED unknown machine: a server the provider lists and no row names raises the alarm', () => {
    const o = liveObserved();
    o['hetzner-cloud'].servers.push({ id: '1', name: 'planted-unknown', status: 'running', lease: null });
    o.runpod.servers.push({ id: 'pod1', name: 'sl-5600-planted', status: 'running' });
    const t = truthCheck(reg, o);
    expect(t.ok).toBe(false);
    expect(t.unregistered.map((s: Srv) => s.name).sort()).toEqual(['planted-unknown', 'sl-5600-planted']);
    const a = truthAlarm(t);
    expect(a.priority).toBe('high');
    expect(a.message).toMatch(/planted-unknown \(hetzner-cloud, running\)/);
  });
  it('PLANTED missing machine: a registry row whose server is gone raises the alarm', () => {
    const planted = JSON.parse(JSON.stringify(reg));
    planted.machines.push({ ...planted.machines[4], name: 'planted-gone', provider_name: 'planted-gone', provider_id: '999', aliases: [] });
    const t = truthCheck(planted, liveObserved());
    expect(t.ok).toBe(false);
    expect(t.gone).toEqual([{ name: 'planted-gone', provider: 'hetzner-cloud', provider_name: 'planted-gone', provider_id: '999' }]);
    expect(truthAlarm(t).message).toMatch(/planted-gone/);
  });
  it('Storage Boxes (v2#5448): the masters box matches by id; a box no row names is unregistered; a missing one is gone', () => {
    expect(truthCheck(reg, liveObserved()).matched.map((m: { name: string }) => m.name)).toContain('sl-masters-1');
    const extra = liveObserved();
    extra['hetzner-storage-box'].servers.push({ id: '1', name: 'planted-box', status: 'active', lease: null });
    expect(truthCheck(reg, extra).unregistered).toEqual([{ provider: 'hetzner-storage-box', id: '1', name: 'planted-box', status: 'active' }]);
    const none = liveObserved();
    none['hetzner-storage-box'].servers = [];
    expect(truthCheck(reg, none).gone.map((g: { name: string }) => g.name)).toEqual(['sl-masters-1', 'sl-masters-2']);
  });
  it('an unreadable provider is "not checkable", never gone and never an alarm', () => {
    const o = liveObserved();
    (o as Record<string, unknown>).scaleway = { readable: false, error: 'Scaleway API: 401' };
    const t = truthCheck(reg, o);
    expect(t.ok).toBe(true);
    expect(t.unverifiable.map((u: { name: string }) => u.name)).toEqual(expect.arrayContaining(['mm-code', 'mm-forgejo', 'mm-workspace-pilot']));
  });
  it('a provider lease label that differs from the registry is a note, not an alarm', () => {
    const o = liveObserved();
    const s = o['hetzner-cloud'].servers.find((x: Srv) => x.name === 'sl-web-4')!;
    s.lease = '2026-12-01';
    const t = truthCheck(reg, o);
    expect(t.ok).toBe(true);
    expect(t.lease_mismatch).toEqual([{ name: 'sl-web-4', registry: '2027-01-15', provider: '2026-12-01' }]);
  });
  it('`lease: permanent` must be the provider\'s role=permanent label (v3#1161: sl-web-2/3 were not, and nothing said)', () => {
    const o = liveObserved();
    // What machines-check reads now: every Hetzner Cloud server's role label, role=permanent where the registry says permanent
    for (const s of o['hetzner-cloud'].servers) s.role = reg.machines.find((m: { provider_id: string }) => m.provider_id === s.id).lease === 'permanent' ? 'permanent' : null;
    expect(truthCheck(reg, o).lease_mismatch).toEqual([]);
    // 2026-11-26: sl-web-2 and sl-web-3 carry no role label at the provider
    for (const s of o['hetzner-cloud'].servers) if (['sl-web-2', 'sl-web-3'].includes(s.name)) s.role = null;
    const t = truthCheck(reg, o);
    expect(t.ok).toBe(true); // a note, never the "does not match" alarm
    expect(t.lease_mismatch).toEqual([
      { name: 'sl-web-2', registry: 'permanent', provider: 'none' },
      { name: 'sl-web-3', registry: 'permanent', provider: 'none' },
    ]);
    expect(formatMachines(machineRows(reg, {}, NOW), reg, { at: new Date(NOW - 3600_000).toISOString(), result: t }, NOW).join('\n'))
      .toMatch(/registry check 1h ago: the machines match the providers; LEASES DIFFER: sl-web-2 \(permanent here, none at the provider\), sl-web-3/);
    // and the other way: a dated row the provider calls permanent
    o['hetzner-cloud'].servers.find((x: Srv) => x.name === 'sl-web-4')!.role = 'permanent';
    expect(truthCheck(reg, o).lease_mismatch).toContainEqual({ name: 'sl-web-4', registry: '2027-01-15', provider: 'permanent' });
  });
  it('a listing taken before the role label was read (no `role` key) reads as it did then', () => {
    const o = liveObserved();
    expect(truthCheck(reg, o).lease_mismatch).toEqual([]);
  });
});

const PROBE_OUT = '13.39 11.80 10.92 3/1820 99\n16\nMemTotal:       32020480 kB\nMemAvailable:   13540352 kB\n/dev/sda1 314566328 220196430 81487528 73% /\n3869295.12\nclawdbot\n';

describe('heartbeats', () => {
  it('parses the probe', () => {
    expect(parseProbe(PROBE_OUT)).toMatchObject({ load5: 11.8, cores: 16, mem_total_mb: 31270, mem_avail_mb: 13223, disk_root_pct: 73, disk_root_free_gb: 78, uptime_s: 3869295, hostname: 'clawdbot' });
    expect(parseProbe(PROBE_OUT)).toMatchObject({ disk_db_mount: null, disk_db_pct: null });
    const onVolume = PROBE_OUT.replace('73% /\n', '2% /\nDBDISK /dev/sdb 412715432 224000000 184000000 55% /var/lib/postgresql/17\n');
    expect(parseProbe(onVolume)).toMatchObject({ disk_root_pct: 2, disk_db_mount: '/var/lib/postgresql/17', disk_db_pct: 55, uptime_s: 3869295 });
    expect(parseProbe(PROBE_OUT.replace('73% /\n', '73% /\nDBDISK /dev/sda1 1 1 1 73% /\n'))).toMatchObject({ disk_root_pct: 73, disk_db_mount: '/', disk_db_pct: 73 });
    expect(() => parseProbe('ssh: connect to host port 22: Connection refused')).toThrow();
  });
  it('busy_at moves only when the machine is busy, so days idle needs no history', () => {
    const quiet = parseProbe(PROBE_OUT.replace('13.39 11.80', '0.10 0.30'));
    const prev = { busy_at: new Date(NOW - 9 * 864e5), last_ok_at: new Date(NOW - 5 * 60e3) };
    expect(heartbeatDoc({ name: 'sl-web-2', via: 'ssh-from-main', probe: quiet, prev, now: NOW }).busy_at).toEqual(prev.busy_at);
    expect(heartbeatDoc({ name: 'main', via: 'self', probe: parseProbe(PROBE_OUT), prev, now: NOW }).busy_at).toEqual(new Date(NOW));
    const failed = heartbeatDoc({ name: 'sl-db-1', via: 'ssh-from-main', probe: null, prev, now: NOW, error: 'ssh: timed out' });
    expect(failed).toMatchObject({ ok: false, error: 'ssh: timed out', last_ok_at: prev.last_ok_at });
  });
});

describe('the table', () => {
  const hb = (name: string, o: Record<string, unknown> = {}) => ({ _id: `machine:${name}`, name, ok: true, at: iso(3), last_ok_at: iso(3), load5: 8, cores: 16, mem_total_mb: 31270, mem_avail_mb: 15635, disk_root_pct: 50, busy_at: iso(3), ...o });
  const heartbeats = {
    main: hb('main'),
    gex45: hb('gex45', { gpu: { h24: { held_share: 0.94, busy_share: 0.3, mean_util: 14, idle_backlog_h: 1.4 } } }),
    cloudlayer: hb('cloudlayer', { at: iso(40), last_ok_at: iso(40) }),
    'sl-db-1': hb('sl-db-1', { ok: false, error: 'ssh: Connection timed out', at: iso(2), last_ok_at: iso(30) }),
    'sl-db-2': hb('sl-db-2', { disk_root_pct: 91 }),
    'sl-web-2': hb('sl-web-2', { load5: 0.1, busy_at: iso(9 * 1440) }),
  };
  const truth = { at: iso(60), result: { ok: true, unregistered: [], gone: [], unverifiable: [], matched: [{ name: 'mm-code', status: 'running' }] } };
  const rows = machineRows(reg, { heartbeats, truth }, NOW);
  const row = (n: string) => rows.find((r: { name: string }) => r.name === n);

  it('has one row per machine, cost beside use', () => {
    expect(rows.length).toBe(reg.machines.length);
    expect(row('main')).toMatchObject({ up: 'up', load_per_core: 0.5, mem_pct: 50, disk_pct: 50, monthly: 89.28, currency: 'USD', days_idle: 0, flags: [] });
  });
  it('says DOWN past 15 min (25 for the 10-min work-board push), with the reason', () => {
    expect(row('cloudlayer').up).toBe('DOWN');
    expect(row('sl-db-1').up).toBe('DOWN');
    expect(row('sl-db-1').up_why).toMatch(/Connection timed out/);
    expect(row('l7a').flags).toContain('NO HEARTBEAT');
  });
  it('flags a full disk, a week idle, a passed lease; a machine with no heartbeat takes the provider status', () => {
    expect(row('sl-db-2').flags).toContain('DISK 91%');
    expect(row('sl-web-2').flags).toContain('IDLE 9d');
    expect(machineRows(reg, { heartbeats, truth }, Date.parse('2027-01-16T12:00:00Z')).find((r: { name: string }) => r.name === 'sl-web-4').flags).toContain('LEASE PASSED');
    expect(row('mm-code').up).toBe('up');
  });
  it('prints the GPU 24 h figure on the GPU box', () => {
    const text = formatMachines(rows, reg, truth, NOW).join('\n');
    expect(text).toMatch(/GPU 24h held 94%, busy 30%, mean util 14%, idle 1.4 h with OCR waiting/);
    expect(text).toMatch(/registry check 1h ago: matches the providers/);
  });
  it('the brief: a down or full machine is Broke with an owner; NO HEARTBEAT and IDLE stay in the table', () => {
    const items = machineBrokeItems({ rows, truth });
    const what = items.map((i: { what: string }) => i.what).join('\n');
    expect(what).toMatch(/machine sl-db-1: DOWN/);
    expect(what).toMatch(/machine sl-db-2: DISK 91%/);
    expect(what).not.toMatch(/l7a|sl-web-2/);
    expect(items.find((i: { what: string }) => /sl-db-1/.test(i.what)).owner).toBe('v3#346');
    const bad = machineBrokeItems({ rows: [], truth: { result: { ok: false, unregistered: [{ name: 'x' }], gone: [] } } });
    expect(bad[0]).toEqual({ what: 'machines: registry does not match the providers (x not registered)', owner: 'v3#630' });
  });
  it('the page reads the same rows from the documents', () => {
    const docs = [...Object.values(heartbeats), { _id: 'machines:truth', ...truth }] as { _id: string }[];
    const b = machinesBoard(docs, new Date(NOW));
    expect(b.rows.map(r => r.name)).toEqual(rows.map((r: { name: string }) => r.name));
    expect(b.truth).toMatchObject({ ok: true, unregistered: 0, gone: 0 });
    expect(b.total_usd).toBeGreaterThan(700);
  });
});

describe('cost by project and the ops board', () => {
  it('adds each project once, EUR at the registry rate', () => {
    const c = costByProject(reg);
    expect(Object.keys(c)).toEqual(['sourcelibrary', 'earthlove', 'makemode', 'small-sites']);
    expect(c.makemode.by_currency).toEqual({ EUR: 38.68 });
    expect(c.makemode.usd).toBeCloseTo(38.68 * reg.fx.EUR_USD, 1);
    expect(c.sourcelibrary.machines + c.earthlove.machines + c.makemode.machines + c['small-sites'].machines).toBe(reg.machines.length);
    expect(costLine(reg)).toMatch(/^SL \$\d+ · earthlove \$\d+ · MakeMode €38.68 \(\$41.77\) · small-sites \$[\d.]+$/);
    expect(machineCostText(c)).toMatch(/^SL \$\d+, earthlove \$\d+, MakeMode \$42, small-sites \$\d+ \(total \$\d+\)$/);
    expect(fineLines({ day: null, ocr_pages: 1, translated_pages: 1, enrich_books: 1, ft_books: 1, qa_books: 1, qa_last: null, done_books: 1, done_delta: 1, spend: null, dial: null, machines: c }).pop()).toMatch(/^Machines a month: Source Library \$\d+ · earthlove \$\d+ · MakeMode \$42/);
  });
  it('generates the machine lines of RUNNING.md: every machine once, with its cost', () => {
    const L = boardLines(reg).join('\n');
    for (const m of reg.machines) expect(L).toContain(`| \`${m.name}\` |`);
    expect(L).toMatch(/do not edit by hand/);
  });
});

describe('GPU use (#630 step 4)', () => {
  const line = (minAgo: number, util: number, task: string, filler: string, procs = 'python*6', load5 = 50) =>
    [iso(minAgo).replace('.000', ''), util, procs === '-' ? 200 : 15200, 24467, task, task === '-' ? 'free' : 'held', filler, procs, load5, 20].join('\t');
  const text = [
    ...Array.from({ length: 50 }, (_, i) => line(100 - i, 13, 'zy-ocr-zh-shi-ji-8053-c061', 'queued')),
    ...Array.from({ length: 10 }, (_, i) => line(50 - i, 0, '-', 'queued', '-')),
    ...Array.from({ length: 20 }, (_, i) => line(40 - i, 90, '-', 'queued', 'VLLM::EngineCore*1')),
    ...Array.from({ length: 20 }, (_, i) => line(20 - i, 0, '-', 'none', '-', 3)),
    'garbage line',
  ].join('\n');
  const samples = parseSamples(text);
  it('parses the sampler lines and drops a bad one', () => { expect(samples.length).toBe(100); });
  it('held, busy, mean util, by project, and the idle minutes with OCR waiting', () => {
    const w = windowSummary(samples, NOW, 24);
    expect(w).toMatchObject({ samples: 100, held_share: 0.7, busy_share: 0.7, mean_util: 24.5 });
    expect(w.by_project_min).toEqual({ sourcelibrary: 50, 'out-of-queue': 20 });
    expect(w.idle_min).toEqual({ backlog: 10, no_backlog: 20, unknown: 0 });
    expect(w.idle_backlog_h).toBe(0.2);
    // 13% util is busy (>= 10), so no held minute is low-util; the idle card saw load 2.5 for 10 min, 0.15 for 20.
    expect(w.load_per_core).toEqual({ card_idle: 0.93, card_held_low_util: null });
    expect(gpuSummary(samples, NOW).d7.samples).toBe(100);
    expect(windowSummary([], NOW, 24)).toBeNull();
  });
  it('names the project from the job name', () => {
    expect(projectOf('zy-ocr-zh-shi-ji-8053-c061')).toBe('sourcelibrary');
    expect(projectOf('el-clearsky-tiles-3')).toBe('earthlove');
    expect(projectOf(null)).toBeNull();
  });
});

describe('the cron lines are registered (lanes.mjs CRON_ROWS)', () => {
  it('main runs the check daily and the ssh heartbeat; gex45 runs the sampler', () => {
    const prod = fs.readFileSync(path.join(ROOT, 'scripts/workers/crontab.production'), 'utf8');
    const gex = fs.readFileSync(path.join(ROOT, 'infrastructure/gex45-crontab'), 'utf8');
    expect(prod).toMatch(/^5 6 \* \* \* .*machines-check\.mjs/m);
    expect(prod).toMatch(/^\*\/5 \* \* \* \* .*machines-heartbeat\.mjs --ssh/m);
    expect(gex).toMatch(/^\* \* \* \* \* .*gpu-sample\.sh/m);
    for (const id of ['main-machines-check', 'main-machines-heartbeat', 'gex45-gpu-sample']) expect(CRON_ROWS.find((r: { id: string }) => r.id === id)).toBeTruthy();
    expect(CRONTAB_SNAPSHOTS).toBeTruthy();
  });
});
