#!/usr/bin/env node
/**
 * machine-roles.mjs — what each machine RUNS, read from the machine itself, beside what machines.json says it is
 * for (v3 #2154). Writes infrastructure/machine-roles.md: one line per box (role, what dies if it dies, its backup),
 * then per box the services, timers, slices, tunnels and cron scripts found running, and DRIFT: what runs there
 * that the registry row never names.
 *
 * PRIOR ART: scripts/maintenance/machines-check.mjs compares the registry with the providers' LISTS (does the machine
 *   exist, does its lease label match); it never looks inside a machine. machines-heartbeat.mjs ssh's a fixed probe
 *   for load, memory and disk only. box.sh `health` prints the same for the job boxes. Nothing listed the units,
 *   timers and crons per box, so the registry's `runs` text drifted (sl-db-1 still named the Atlas follower a week
 *   after its units were disabled; sl-pg-2's tunnel and sl-web-4's drill timer were in no row).
 *
 * Read-only. On main it reaches each box with scripts/workers/sl-ssh.sh and runs one probe (systemctl list-units /
 * list-timers, crontab -l, ss -ltn for the scope of each listener: loopback, private or public). cloudlayer and l7a
 * take only the mesh from main: their crons come from infrastructure/<box>-crontab and their units are "not read".
 * No address is written: a listener is printed as `process:port/scope` in the console only; the .md lists units.
 *
 *   node scripts/maintenance/machine-roles.mjs            # print the table and the drift
 *   node scripts/maintenance/machine-roles.mjs --write    # also write infrastructure/machine-roles.md
 *   node scripts/maintenance/machine-roles.mjs --json     # the probe results as JSON
 * Exit: 0, or 3 when a box shows drift (a unit the registry row does not name), 1 on failure.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadRegistry } from '../lib/machines.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SL_SSH = path.join(ROOT, 'scripts/workers/sl-ssh.sh');
const OUT = path.join(ROOT, 'infrastructure/machine-roles.md');

// Units every Ubuntu box runs, and that say nothing about the box's role.
const BASE_UNIT = /^(systemd-|dbus|cron|ssh|rsyslog|polkit|getty|serial-getty|user@|unattended|multipathd|qemu-guest|networkd-dispatcher|udisks|ModemManager|packagekit|snapd|chrony|irqbalance|fwupd|upower|accounts-daemon|atd|lxcfs|containerd|hv-|open-vm|iscsid|thermald|fail2ban|smartmontools|nvidia-persistenced|apt-|dpkg|e2scrub|fstrim|logrotate|man-db|motd|update-notifier|ua-|sysstat|plocate|apport|certbot|mdcheck|mdmonitor|docker\.service|tailscaled)/;

export const PROBE = [
  'echo "@host $(hostname) $(nproc) $(free -g | awk \'/Mem:/{print $2}\') $(df -P / | awk \'NR==2{print $5}\')"',
  'echo "@services $(systemctl list-units --type=service --state=running --no-legend --plain 2>/dev/null | awk \'{print $1}\' | tr \'\\n\' \' \')"',
  'echo "@timers $(systemctl list-timers --all --no-legend 2>/dev/null | grep -o \'[^ ]*\\.timer\' | tr \'\\n\' \' \')"',
  'echo "@slices $(systemctl list-units --type=slice --state=active --no-legend --plain 2>/dev/null | awk \'{print $1}\' | tr \'\\n\' \' \')"',
  'echo "@cron $(crontab -l 2>/dev/null | grep -v -E \'^\\s*(#|$)\' | grep -o -E \'[A-Za-z0-9_./-]+\\.(mjs|sh|py|js|ts)\' | xargs -r -n1 basename | sort -u | tr \'\\n\' \' \')"',
  'echo "@cronlines $(crontab -l 2>/dev/null | grep -v -E \'^\\s*(#|$)\' | wc -l)"',
  'echo "@docker $(command -v docker >/dev/null && docker ps --format \'{{.Names}}\' 2>/dev/null | tr \'\\n\' \' \')"',
  // scope only: lo (loopback), priv (10.x), all (a public address or the wildcard). No address leaves the box.
  'echo "@listen $(ss -ltnpH 2>/dev/null | awk \'{n=split($4,a,":"); s=($4 ~ /^127\\.|^\\[::1\\]/)?"lo":(($4 ~ /^10\\./)?"priv":"all"); p="?"; if (match($0,/\\(\\("[^"]+"/)) p=substr($0,RSTART+3,RLENGTH-4); print p":"a[n]"/"s}\' | sort -u | tr \'\\n\' \' \')"',
].join('; ');

const words = (s) => (s || '').trim().split(/\s+/).filter(Boolean);

/** Parse one probe's output into lists. */
export function parseProbe(text) {
  const r = { host: null, cpus: null, mem_gb: null, root_pct: null, services: [], timers: [], slices: [], cron: [], cronlines: 0, docker: [], listen: [] };
  for (const line of text.split('\n')) {
    const m = line.match(/^@(\w+)\s?(.*)$/);
    if (!m) continue;
    const [, k, v] = m;
    if (k === 'host') { const [h, c, g, d] = words(v); Object.assign(r, { host: h, cpus: +c, mem_gb: +g, root_pct: d }); }
    else if (k === 'cronlines') r.cronlines = +v || 0;
    else if (k in r) r[k] = words(v);
  }
  r.services = r.services.filter((u) => !BASE_UNIT.test(u));
  r.timers = r.timers.filter((u) => !BASE_UNIT.test(u));
  r.slices = r.slices.filter((u) => !/^(-|system|user|machine|init)\.slice$|^system-|^user-/.test(u));
  return r;
}

/** The name a unit goes by in prose: `sl-web@3101.service` -> `sl-web`; a GitHub runner -> `runner`. */
export function unitStem(u) {
  if (/^actions\.runner\./.test(u)) return 'runner';
  return u.replace(/\.(service|timer|slice)$/, '').replace(/@.*$/, '');
}

/** A job's own unit, named for its issue (`masters-box2-1818-report`, `last-hour-readback-1950`): listed, not drift. */
export const isJobUnit = (stem) => /-\d{2,5}(-[a-z]+)?$/.test(stem) || /^progress-|^run-[a-z0-9]+$/.test(stem);

/** Units (and docker containers) the row's role/runs text never names. Matching is by stem, case-insensitive:
 *  the stem, without `sl-`, without a trailing -daily/-report, or (a container) any of its words of 6+ letters. */
export function drift(row, probe) {
  const text = `${row.role} ${row.runs} ${row.if_down || ''}`.toLowerCase();
  const named = (stem) => {
    const s = stem.toLowerCase();
    return text.includes(s) || text.includes(s.replace(/^sl-/, '')) || text.includes(s.replace(/-(daily|report|main)$/, ''));
  };
  const namedContainer = (c) => named(c) || c.toLowerCase().split(/[-_.]/).some((w) => w.length >= 6 && text.includes(w));
  const seen = new Set();
  const out = [];
  for (const u of [...probe.services, ...probe.timers, ...probe.slices]) {
    const st = unitStem(u);
    if (seen.has(st) || isJobUnit(st)) continue;
    seen.add(st);
    if (!named(st)) out.push(st);
  }
  for (const c of probe.docker) if (!namedContainer(c)) out.push(c);
  return out;
}

function sshProbe(name) {
  const r = spawnSync('bash', [SL_SSH, name, PROBE], { encoding: 'utf8', timeout: 90_000, input: '' });
  if (r.status !== 0 || !/@host /.test(r.stdout || '')) return { error: (r.stderr || r.error?.message || `exit ${r.status}`).trim().split('\n').pop() };
  return parseProbe(r.stdout);
}

function crontabFile(name) {
  const f = path.join(ROOT, `infrastructure/${name}-crontab`);
  if (!fs.existsSync(f)) return null;
  const lines = fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
  const scripts = [...new Set(lines.flatMap((l) => l.match(/[A-Za-z0-9_./-]+\.(mjs|sh|py|js|ts)/g) || []).map((s) => path.basename(s)))].sort();
  return { cronlines: lines.length, cron: scripts };
}

const routeOf = (name) => {
  const r = spawnSync('bash', [SL_SSH, 'list'], { encoding: 'utf8', timeout: 60_000 });
  const line = (r.stdout || '').split('\n').find((l) => l.split(/\s+/)[0] === name);
  return line ? line.split(/\s+/)[3] : 'none';
};

function monthlyUsd(m, fx) {
  return m.cost.currency === 'EUR' ? m.cost.monthly * (fx?.EUR_USD || 1) : m.cost.monthly;
}

export function render(reg, results, when) {
  const L = [];
  L.push('# Machine roles: what each box is for, and what runs on it');
  L.push('');
  L.push(`Generated by \`scripts/maintenance/machine-roles.mjs --write\` on main, ${when}. Do not edit by hand: change`);
  L.push('`infrastructure/machines.json` (role, runs, if_down, backup) and run it again. Read with');
  L.push('`infrastructure/INCIDENTS.md`. Reach any box: `scripts/workers/sl-ssh.sh <name>`.');
  L.push('');
  L.push('| Box | Role | If it dies | Backup | $/month |');
  L.push('|---|---|---|---|---|');
  const short = (s, n = 160) => { const t = String(s || '').replace(/\|/g, '/'); return t.length > n ? `${t.slice(0, n - 1).replace(/\s+\S*$/, '')} …` : t; };
  for (const m of reg.machines) {
    L.push(`| \`${m.name}\` | ${short(m.role, 240)} | ${short(m.if_down || '?', 400)} | ${short(m.backup || '?', 240)} | ${Math.round(monthlyUsd(m, reg.fx))} |`);
  }
  const total = reg.machines.reduce((a, m) => a + monthlyUsd(m, reg.fx), 0);
  L.push('');
  L.push(`Total ${Math.round(total)} USD a month at list prices (EUR rows at ${reg.fx?.EUR_USD}).`);
  L.push('');
  L.push('## What runs on each box (read from the box)');
  L.push('');
  L.push('Ubuntu\'s own units are left out. **Not in the registry** lists units the row\'s `role`/`runs` text never names: either');
  L.push('the row is out of date or the box carries something nobody wrote down.');
  for (const m of reg.machines) {
    const r = results[m.name];
    L.push('');
    L.push(`### ${m.name}`);
    if (!r) { L.push(''); L.push('Not read (no route from main; see `sl-ssh.sh list`).'); continue; }
    if (r.error) { L.push(''); L.push(`Not read: ${r.error}`); continue; }
    L.push('');
    if (r.host) L.push(`- host \`${r.host}\`, ${r.cpus} cpu, ${r.mem_gb} GB, root disk ${r.root_pct}`);
    if (r.note) L.push(`- ${r.note}`);
    const jobUnits = [...new Set([...(r.services || []), ...(r.timers || [])].map(unitStem).filter(isJobUnit))];
    if (jobUnits.length) L.push(`- job units (named for an issue; a job's, not the box's): ${jobUnits.map((u) => `\`${u}\``).join(', ')}`);
    if (r.services?.length) L.push(`- services: ${r.services.map((u) => `\`${u.replace(/\.service$/, '')}\``).join(', ')}`);
    if (r.timers?.length) L.push(`- timers: ${r.timers.map((u) => `\`${u.replace(/\.timer$/, '')}\``).join(', ')}`);
    if (r.slices?.length) L.push(`- slices: ${r.slices.map((u) => `\`${u}\``).join(', ')}`);
    if (r.docker?.length) L.push(`- docker: ${r.docker.map((u) => `\`${u}\``).join(', ')}`);
    const tunnels = (r.services || []).filter((u) => u.startsWith('cloudflared'));
    if (tunnels.length) L.push(`- Cloudflare tunnels: ${tunnels.map((u) => `\`${u.replace(/\.service$/, '')}\``).join(', ')}`);
    if (r.cronlines) L.push(`- crontab: ${r.cronlines} lines${r.cron?.length ? `; scripts: ${r.cron.slice(0, 40).map((s) => `\`${s}\``).join(', ')}${r.cron.length > 40 ? ` and ${r.cron.length - 40} more` : ''}` : ''}`);
    if (r.drift?.length) L.push(`- **Not in the registry:** ${r.drift.map((u) => `\`${u}\``).join(', ')}`);
  }
  L.push('');
  return L.join('\n');
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const reg = loadRegistry();
  const results = {};
  let anyDrift = false;
  for (const m of reg.machines) {
    const route = routeOf(m.name);
    let r = null;
    if (route === 'mesh-only') {
      const c = crontabFile(m.name);
      r = { note: 'units not read: main reaches this box through the mesh only (crontab below is the repo file)', services: [], timers: [], slices: [], docker: [], ...(c || {}) };
    } else if (route === 'storagebox') {
      const o = spawnSync('bash', [SL_SSH, m.name, 'df -h .'], { encoding: 'utf8', timeout: 60_000, input: '' });
      const f = (o.stdout || '').trim().split('\n').pop()?.split(/\s+/) || [];
      r = o.status === 0 && f.length >= 5 ? { note: `Storage Box: ${f[2]} of ${f[1]} used (${f[4]})` } : { error: 'df failed' };
    } else if (route === 'local' || route === 'direct') {
      r = sshProbe(m.name);
    }
    if (r && !r.error && (r.services || r.timers)) {
      r.drift = drift(m, r);
      if (r.drift.length) anyDrift = true;
    }
    results[m.name] = r;
    const show = !r ? 'not read' : r.error ? `ERROR ${r.error}` : r.note && !r.services ? r.note : `${(r.services || []).length} services, ${(r.timers || []).length} timers, ${r.cronlines || 0} cron lines${r.drift?.length ? `; NOT IN REGISTRY: ${r.drift.join(' ')}` : ''}`;
    console.log(`${m.name.padEnd(20)} ${show}`);
    if (args.has('--verbose') && r?.listen?.length) console.log(`${''.padEnd(20)} listen: ${r.listen.join(' ')}`);
  }
  if (args.has('--json')) console.log(JSON.stringify(results, null, 2));
  if (args.has('--write')) {
    fs.writeFileSync(OUT, render(reg, results, new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'));
    console.log(`wrote ${path.relative(ROOT, OUT)}`);
  }
  process.exit(anyDrift ? 3 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`machine-roles: ${e.message}`); process.exit(1); });
}
