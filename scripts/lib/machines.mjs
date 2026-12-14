// machines.mjs — the machine registry (infrastructure/machines.json, v3 #630) and everything computed from it.
//
// PRIOR ART: scripts/lib/infra-lease.mjs — the lease/idle verdict on ONE provider server (Hetzner labels, Scaleway
// tags) for gpu-lease-watchdog.mjs; it has no list of what SHOULD exist, so it cannot say a machine is missing or
// unknown, and it knows nothing of gex45 (Hetzner Robot), roles, projects or logins. scripts/workers/box.sh and
// situation.mjs's BOX_ALIAS each kept their own name table for the four job boxes only. This file is the one place a
// canonical name, its aliases, its project and its cost come from; the rest import it.
//
// Pure except loadRegistry() (one file read). Pinned by tests/unit/machines.test.ts.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Guarded: under a bundler (the admin page imports this file) import.meta.url may not be a file URL.
export const REGISTRY_PATH = (() => {
  try { return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../infrastructure/machines.json'); } catch { return null; }
})();

/** A heartbeat older than this means the machine (or its pusher) is down (#630 plan item 4). */
export const DOWN_AFTER_MIN = 15;
/** The job boxes' heartbeat rides the 10-min work-board push, so DOWN there means two pushes missed. */
export const WORK_BOARD_DOWN_AFTER_MIN = 25;
export const downAfterMin = (m) => (m.heartbeat === 'work-board' ? WORK_BOARD_DOWN_AFTER_MIN : DOWN_AFTER_MIN);
/** Below this 5-minute load per core a machine counts as idle; `busy_at` moves only above it. */
export const IDLE_LOAD_PER_CORE = 0.1;
/** Idle this long is a finding (the same 7 days the lane registry uses for IDLE 7 DAYS). */
export const IDLE_DAYS_FLAG = 7;
/** Root disk past this is flagged (disk-alarm.sh pages at 85% when the steward could not help). */
export const DISK_FLAG_PCT = 85;

/** The ops_reports ids this registry's readers use. */
export const HEARTBEAT_PREFIX = 'machine:';
export const TRUTH_DOC_ID = 'machines:truth';

export function loadRegistry(file = REGISTRY_PATH) {
  const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
  validateRegistry(reg);
  return reg;
}

/** Throws on a registry that would make every reader wrong: a missing field, a name used twice, an unknown project. */
export function validateRegistry(reg) {
  const seen = new Map();
  const projects = Object.keys(reg.projects || {});
  for (const m of reg.machines || []) {
    for (const k of ['name', 'provider', 'provider_name', 'project', 'role', 'cost', 'lease', 'heartbeat']) {
      if (m[k] == null || m[k] === '') throw new Error(`machines.json: ${m.name || '?'} has no ${k}`);
    }
    if (!projects.includes(m.project)) throw new Error(`machines.json: ${m.name} project "${m.project}" is not in projects`);
    if (!(typeof m.cost.monthly === 'number' && m.cost.currency)) throw new Error(`machines.json: ${m.name} cost needs monthly and currency`);
    if (!['work-board', 'ssh-from-main', 'none'].includes(m.heartbeat)) throw new Error(`machines.json: ${m.name} heartbeat "${m.heartbeat}" unknown`);
    if (!(m.lease === 'permanent' || /^\d{4}-\d{2}-\d{2}/.test(m.lease))) throw new Error(`machines.json: ${m.name} lease must be "permanent" or a date`);
    for (const n of [m.name, ...(m.aliases || [])]) {
      const k = n.toLowerCase();
      if (seen.has(k) && seen.get(k) !== m.name) throw new Error(`machines.json: "${n}" names both ${seen.get(k)} and ${m.name}`);
      seen.set(k, m.name);
    }
  }
  return true;
}

/** The registry row a name refers to: the canonical name, any alias or the provider's name. Null if none. */
export function findMachine(reg, anyName) {
  const k = String(anyName || '').toLowerCase();
  if (!k) return null;
  return reg.machines.find((m) => [m.name, m.provider_name, ...(m.aliases || [])].some((n) => String(n).toLowerCase() === k)) ?? null;
}

/** The canonical name for any name a machine answers to; an unknown name is returned as it came. */
export const canonicalName = (reg, anyName) => findMachine(reg, anyName)?.name ?? anyName;

export const monthlyUsd = (m, reg) => (m.cost.currency === 'USD' ? m.cost.monthly : m.cost.monthly * (reg.fx?.[`${m.cost.currency}_USD`] ?? NaN));

/** What each project pays a month in machines: USD total (EUR at the registry's rate), the per-currency sums, count. */
export function costByProject(reg) {
  const out = {};
  for (const p of Object.keys(reg.projects)) out[p] = { usd: 0, by_currency: {}, machines: 0 };
  for (const m of reg.machines) {
    const o = out[m.project];
    o.machines++;
    o.usd += monthlyUsd(m, reg);
    o.by_currency[m.cost.currency] = (o.by_currency[m.cost.currency] ?? 0) + m.cost.monthly;
  }
  for (const o of Object.values(out)) {
    o.usd = Math.round(o.usd * 100) / 100;
    for (const c of Object.keys(o.by_currency)) o.by_currency[c] = Math.round(o.by_currency[c] * 100) / 100;
  }
  return out;
}

// ───────────────────────────────────────────── the truth check (#630 plan item 2)

/** A provider's server is this row's: by provider_id when the row has one (RunPod ids carry a suffix), else by name. */
export function serverMatchesRow(m, s) {
  return m.provider_id ? String(s.id) === String(m.provider_id) || String(s.id).startsWith(`${m.provider_id}-`) : s.name === m.provider_name;
}

/** The registry row for one provider server, or null (the watchdog's way in: v3#1161). */
export function rowForServer(reg, provider, s) {
  return reg.machines.find((m) => m.provider === provider && serverMatchesRow(m, s)) ?? null;
}

/** The registry's lease as the provider would say it: 'permanent' or the date. */
const registryLease = (m) => (m.lease === 'permanent' ? 'permanent' : m.lease.slice(0, 10));

/**
 * The provider's lease for one listed server: 'permanent' (label role=permanent), the lease-until date, null (neither),
 * or undefined when the provider was not asked (RunPod).
 */
export function providerLease(s) {
  if (s.lease === undefined) return undefined;
  if (s.role === 'permanent') return 'permanent';
  return s.lease ? String(s.lease).slice(0, 10) : null;
}

/**
 * Does the provider's lease differ from the registry row's? A listing taken before machines-check read `role`
 * (v3#1161) has no `role` key: there an unlabelled server cannot be told from a role=permanent one, so `permanent`
 * against no date is not called a disagreement, as before.
 */
export function leaseDiffers(m, s) {
  const prov = providerLease(s);
  if (prov === undefined) return false;
  if (s.role === undefined && prov === null && m.lease === 'permanent') return false;
  return registryLease(m) !== prov;
}

/**
 * Registry against what the providers say exists. `observed` maps a provider key to
 *   { readable: true, servers: [{ id, name, status, lease?, role? }] }   or   { readable: false, error }.
 * `lease` is the provider's lease-until label (null: none), `role` its role label (null: none).
 * A server matches a row by provider_id when the row has one, else by provider_name.
 * Returns:
 *   unregistered  servers a provider lists that no row names (we may be paying for them)
 *   gone          rows whose provider was read and does not list them (the table shows a machine that is not there)
 *   unverifiable  rows whose provider could not be read (said, never counted as present or gone)
 *   lease_mismatch rows whose provider-side lease differs from the registry: `lease: permanent` against no
 *                 role=permanent label, or a date against another date or none (a note, not an alarm: v3#1161)
 *   ok            no unregistered and no gone
 */
export function truthCheck(reg, observed) {
  const unregistered = [], gone = [], unverifiable = [], leaseMismatch = [], matched = [];
  const rowsBy = new Map();
  for (const m of reg.machines) rowsBy.set(m.provider, [...(rowsBy.get(m.provider) ?? []), m]);
  const providers = new Set([...rowsBy.keys(), ...Object.keys(observed)]);
  for (const p of providers) {
    const rows = rowsBy.get(p) ?? [];
    const o = observed[p];
    if (!o || !o.readable) {
      for (const m of rows) unverifiable.push({ name: m.name, provider: p, why: o?.error || 'provider not read' });
      continue;
    }
    const used = new Set();
    for (const m of rows) {
      const s = o.servers.find((x, i) => !used.has(i) && serverMatchesRow(m, x));
      if (!s) { gone.push({ name: m.name, provider: p, provider_name: m.provider_name, provider_id: m.provider_id ?? null }); continue; }
      used.add(o.servers.indexOf(s));
      matched.push({ name: m.name, provider: p, status: s.status, provider_name: s.name });
      if (leaseDiffers(m, s)) leaseMismatch.push({ name: m.name, registry: m.lease, provider: providerLease(s) ?? 'none' });
    }
    o.servers.forEach((s, i) => { if (!used.has(i)) unregistered.push({ provider: p, id: String(s.id), name: s.name, status: s.status }); });
  }
  return { ok: !unregistered.length && !gone.length, unregistered, gone, unverifiable, lease_mismatch: leaseMismatch, matched };
}

/** One alarm for a failed check, or null when the registry matches (#630: "one alarm"). */
export function truthAlarm(t) {
  if (t.ok) return null;
  const parts = [];
  if (t.unregistered.length) parts.push(`${t.unregistered.length} machine(s) a provider lists that machines.json does not: ${t.unregistered.map((s) => `${s.name} (${s.provider}, ${s.status})`).join(', ')}`);
  if (t.gone.length) parts.push(`${t.gone.length} row(s) whose machine the provider no longer lists: ${t.gone.map((g) => `${g.name} (${g.provider} ${g.provider_name})`).join(', ')}`);
  return {
    title: 'Machines: registry does not match the providers',
    message: `${parts.join('. ')}. Fix infrastructure/machines.json in a PR (add the row, or remove the one that is gone), or deal with the machine. Nothing was stopped (v3#630).`,
    priority: 'high',
  };
}

// ───────────────────────────────────────────── heartbeats (#630 plan item 3)

/**
 * The probe every heartbeat runs, locally or over ssh: one fixed command, no secrets, nothing written.
 * DBDISK is the disk Postgres lives on, on a box that has it: on sl-pg-2 a volume, so / alone reads 2% there (#2200).
 */
export const PROBE = 'cat /proc/loadavg; nproc; grep -E "^(MemTotal|MemAvailable):" /proc/meminfo; df -Pk / | tail -1; df -Pk /var/lib/postgresql/17 2>/dev/null | tail -1 | sed "s/^/DBDISK /"; cut -d" " -f1 /proc/uptime; hostname';

/** The probe's output as numbers (MB, %, s). Throws when it does not look like the probe's output. */
export function parseProbe(text) {
  const L = String(text).trim().split('\n');
  const [l1, l5] = L[0].split(/\s+/).map(Number);
  const cores = Number(L[1]);
  const kb = (k) => Number((L.find((l) => l.startsWith(`${k}:`)) || '').replace(/\D+/g, ''));
  const df = (L.find((l) => /^\S+\s+\d+\s+\d+\s+\d+\s+\d+%\s+\/$/.test(l)) || '').split(/\s+/);
  const db = (L.find((l) => /^DBDISK \S+\s+\d+\s+\d+\s+\d+\s+\d+%\s+\/\S*$/.test(l)) || '').split(/\s+/).slice(1);
  const up = Number(L[L.length - 2]);
  const out = {
    load1: l1, load5: l5, cores,
    mem_total_mb: Math.round(kb('MemTotal') / 1024), mem_avail_mb: Math.round(kb('MemAvailable') / 1024),
    disk_root_pct: df.length >= 5 ? Number(df[4].replace('%', '')) : null,
    disk_root_free_gb: df.length >= 5 ? Math.round(Number(df[3]) / 1048576) : null,
    // The mount is '/' where the database shares the root disk, and null where there is no Postgres.
    disk_db_mount: db[5] ?? null,
    disk_db_pct: db.length >= 6 ? Number(db[4].replace('%', '')) : null,
    uptime_s: Number.isFinite(up) ? Math.round(up) : null,
    hostname: L[L.length - 1].trim(),
  };
  if (!Number.isFinite(l5) || !Number.isFinite(cores) || !cores || !out.mem_total_mb) throw new Error(`not a probe output: ${String(text).slice(0, 80)}`);
  return out;
}

/**
 * The heartbeat document for one machine: the probe's numbers, and `busy_at` carried forward from the previous
 * document unless the machine is busy now (load per core at or above IDLE_LOAD_PER_CORE), so "days idle" needs no
 * history store.
 */
export function heartbeatDoc({ name, via, probe, prev = null, now = new Date(), error = null, extra = {} }) {
  const at = new Date(now);
  if (error || !probe) {
    return { _id: `${HEARTBEAT_PREFIX}${name}`, type: 'machine-heartbeat', name, via, at, ok: false, error: String(error || 'no probe').slice(0, 200), last_ok_at: prev?.last_ok_at ?? null, busy_at: prev?.busy_at ?? null, ...extra };
  }
  const busy = probe.load5 / probe.cores >= IDLE_LOAD_PER_CORE;
  return {
    _id: `${HEARTBEAT_PREFIX}${name}`, type: 'machine-heartbeat', name, via, at, ok: true, error: null, ...probe,
    last_ok_at: at,
    busy_at: busy ? at : (prev?.busy_at ?? at),
    ...extra,
  };
}

// ───────────────────────────────────────────── the table

const ageMin = (t, now) => (t ? (now - new Date(t).getTime()) / 60000 : Infinity);

/**
 * One row per registry machine, cost and use side by side. `heartbeats` maps canonical name → heartbeat document;
 * `truth` is the last machines:truth document (its `result.matched` gives the provider status of machines that
 * push no heartbeat). Each row carries `flags`: DOWN (no heartbeat in DOWN_AFTER_MIN), LEASE PASSED, IDLE Nd,
 * DISK N%, GONE (the provider no longer lists it).
 */
export function machineRows(reg, { heartbeats = {}, truth = null } = {}, now = Date.now()) {
  const nowMs = typeof now === 'number' ? now : new Date(now).getTime();
  const matched = new Map((truth?.result?.matched ?? []).map((x) => [x.name, x]));
  const gone = new Set((truth?.result?.gone ?? []).map((x) => x.name));
  return reg.machines.map((m) => {
    const hb = heartbeats[m.name] ?? null;
    const flags = [];
    let up = '?', upWhy = null;
    if (m.heartbeat === 'none') {
      const st = matched.get(m.name)?.status;
      up = st ? (st === 'running' ? 'up' : st) : '?';
      upWhy = st ? `provider, ${Math.round(ageMin(truth.at, nowMs) / 60)}h ago` : 'no heartbeat, provider not read';
    } else if (!hb) {
      up = '?'; upWhy = 'no heartbeat pushed yet'; flags.push('NO HEARTBEAT');
    } else {
      const okAge = ageMin(hb.last_ok_at, nowMs);
      if (okAge > downAfterMin(m)) { up = 'DOWN'; upWhy = hb.ok ? `last heartbeat ${Math.round(okAge)} min ago` : `${hb.error} (last ok ${Number.isFinite(okAge) ? Math.round(okAge) + ' min ago' : 'never'})`; flags.push('DOWN'); }
      else up = 'up';
    }
    if (gone.has(m.name)) flags.push('GONE');
    const live = hb?.ok && ageMin(hb.at, nowMs) <= downAfterMin(m) * 4 ? hb : null;
    const loadPerCore = live ? Math.round((live.load5 / live.cores) * 100) / 100 : null;
    const memPct = live ? Math.round((1 - live.mem_avail_mb / live.mem_total_mb) * 100) : null;
    const disk = live?.disk_root_pct == null ? null : Math.max(live.disk_root_pct, live.disk_db_pct ?? 0); // the fuller one
    if (disk != null && disk >= DISK_FLAG_PCT) flags.push(`DISK ${disk}%`);
    const daysIdle = hb?.busy_at ? Math.floor(ageMin(hb.busy_at, nowMs) / 1440) : null;
    if (daysIdle != null && daysIdle >= IDLE_DAYS_FLAG) flags.push(`IDLE ${daysIdle}d`);
    if (m.lease !== 'permanent' && Date.parse(`${m.lease.slice(0, 10)}T23:59:59Z`) < nowMs) flags.push('LEASE PASSED');
    return {
      name: m.name, aliases: m.aliases || [], role: m.role, project: m.project, provider: m.provider,
      up, up_why: upWhy, load_per_core: loadPerCore, mem_pct: memPct, disk_pct: disk,
      monthly: m.cost.monthly, currency: m.cost.currency, monthly_usd: Math.round(monthlyUsd(m, reg) * 100) / 100,
      lease: m.lease, days_idle: daysIdle, heartbeat: m.heartbeat,
      gpu: hb?.gpu ?? null, owner_issue: m.owner_issue ?? null, flags,
    };
  });
}

const money = (n, c) => `${c === 'EUR' ? '€' : '$'}${n >= 100 ? Math.round(n) : n.toFixed(2).replace(/\.00$/, '')}`;
export const PROJECT_SHORT = { sourcelibrary: 'SL', earthlove: 'earthlove', makemode: 'MakeMode' };

/** "SL $1,234 · earthlove $136 · MakeMode €39 ($42)": what each project pays a month in machines. */
export function costLine(reg) {
  const c = costByProject(reg);
  return Object.entries(c).map(([p, o]) => {
    const cur = Object.keys(o.by_currency);
    const shown = cur.length === 1 && cur[0] !== 'USD' ? `${money(o.by_currency[cur[0]], cur[0])} (${money(o.usd, 'USD')})` : money(o.usd, 'USD');
    return `${PROJECT_SHORT[p] ?? p} ${shown}`;
  }).join(' · ');
}

/** The GPU column: "held 94% · util 14%" for the last 24 h, from the heartbeat's gpu summary. */
export const gpuCell = (g) => (g?.h24 ? `held ${Math.round(g.h24.held_share * 100)}%, busy ${Math.round(g.h24.busy_share * 100)}%, mean util ${Math.round(g.h24.mean_util ?? 0)}%${g.h24.idle_backlog_h ? `, idle ${g.h24.idle_backlog_h} h with OCR waiting` : ''}` : g ? 'no samples yet' : '');

/** The machines section of `situation` as text lines. */
export function formatMachines(rows, reg, truth = null, now = Date.now()) {
  const cut = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
  const total = rows.reduce((a, r) => a + r.monthly_usd, 0);
  const L = [`== machines: ${rows.length}, ${money(total, 'USD')}/month (${costLine(reg)}) [infrastructure/machines.json]`];
  if (truth) {
    const r = truth.result;
    const age = Math.round(ageMin(truth.at, typeof now === 'number' ? now : Date.parse(now)) / 60);
    const leases = r.lease_mismatch?.length ? `LEASES DIFFER: ${r.lease_mismatch.map((x) => `${x.name} (${x.registry} here, ${x.provider} at the provider)`).join(', ')}` : null;
    const verdict = r.ok ? (leases ? `the machines match the providers; ${leases}` : 'matches the providers') : `DOES NOT MATCH: ${r.unregistered.length} unregistered, ${r.gone.length} gone${leases ? `; ${leases}` : ''}`;
    L.push(`   registry check ${age}h ago: ${verdict}${r.unverifiable.length ? ` · not checkable: ${r.unverifiable.map((u) => u.name).join(', ')}` : ''}`);
  } else L.push('   registry check: never run (machines-check.mjs, daily on main)');
  L.push(`   ${'name'.padEnd(18)} ${'project'.padEnd(9)} ${'up'.padEnd(4)} ${'load/c'.padStart(6)} ${'mem'.padStart(4)} ${'disk'.padStart(4)} ${'/month'.padStart(7)} ${'lease'.padEnd(10)} ${'idle'.padStart(4)}  role`);
  for (const r of rows) {
    const n = (v, suf = '') => (v == null ? '-' : `${v}${suf}`);
    L.push(`   ${cut(r.name, 18).padEnd(18)} ${cut(PROJECT_SHORT[r.project] ?? r.project, 9).padEnd(9)} ${cut(r.up, 4).padEnd(4)} ${n(r.load_per_core).padStart(6)} ${n(r.mem_pct, '%').padStart(4)} ${n(r.disk_pct, '%').padStart(4)} ${money(r.monthly, r.currency).padStart(7)} ${cut(r.lease, 10).padEnd(10)} ${n(r.days_idle, 'd').padStart(4)}  ${cut(r.role, 60)}`);
    const extra = [r.gpu ? `GPU 24h ${gpuCell(r.gpu)}` : null, r.flags.length ? `!! ${r.flags.join(', ')}` : null, r.up_why && r.up !== 'up' ? r.up_why : null].filter(Boolean);
    if (extra.length) L.push(`   ${''.padEnd(18)} ${extra.join(' · ')}`);
  }
  return L;
}

// ───────────────────────────────────────────── the ops board (#630 plan item 5)

/** The machine rows and the machines' recurring-cost rows of RUNNING.md, generated from the registry. */
export function boardLines(reg) {
  const L = [];
  L.push(`## Machines (generated from sourcelibrary infrastructure/machines.json, read ${reg.read_at}; do not edit by hand)`);
  L.push('| machine | also called | project | role | size | cost/month | lease | owner |');
  L.push('|---|---|---|---|---|---|---|---|');
  for (const m of reg.machines) {
    L.push(`| \`${m.name}\` | ${(m.aliases || []).map((a) => `\`${a}\``).join(', ') || '—'} | ${m.project} | ${m.role} | ${m.provider} ${m.location ?? ''}, ${m.size} | ${money(m.cost.monthly, m.cost.currency)} | ${m.lease} | ${m.owner_issue ?? '—'} |`);
  }
  const c = costByProject(reg);
  L.push('');
  L.push('Recurring machine cost by project (list prices; EUR added at the registry rate):');
  for (const [p, o] of Object.entries(c)) L.push(`- ${reg.projects[p]}: ${money(o.usd, 'USD')}/month, ${o.machines} machine(s)${Object.keys(o.by_currency).length > 1 || !o.by_currency.USD ? ` (${Object.entries(o.by_currency).map(([cur, v]) => money(v, cur)).join(' + ')})` : ''}`);
  return L;
}
