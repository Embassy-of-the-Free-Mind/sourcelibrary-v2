#!/usr/bin/env node
/**
 * machines-check.mjs — is infrastructure/machines.json true? (v3 #630 plan item 2). Daily on main.
 *
 * PRIOR ART: scripts/maintenance/gpu-lease-watchdog.mjs lists the same Hetzner Cloud and Scaleway accounts, but
 * to judge each server's LEASE (no lease / expired / idle); it has no list of what should exist, so a machine
 * nobody registered, or a registered one that is gone, passes it silently. scripts/maintenance/runpod-pod-watchdog.mjs
 * watches RunPod pods for idleness the same way. This script only compares the registry with the providers' lists.
 *
 * Reads (all read-only, $0): Hetzner Cloud servers and Hetzner Storage Boxes (both on HCLOUD_TOKEN, /root/.hcloud.env;
 * Storage Boxes live on api.hetzner.com, not api.hetzner.cloud), Scaleway instances in every
 * zone (SCALEWAY_SECRET_KEY, /root/.scaleway.env), RunPod pods (RUNPOD_API_KEY). Hetzner Robot (gex45) has no
 * credential on any box: its rows are reported "not checkable", never "gone"; gex45's own heartbeat covers it.
 * A provider that cannot be read is said so, and its rows are not counted as present or gone.
 *
 * Leases are compared too (v3#1161): a row's `lease: permanent` must be the provider's role=permanent label, a dated
 * lease its lease-until label. A difference is printed and shown by `situation`; it is not an alarm.
 *
 * Writes: ops_reports `machines:truth` (what each provider listed, and the verdict; read by `situation` and
 * /admin/work, which act on nothing), and on a mismatch ONE ntfy alarm naming every unregistered machine and every
 * gone row. It never stops, labels or deletes anything.
 *
 *   set -a; . .env.production.local; . /root/.hcloud.env; . /root/.scaleway.env; set +a
 *   node scripts/maintenance/machines-check.mjs [--dry-run] [--registry=<file>] [--no-alarm]
 *   --dry-run   print the verdict and the alarm it would send; write and send nothing
 *   --registry  check another registry file (how the planted-row proof on #630 was run)
 * Exit: 0 matches, 3 mismatch, 1 the check itself failed.
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRegistry, truthCheck, truthAlarm, TRUTH_DOC_ID, REGISTRY_PATH } from '../lib/machines.mjs';
import { ntfyFetch, ntfyUrl } from '../lib/ntfy-send.mjs';

const ZONES = ['fr-par-1', 'fr-par-2', 'fr-par-3', 'nl-ams-1', 'nl-ams-2', 'nl-ams-3', 'pl-waw-1', 'pl-waw-2', 'pl-waw-3'];
const T = (ms) => AbortSignal.timeout(ms);

async function hetznerCloud() {
  const tok = process.env.HCLOUD_TOKEN;
  if (!tok) return { readable: false, error: 'HCLOUD_TOKEN not set (/root/.hcloud.env)' };
  try {
    const servers = [];
    for (let page = 1; page < 20; page++) {
      const r = await fetch(`https://api.hetzner.cloud/v1/servers?per_page=50&page=${page}`, { headers: { Authorization: `Bearer ${tok}` }, signal: T(20_000) });
      if (!r.ok) throw new Error(`servers ${r.status}`);
      const j = await r.json();
      for (const s of j.servers || []) servers.push({ id: String(s.id), name: s.name, status: s.status, lease: s.labels?.['lease-until'] ?? null, role: s.labels?.role ?? null });
      if (!j.meta?.pagination?.next_page) break;
    }
    return { readable: true, servers };
  } catch (e) { return { readable: false, error: `Hetzner Cloud API: ${e.message}` }; }
}

/** Storage Boxes (v2#5448): the same token, a different host. A box has no heartbeat; this list is how it is seen. */
async function hetznerStorageBoxes() {
  const tok = process.env.HCLOUD_TOKEN;
  if (!tok) return { readable: false, error: 'HCLOUD_TOKEN not set (/root/.hcloud.env)' };
  try {
    const servers = [];
    for (let page = 1; page < 20; page++) {
      const r = await fetch(`https://api.hetzner.com/v1/storage_boxes?per_page=50&page=${page}`, { headers: { Authorization: `Bearer ${tok}` }, signal: T(20_000) });
      if (!r.ok) throw new Error(`storage_boxes ${r.status}`);
      const j = await r.json();
      // Both Storage Boxes were labelled `lease=permanent` when ordered (not `role=permanent` as the Cloud servers are):
      // read that as the same thing, so a permanent box is not reported as unlabelled every morning (v3 #2154).
      for (const b of j.storage_boxes || []) servers.push({ id: String(b.id), name: b.name, status: b.status, lease: b.labels?.['lease-until'] ?? null, role: b.labels?.role ?? (b.labels?.lease === 'permanent' ? 'permanent' : null) });
      if (!j.meta?.pagination?.next_page) break;
    }
    return { readable: true, servers };
  } catch (e) { return { readable: false, error: `Hetzner Storage Box API: ${e.message}` }; }
}

async function scaleway() {
  const key = process.env.SCALEWAY_SECRET_KEY;
  if (!key) return { readable: false, error: 'SCALEWAY_SECRET_KEY not set (/root/.scaleway.env)' };
  try {
    const servers = [];
    for (const z of ZONES) {
      const r = await fetch(`https://api.scaleway.com/instance/v1/zones/${z}/servers?per_page=100`, { headers: { 'X-Auth-Token': key }, signal: T(20_000) });
      if (!r.ok) throw new Error(`${z} ${r.status}`);
      for (const s of (await r.json()).servers || []) {
        const lease = (s.tags || []).find((t) => t.startsWith('lease-until='))?.slice(12) ?? null;
        const role = (s.tags || []).find((t) => t.startsWith('role='))?.slice(5) ?? null;
        servers.push({ id: s.id, name: s.name, status: s.state, lease, role });
      }
    }
    return { readable: true, servers };
  } catch (e) { return { readable: false, error: `Scaleway API: ${e.message}` }; }
}

async function runpod() {
  const key = process.env.RUNPOD_API_KEY;
  if (!key) return { readable: false, error: 'RUNPOD_API_KEY not set' };
  try {
    const r = await fetch('https://api.runpod.io/graphql', {
      method: 'POST', signal: T(20_000),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ query: 'query { myself { pods { id name desiredStatus } } }' }),
    });
    if (!r.ok) throw new Error(`graphql ${r.status}`);
    const j = await r.json();
    if (j.errors?.length) throw new Error(j.errors[0].message);
    return { readable: true, servers: (j.data?.myself?.pods || []).map((p) => ({ id: p.id, name: p.name, status: String(p.desiredStatus || '').toLowerCase() })) };
  } catch (e) { return { readable: false, error: `RunPod API: ${e.message}` }; }
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (k) => argv.find((a) => a.startsWith(`--${k}=`))?.split('=').slice(1).join('=');
  const dry = argv.includes('--dry-run');
  const file = arg('registry') ? path.resolve(arg('registry')) : REGISTRY_PATH;
  const reg = loadRegistry(file);
  const [hc, sb, sc, rp] = await Promise.all([hetznerCloud(), hetznerStorageBoxes(), scaleway(), runpod()]);
  const observed = {
    'hetzner-cloud': hc, 'hetzner-storage-box': sb, scaleway: sc, runpod: rp,
    'hetzner-robot': { readable: false, error: 'no Hetzner Robot credential on any box; gex45 is covered by its own heartbeat' },
  };
  const result = truthCheck(reg, observed);
  const alarm = truthAlarm(result);
  const now = new Date();

  console.log(`[machines-check] ${now.toISOString()} registry ${path.relative(process.cwd(), file) || file}: ${reg.machines.length} rows`);
  for (const [p, o] of Object.entries(observed)) console.log(`  ${p.padEnd(19)} ${o.readable ? `${o.servers.length} listed` : `NOT READ: ${o.error}`}`);
  console.log(`  matched ${result.matched.length} · unregistered ${result.unregistered.length} · gone ${result.gone.length} · not checkable ${result.unverifiable.length} · lease label differs ${result.lease_mismatch.length}`);
  for (const s of result.unregistered) console.log(`  UNREGISTERED ${s.provider} ${s.name} (${s.status})`);
  for (const g of result.gone) console.log(`  GONE         ${g.name} (${g.provider} ${g.provider_name})`);
  for (const x of result.lease_mismatch) console.log(`  lease        ${x.name}: registry ${x.registry}, provider ${x.provider === 'permanent' ? 'role=permanent' : x.provider === 'none' ? 'no role=permanent and no lease-until label' : `lease-until=${x.provider}`}`);
  if (alarm) console.log(`  ALARM: ${alarm.title}: ${alarm.message}`);

  if (dry) { console.log('  (dry run: nothing written or sent)'); return alarm ? 3 : 0; }
  // A planted registry is a test, not the truth: it never overwrites the document the table reads.
  if (file === REGISTRY_PATH) {
    const { MongoClient } = await import('mongodb');
    const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20_000 });
    await client.connect();
    try {
      const doc = {
        type: 'machines-truth', at: now, host: os.hostname(), generated_by: 'scripts/maintenance/machines-check.mjs',
        observed: Object.fromEntries(Object.entries(observed).map(([p, o]) => [p, o.readable ? { readable: true, servers: o.servers } : { readable: false, error: o.error }])),
        result,
      };
      await client.db('bookstore').collection('ops_reports').replaceOne({ _id: TRUTH_DOC_ID }, doc, { upsert: true });
      console.log(`  wrote ops_reports ${TRUTH_DOC_ID}`);
    } finally { await client.close(); }
  }
  if (alarm && !argv.includes('--no-alarm')) {
    const res = await ntfyFetch(ntfyUrl(), { method: 'POST', body: alarm.message, headers: { Title: alarm.title, Priority: alarm.priority, Tags: 'computer' }, signal: T(15_000) });
    console.log(`  alarm sent: ntfy ${res.status}`);
  }
  return alarm ? 3 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().then((code) => process.exit(code)).catch((e) => { console.error(`[machines-check] FAILED: ${e.stack || e}`); process.exit(1); });
}
