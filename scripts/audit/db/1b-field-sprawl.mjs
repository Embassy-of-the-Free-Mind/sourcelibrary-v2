#!/usr/bin/env node
/**
 * 1b-field-sprawl.mjs — v3 #704 section 1, field sprawl on `books` and `pages`, read from the hidden member.
 *
 * PRIOR ART: scripts/audit/field-sprawl.mjs — the census itself; this runs it unchanged with MONGODB_URI pointed
 *   at sl-db-1 through an ssh tunnel (as `monitor`), so its samples never touch Atlas.
 *
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/db/1b-field-sprawl.mjs [--out DIR] [-- extra field-sprawl args]
 * Writes DIR/1b-field-sprawl.json (field-sprawl's own --json) and DIR/1b-field-sprawl.log.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { memberUri, closeAll, OUT_DIR } from './lib/targets.mjs';

const uri = await memberUri('sl-db-1');
const extra = process.argv.includes('--') ? process.argv.slice(process.argv.indexOf('--') + 1) : [];
fs.mkdirSync(OUT_DIR, { recursive: true });
const r = spawnSync(process.execPath, ['scripts/audit/field-sprawl.mjs', '--json', `${OUT_DIR}/1b-field-sprawl.json`, ...extra], {
  env: { ...process.env, MONGODB_URI: uri }, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 1_800_000,
});
fs.writeFileSync(`${OUT_DIR}/1b-field-sprawl.log`, (r.stdout || '') + (r.stderr || ''));
console.log((r.stdout || '').slice(-6000));
console.log(`field-sprawl exit ${r.status} (non-zero = a threshold breached, see the log)`);
await closeAll();
process.exit(0);
