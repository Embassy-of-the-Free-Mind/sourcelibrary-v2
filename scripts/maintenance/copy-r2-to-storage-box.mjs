#!/usr/bin/env node
/**
 * Copy page-image masters from Cloudflare R2 to the Hetzner Storage Box
 * `sl-masters-1`, one book folder at a time, under the SAME key below `r2/`
 * (R2 `archived/<id>/7.jpg` → box `r2/archived/<id>/7.jpg`), checking every
 * object on the box after the copy and writing a ledger (#1614, parent #1613).
 *
 * COPIES ONLY. Nothing is deleted, overwritten, moved or re-keyed in R2, in e2
 * or on the box. rclone runs `copy --immutable` (never sync/move, no --delete*):
 * a box file that exists with a different size fails the folder instead of being
 * replaced. The one exception is `--box-root r2/_control/...`, the scratch
 * prefix the controls use. tests/unit/copy-r2-to-storage-box.test.ts fails if a
 * Delete command, `sync`, `move` or `--delete` appears in this file.
 *
 * PRIOR ART: scripts/maintenance/copy-r2-to-e2.mjs (#163) — same shape (groups,
 * ledger, --stop-at-tb with exit 4, --verify, --units, --limit), and its ledger
 * reader and list/fingerprint/pool helpers are imported, not copied. It is not
 * extended with a "--dest box" switch because the two differ at every step that
 * matters: e2 is S3 (PUT with Content-MD5, HEAD for the ETag) and classifies R2
 * folders against Mongo; the box is SFTP with a restricted shell (no ETag; the
 * box hashes its own files with `md5sum`), and its folder list is the e2 ledger's
 * `done` units, so that everything on the box has an e2 twin.
 *
 * WHICH FOLDERS: the units the e2 ledger marks `done` (last line wins), in group
 * order bph → visible-masters → hidden, ledger order within a group. A folder
 * whose R2 listing no longer has the fingerprint e2 verified is recorded as
 * `changed-since-e2` and not copied.
 *   Or, with --units-file (#1818, the second box `sl-masters-2`): the folders that
 *   file names, in file order. A line with a `fingerprint` (an e2-done folder) is
 *   held to it as above; a line without one is a folder that exists only in R2 and
 *   is copied as R2 lists it then. --skip-done-in <ledger> skips a folder another
 *   box's ledger already has done, so two boxes split a set with no double.
 *
 * PER FOLDER (--apply)
 *   1. List the folder on R2; fingerprint (sha256 of sorted "key size etag") must
 *      equal the e2 ledger's.
 *   2. `rclone copy r2:<bucket>/<unit> sbox:r2/<unit> --immutable --size-only`
 *      (an object already on the box with R2's size is not re-sent; step 3 checks it).
 *   3. On the box: `stat` and `md5sum` over each directory of the folder. Every
 *      object must be present with R2's size, and the MD5 the box computed over its
 *      own copy must equal R2's ETag (single-part) or the MD5 of the bytes read from
 *      R2 (multipart ETag: never skipped, the bytes are read and hashed).
 *   4. Only then `done` goes in the ledger, with one line per object in
 *      <ledger>.objects. Any failed object makes the folder `failed`; the next run
 *      walks it again.
 *
 * USAGE (on main; the box answers only Hetzner machines)
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/copy-r2-to-storage-box.mjs
 *        (default) plan: counts by group from the two ledgers; no R2 or box call
 *   … --apply [--group bph] [--units archive/<id>/,archived/<id>/] [--limit N]
 *   … --verify --units a/,b/   or   --verify --sample N [--group G]   reads back, writes nothing
 * Flags:  --stop-at-tb N (default 20.0): --apply starts no new folder once the ledger's
 *           done bytes, or the box's own `df` used bytes, reach N TB; exit code 4
 *         --concurrency N (folders in parallel, default 3)  --transfers N (rclone files in flight per
 *           folder, default 8)  --sftp-connections N (rclone ssh connections per folder, default 2)
 *           The box allows 10 simultaneous connections per account. Each folder holds its rclone
 *           connections, then one ssh at a time for the check: keep concurrency × (connections + 1) ≤ 9.
 *         --readback N (verify: objects per folder downloaded from the box and compared by
 *           SHA-256 with the bytes from R2; default 1)
 *         --box-root r2 | r2/_control/<x> (controls only; a non-default root needs --ledger)
 *         --ledger <jsonl> (default /mnt/HC_Volume_105839809/jobs/masters-box-1614/ledger.jsonl)
 *         --e2-ledger <jsonl> (default /mnt/HC_Volume_105839809/jobs/e2-copy-163/ledger.jsonl)
 *         --box-env <file> (default /root/.storage-box-masters.env: STORAGE_BOX_MASTERS_USER, _HOST)
 *         --box-name sl-masters-N (default sl-masters-1; any other needs its own --box-env and --ledger,
 *           and a ledger holding another box's lines is refused: ledgers are never shared)
 *         --units-file <jsonl> (instead of the e2 ledger; see WHICH FOLDERS)
 *         --skip-done-in <ledger>[,<ledger>] (other boxes' ledgers, read only; re-read every 200 folders)
 * Exit:   0 all walked folders done · 1 some failed (re-run resumes) · 2 usage · 3 env · 4 stopped at the cap
 *
 * Box host and user are read from the env file and scrubbed from every log line
 * (this repo is mirrored publicly); the box is called `sl-masters-1`.
 * R2 cost: one LIST per folder walked plus one GET per object copied (Class B,
 * $0.36/M after 10M free a month); --verify adds one GET per read-back object.
 */
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import { existsSync, mkdirSync, readFileSync, appendFileSync } from 'fs';
import { dirname } from 'path';
import { readEnvFile, listAll, fingerprintOf, pool } from '../lib/object-copy-helpers.mjs';
import { validateR2Key } from '../lib/r2-key.mjs';
import { parseUnitLedger } from '../lib/e2-copy-plan.mjs';
import {
  GROUPS, BOX_NAME as FIRST_BOX, BOX_ROOT, unitsFromE2Ledger, unitsFromFile, skipReason, doneByUnit, foreignBuckets, isBoxName,
  boxPathFor, dirsOf, parseHashOutput, parseStatOutput, isPlainMd5Etag, checkUnit, unitLedgerEntry, heldBytes,
} from '../lib/storage-box-copy-plan.mjs';

// ── args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const arg = (k, d) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
const has = (k) => argv.includes(k);
const JOB = '/mnt/HC_Volume_105839809/jobs/masters-box-1614';
const GROUP = arg('--group', 'all');
const MODE = has('--apply') ? 'apply' : has('--verify') ? 'verify' : 'plan';
const LIMIT = parseInt(arg('--limit', '0')) || 0;
const SAMPLE = parseInt(arg('--sample', '0')) || 0;
const CONC = parseInt(arg('--concurrency', '3')) || 3;
const TRANSFERS = parseInt(arg('--transfers', '8')) || 8;
const SFTP_CONNS = parseInt(arg('--sftp-connections', '2')) || 2;
const READBACK = parseInt(arg('--readback', '1'));
const ONLY_UNITS = arg('--units') ? arg('--units').split(',').filter(Boolean).map((u) => (u.endsWith('/') ? u : `${u}/`)) : null;
const LEDGER = arg('--ledger', `${JOB}/ledger.jsonl`);
const OBJECT_LEDGER = `${LEDGER}.objects`;
const E2_LEDGER = arg('--e2-ledger', '/mnt/HC_Volume_105839809/jobs/e2-copy-163/ledger.jsonl');
const BOX_ENV = arg('--box-env', '/root/.storage-box-masters.env');
const ROOT = arg('--box-root', BOX_ROOT);
const STOP_AT_BYTES = parseFloat(arg('--stop-at-tb', '20.0')) * 1e12;
const RCLONE = '/usr/local/bin/rclone';
const BOX_NAME = arg('--box-name', FIRST_BOX);
const UNITS_FILE = arg('--units-file');
const SKIP_IN = (arg('--skip-done-in') || '').split(',').filter(Boolean);

const usage = (why) => { console.error(`${why}\nsee the header of ${process.argv[1]}`); process.exit(2); };
if (has('--apply') && has('--verify')) usage('--apply and --verify are exclusive');
if (!UNITS_FILE && !(GROUP === 'all' || GROUPS.includes(GROUP))) usage(`--group must be one of ${GROUPS.join('|')}|all`);
if (!isBoxName(BOX_NAME)) usage(`--box-name must look like sl-masters-N, got ${BOX_NAME}`);
// A second box must never fall back to the first box's connection file or ledger.
if (BOX_NAME !== FIRST_BOX && !(has('--box-env') && has('--ledger'))) usage(`--box-name ${BOX_NAME} needs its own --box-env and --ledger`);
if (BOX_NAME === FIRST_BOX && has('--box-env') && BOX_ENV !== '/root/.storage-box-masters.env') usage('a non-default --box-env needs its --box-name');
if (SKIP_IN.includes(LEDGER)) usage('--skip-done-in cannot name this run\'s own --ledger');
if (ROOT !== BOX_ROOT) {
  try { boxPathFor('x/y', ROOT); } catch (e) { usage(e.message); }
  if (MODE === 'apply' && !has('--ledger')) usage('a control run (--box-root under r2/_control) must name its own --ledger');
}
if (MODE === 'verify' && !ONLY_UNITS && !SAMPLE) usage('--verify needs --units or --sample N');
if (MODE === 'apply' && SAMPLE) usage('--sample is for --verify');
if (CONC * (SFTP_CONNS + 1) > 9) usage(`--concurrency ${CONC} x (--sftp-connections ${SFTP_CONNS} + 1) is over 9: the box allows 10 connections per account`);

// ── stores ───────────────────────────────────────────────────────────────────
if (!process.env.R2_BUCKET_NAME || !process.env.R2_ACCOUNT_ID || !process.env.R2_ACCESS_KEY_ID) {
  console.error('R2_* missing — run with --env-file=/root/sourcelibrary/.env.production.local'); process.exit(3);
}
const R2 = {
  bucket: process.env.R2_BUCKET_NAME,
  client: new S3Client({
    region: 'auto', endpoint: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: process.env.R2_ACCESS_KEY_ID, secretAccessKey: process.env.R2_SECRET_ACCESS_KEY },
  }),
};
if (!existsSync(BOX_ENV)) { console.error(`${BOX_ENV} not found (Storage Box connection values)`); process.exit(3); }
const boxEnv = readEnvFile(BOX_ENV);
const BOX_USER = boxEnv.STORAGE_BOX_MASTERS_USER, BOX_HOST = boxEnv.STORAGE_BOX_MASTERS_HOST;
if (!BOX_USER || !BOX_HOST) { console.error(`${BOX_ENV} lacks STORAGE_BOX_MASTERS_USER or _HOST`); process.exit(3); }

/** Every line that can reach a log or an issue comment goes through this. */
const scrub = (s) => String(s ?? '').split(BOX_HOST).join(BOX_NAME).split(BOX_USER).join('<box-user>');
const log = (...a) => console.log(scrub(a.join(' ')));

// ── the box over ssh (restricted shell: no pipes, no redirects; globs work) ──
function run(cmd, args, { env, maxBytes = 256 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: env ?? process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = []; let n = 0, over = false;
    p.stdout.on('data', (c) => { n += c.length; if (n > maxBytes) { over = true; p.kill('SIGKILL'); } else out.push(c); });
    p.stderr.on('data', (c) => err.push(c));
    p.on('close', (code) => resolve({ code: over ? -1 : code, stdout: Buffer.concat(out), stderr: scrub(Buffer.concat(err).toString()).trim() }));
  });
}
async function ssh(remoteCmd, opts) {
  for (let attempt = 1; ; attempt++) {
    const r = await run('ssh', ['-p', '23', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=15',
      '-o', 'ServerAliveCountMax=4', `${BOX_USER}@${BOX_HOST}`, remoteCmd], opts);
    // 255 = ssh itself failed (connection refused at the 10-connection limit, network): retry. Other codes are the command's.
    if (r.code !== 255 || attempt >= 5) return r;
    await new Promise((res) => setTimeout(res, 2000 * 2 ** attempt));
  }
}
const SAFE = /^[A-Za-z0-9._\-/]+$/;
/** Quote a path for the box's shell; a name it cannot quote safely is left out (it then fails as missing). */
const quote = (p) => (p.includes("'") ? null : `'${p}'`);

/** sizes and box-computed MD5s for every file in the given R2 keys' directories, under `root`. */
async function boxFacts(keys, root) {
  const sizes = new Map(), md5s = new Map();
  const byDir = new Map();
  for (const k of keys) { const d = k.slice(0, k.lastIndexOf('/') + 1); if (!byDir.has(d)) byDir.set(d, []); byDir.get(d).push(k); }
  for (const d of dirsOf(keys)) {
    const files = byDir.get(d);
    const dirPath = boxPathFor(`${d}x`, root).slice(0, -1);
    const globbable = SAFE.test(dirPath) && files.every((k) => { const f = k.slice(d.length); return SAFE.test(f) && !f.startsWith('.'); });
    const targets = globbable ? [[`${dirPath}*`]] : chunk(files.map((k) => quote(boxPathFor(k, root))).filter(Boolean), 200);
    for (const t of targets) {
      // Exit status is ignored on purpose: a subdirectory in the glob makes md5sum exit 1. What
      // counts is the parsed output, and every expected key must be in it (checkUnit).
      const st = await ssh(`stat -c '%s|%n' ${t.join(' ')}`);
      if (st.code === 255) throw new Error(`ssh stat: ${st.stderr.slice(0, 200)}`);
      for (const [p, s] of parseStatOutput(st.stdout.toString())) sizes.set(p, s);
      const h = await ssh(`md5sum ${t.join(' ')}`);
      if (h.code === 255) throw new Error(`ssh md5sum: ${h.stderr.slice(0, 200)}`);
      for (const [p, m] of parseHashOutput(h.stdout.toString())) md5s.set(p, m);
    }
  }
  return { sizes, md5s };
}
const chunk = (xs, n) => { const out = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; };

async function boxUsedBytes() {
  const r = await ssh('df -B1');
  const line = r.stdout.toString().split('\n').find((l) => /\/home\s*$/.test(l));
  const f = line?.trim().split(/\s+/);
  return f ? { size: Number(f[1]), used: Number(f[2]) } : null;
}

// ── R2 bytes (multipart references and read-backs) ──────────────────────────
async function r2Bytes(o, { hashOnly = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await R2.client.send(new GetObjectCommand({ Bucket: R2.bucket, Key: o.key, IfMatch: o.etag }));
      const md5 = createHash('md5'), sha = createHash('sha256'); let n = 0; const parts = [];
      for await (const c of r.Body) { md5.update(c); sha.update(c); n += c.length; if (!hashOnly) parts.push(c); }
      return { size: n, md5: md5.digest('hex'), sha256: sha.digest('hex'), body: hashOnly ? null : Buffer.concat(parts) };
    } catch (e) {
      if (attempt >= 4 || e.$metadata?.httpStatusCode === 412) throw e;
      await new Promise((res) => setTimeout(res, 1000 * 2 ** attempt));
    }
  }
}
async function multipartRefs(objs) {
  const m = new Map();
  for (const o of objs) {
    if (isPlainMd5Etag(o.etag)) continue;
    const b = await r2Bytes(o, { hashOnly: true });
    if (b.size !== o.size) throw new Error(`${o.key}: read ${b.size} bytes from R2, listed ${o.size}`);
    m.set(o.key, b.md5);
  }
  return m;
}

// ── rclone R2 → box, remotes from env (no config file, nothing on the command line) ──
const rcloneEnv = {
  ...process.env,
  RCLONE_CONFIG_R2_TYPE: 's3', RCLONE_CONFIG_R2_PROVIDER: 'Cloudflare',
  RCLONE_CONFIG_R2_ACCESS_KEY_ID: process.env.R2_ACCESS_KEY_ID, RCLONE_CONFIG_R2_SECRET_ACCESS_KEY: process.env.R2_SECRET_ACCESS_KEY,
  RCLONE_CONFIG_R2_ENDPOINT: `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`, RCLONE_CONFIG_R2_NO_CHECK_BUCKET: 'true',
  RCLONE_CONFIG_SBOX_TYPE: 'sftp', RCLONE_CONFIG_SBOX_HOST: BOX_HOST, RCLONE_CONFIG_SBOX_USER: BOX_USER, RCLONE_CONFIG_SBOX_PORT: '23',
  RCLONE_CONFIG_SBOX_KEY_FILE: '/root/.ssh/id_ed25519', RCLONE_CONFIG_SBOX_KNOWN_HOSTS_FILE: '/root/.ssh/known_hosts',
  // Only the box's ed25519 host key is pinned in known_hosts for sl-masters-2; rclone otherwise offers
  // other host-key types first and reports "knownhosts: key mismatch" (#1818). Both boxes serve ed25519.
  RCLONE_CONFIG_SBOX_HOST_KEY_ALGORITHMS: 'ssh-ed25519',
  RCLONE_CONFIG_SBOX_MD5SUM_COMMAND: 'md5sum', RCLONE_CONFIG_SBOX_SHA1SUM_COMMAND: 'sha1sum', RCLONE_CONFIG_SBOX_SHELL_TYPE: 'unix',
  RCLONE_CONFIG: '/dev/null', // no config file: both remotes are defined by the variables above
};
async function rcloneCopy(unit) {
  // copy, never sync/move; --immutable: an existing box file that differs is an error, not an overwrite.
  return run(RCLONE, ['copy', `r2:${R2.bucket}/${unit}`, `sbox:${boxPathFor(unit.slice(0, -1), ROOT)}/`,
    '--immutable', '--size-only', '--use-server-modtime', '--s3-no-head-object',
    '--transfers', String(TRANSFERS), '--checkers', String(TRANSFERS), '--sftp-connections', String(SFTP_CONNS),
    // rclone's own after-upload hash runs one ssh `md5sum` per file (3x slower, measured on the trial);
    // the folder check below hashes every file on the box anyway, in one call per directory.
    '--sftp-disable-hashcheck',
    '--retries', '3', '--low-level-retries', '10', '--stats', '0', '--log-level', 'ERROR'], { env: rcloneEnv, maxBytes: 1e6 });
}

// ── ledgers ──────────────────────────────────────────────────────────────────
let e2Units;
if (UNITS_FILE) {
  if (!existsSync(UNITS_FILE)) { console.error(`units file ${UNITS_FILE} not found`); process.exit(3); }
  try { e2Units = unitsFromFile(readFileSync(UNITS_FILE, 'utf8')); } catch (e) { usage(e.message); }
  if (GROUP !== 'all') e2Units = e2Units.filter((u) => u.group === GROUP);
} else {
  if (!existsSync(E2_LEDGER)) { console.error(`e2 ledger ${E2_LEDGER} not found`); process.exit(3); }
  e2Units = unitsFromE2Ledger(readFileSync(E2_LEDGER, 'utf8'), { groups: GROUP === 'all' ? GROUPS : [GROUP] });
}
const e2ByUnit = new Map(e2Units.map((u) => [u.unit, u]));
const ledgerText = existsSync(LEDGER) ? readFileSync(LEDGER, 'utf8') : '';
const foreign = foreignBuckets(ledgerText, BOX_NAME);
if (foreign.length) usage(`${LEDGER} holds lines for ${foreign.join(', ')}, not ${BOX_NAME}: ledgers are never shared between boxes`);
const boxDone = parseUnitLedger(ledgerText);
let elsewhere = new Map();
const readElsewhere = () => {
  const m = new Map();
  for (const f of SKIP_IN) {
    if (!existsSync(f)) { console.error(`--skip-done-in ${f} not found`); process.exit(3); }
    for (const [u, e] of doneByUnit(parseUnitLedger(readFileSync(f, 'utf8')), BOX_NAME)) m.set(u, e);
  }
  elsewhere = m;
};
readElsewhere();
if (MODE === 'apply') mkdirSync(dirname(LEDGER), { recursive: true });
const writeUnit = (entry) => { if (MODE === 'apply') appendFileSync(LEDGER, JSON.stringify({ ts: new Date().toISOString(), ...entry }) + '\n'); };
const writeObjects = (passed) => {
  if (MODE !== 'apply' || !passed.length) return;
  const ts = new Date().toISOString();
  appendFileSync(OBJECT_LEDGER, passed.map((p) => JSON.stringify({ ts, bucket: BOX_NAME, ...p })).join('\n') + '\n');
};
const tb = (b) => (b / 1e12).toFixed(3);

// ── plan ─────────────────────────────────────────────────────────────────────
function selectUnits() {
  let units;
  if (ONLY_UNITS) {
    units = ONLY_UNITS.map((u) => e2ByUnit.get(u) ?? { unit: u, missing: true });
    const notE2 = units.filter((u) => u.missing).map((u) => u.unit);
    if (notE2.length && MODE === 'apply') usage(UNITS_FILE ? `not in ${UNITS_FILE}: ${notE2.join(', ')}` : `not done in the e2 ledger (the box takes only e2-done folders): ${notE2.join(', ')}`);
  } else if (SAMPLE) {
    const done = e2Units.filter((u) => boxDone.has(`${BOX_NAME}:${u.unit}`));
    for (let i = done.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [done[i], done[j]] = [done[j], done[i]]; }
    units = done.slice(0, SAMPLE);
  } else units = e2Units;
  return LIMIT ? units.slice(0, LIMIT) : units;
}

function summarizePlan() {
  const by = {};
  for (const u of e2Units) {
    const g = (by[u.group] ??= { folders: 0, bytes: 0, objects: 0, box_done_folders: 0, box_done_bytes: 0, done_elsewhere_folders: 0, done_elsewhere_bytes: 0 });
    g.folders++; g.bytes += u.bytes; g.objects += u.objects;
    const why = skipReason(u, { boxDone, boxName: BOX_NAME, elsewhere });
    if (why === 'ledger') { g.box_done_folders++; g.box_done_bytes += u.bytes; }
    if (why === 'elsewhere') { g.done_elsewhere_folders++; g.done_elsewhere_bytes += u.bytes; }
  }
  for (const g of Object.values(by)) { g.tb = tb(g.bytes); g.box_done_tb = tb(g.box_done_bytes); g.done_elsewhere_tb = tb(g.done_elsewhere_bytes); }
  return by;
}

// ── verify: read back, write nothing ─────────────────────────────────────────
async function verifyUnit(u, st) {
  const objs = (await listAll(R2, u.unit)).objects.sort((a, b) => (a.key < b.key ? -1 : 1));
  const fp = fingerprintOf(objs);
  const known = boxDone.get(`${BOX_NAME}:${u.unit}`);
  if (known && known.fingerprint !== fp) log(`  NOTE ${u.unit}: R2 listing changed since the box copy (ledger ${known.fingerprint.slice(0, 12)}, now ${fp.slice(0, 12)})`);
  const facts = await boxFacts(objs.map((o) => o.key), ROOT);
  const check = checkUnit(objs, { ...facts, r2ByteMd5: await multipartRefs(objs), root: ROOT });
  // Independent read-back: bytes downloaded from the box, SHA-256 against the bytes from R2.
  const sample = [...objs].sort(() => Math.random() - 0.5).slice(0, Math.max(0, READBACK));
  for (const o of sample) {
    const p = boxPathFor(o.key, ROOT);
    if (!quote(p)) { check.failed.push({ key: o.key, why: 'read-back: name cannot be quoted for the box shell' }); continue; }
    const fromBox = await ssh(`cat ${quote(p)}`, { maxBytes: 2 * 1024 ** 3 });
    if (fromBox.code !== 0) { check.failed.push({ key: o.key, why: `read-back: cat exit ${fromBox.code} ${fromBox.stderr.slice(0, 120)}` }); continue; }
    const boxSha = createHash('sha256').update(fromBox.stdout).digest('hex');
    const r2 = await r2Bytes(o, { hashOnly: true });
    if (fromBox.stdout.length !== r2.size || boxSha !== r2.sha256) check.failed.push({ key: o.key, why: `read-back SHA-256 box ${boxSha} (${fromBox.stdout.length} B) != R2 ${r2.sha256} (${r2.size} B)` });
    else { st.readback_ok++; log(`  read-back ${o.key}: ${r2.size} B, SHA-256 ${boxSha} on the box and on R2`); }
  }
  st.objects += objs.length; st.bytes += objs.reduce((a, o) => a + o.size, 0);
  st.objects_passed += check.passed.length;
  if (check.failed.length) {
    st.folders_failed++; st.objects_failed += check.failed.length;
    for (const f of check.failed.slice(0, 20)) log(`  VERIFY FAIL ${f.key}: ${f.why}`);
  } else log(`  verified ${u.unit} ${objs.length} objs under ${ROOT}/: size + box md5sum match R2`);
}

// ── apply: copy, check on the box, then ledger ───────────────────────────────
let held = heldBytes(boxDone, BOX_NAME);
let stopped = false;
async function applyUnit(u, st) {
  if (held >= STOP_AT_BYTES) {
    if (!stopped) log(`STOP: the box holds ${tb(held)} TB, at the ${tb(STOP_AT_BYTES)} TB stop (--stop-at-tb); no new folders started`);
    stopped = true; return;
  }
  const why = skipReason(u, { boxDone, boxName: BOX_NAME, elsewhere });
  if (why === 'ledger') { st.folders_done_in_ledger++; return; }
  if (why === 'elsewhere') { st.folders_done_elsewhere++; return; }
  const t = Date.now();
  let objs;
  try { objs = (await listAll(R2, u.unit)).objects.sort((a, b) => (a.key < b.key ? -1 : 1)); } catch (e) {
    st.folders_failed++; log(`  FAIL list ${u.unit}: ${e.message}`);
    writeUnit({ bucket: BOX_NAME, group: u.group, unit: u.unit, status: 'failed', error: `R2 list: ${scrub(e.message)}` }); return;
  }
  const bytes = objs.reduce((a, o) => a + o.size, 0);
  const fingerprint = fingerprintOf(objs);
  const base = { group: u.group, unit: u.unit, e2Fingerprint: u.fingerprint ?? null, fingerprint, objects: objs.length, bytes, boxName: BOX_NAME };
  if (u.fingerprint && fingerprint !== u.fingerprint) {
    st.folders_changed++; log(`  SKIP ${u.unit}: R2 listing changed since e2 verified it`);
    writeUnit(unitLedgerEntry({ ...base, check: null })); return;
  }
  for (const o of objs) { validateR2Key(o.key, 'copy-r2-to-storage-box'); if (!o.key.startsWith(u.unit)) throw new Error(`listing of ${u.unit} returned ${o.key}`); }
  held += bytes; // counted before the copy, so parallel folders cannot overshoot the stop together
  const rc = await rcloneCopy(u.unit);
  let check;
  if (rc.code !== 0) check = { ok: false, passed: [], failed: [{ key: u.unit, why: `rclone exit ${rc.code}: ${rc.stderr.split('\n').slice(-3).join(' | ').slice(0, 300)}` }] };
  else {
    try { check = checkUnit(objs, { ...(await boxFacts(objs.map((o) => o.key), ROOT)), r2ByteMd5: await multipartRefs(objs), root: ROOT }); }
    catch (e) { check = { ok: false, passed: [], failed: [{ key: u.unit, why: scrub(e.message) }] }; }
  }
  const entry = unitLedgerEntry({ ...base, check });
  if (entry.status === 'done') {
    writeObjects(check.passed); writeUnit(entry);
    st.folders_done++; st.objects_copied += objs.length; st.bytes_copied += bytes;
    log(`  ok ${u.unit} ${objs.length} objs ${(bytes / 1e9).toFixed(2)} GB ${((Date.now() - t) / 1000).toFixed(0)}s`);
  } else {
    held -= bytes;
    writeUnit(entry); st.folders_failed++; st.objects_failed += check.failed.length;
    for (const f of check.failed.slice(0, 5)) log(`  FAIL ${f.key}: ${f.why}`);
  }
}

// ── run ──────────────────────────────────────────────────────────────────────
log(`${UNITS_FILE ? `units file: ${e2Units.length} folders` : `e2 ledger: ${e2Units.length} done folders`} (${GROUP}); other boxes' ledgers: ${elsewhere.size} done; box ledger: ${boxDone.size} done; mode ${MODE}; box ${BOX_NAME} root ${ROOT}/`);
if (MODE === 'plan') {
  log(JSON.stringify(summarizePlan(), null, 1));
  log('plan only: no R2 or box call was made. --apply copies; --verify reads back.');
  process.exit(0);
}
const df0 = await boxUsedBytes();
if (!df0) { log('could not read the box df over ssh'); process.exit(3); }
log(`box df: ${tb(df0.used)} TB used of ${tb(df0.size)} TB; ledger says ${tb(held)} TB done; stop at ${tb(STOP_AT_BYTES)} TB`);
if (MODE === 'apply' && ROOT === BOX_ROOT) held = Math.max(held, df0.used);

const units = selectUnits();
const t0 = Date.now();
const stats = {};
for (const g of [...new Set(units.map((u) => u.group ?? 'named'))]) {
  const list = units.filter((u) => (u.group ?? 'named') === g);
  const st = stats[g] = MODE === 'verify'
    ? { group: g, mode: MODE, folders: list.length, objects: 0, bytes: 0, objects_passed: 0, objects_failed: 0, folders_failed: 0, readback_ok: 0 }
    : { group: g, mode: MODE, folders: list.length, folders_done_in_ledger: 0, folders_done_elsewhere: 0, folders_done: 0, folders_changed: 0, folders_failed: 0, objects_copied: 0, bytes_copied: 0, objects_failed: 0 };
  log(`[${g}] ${list.length} folders (${MODE})`);
  let n = 0;
  await pool(list, CONC, async (u) => {
    try { await (MODE === 'verify' ? verifyUnit(u, st) : applyUnit(u, st)); } catch (e) {
      st.folders_failed++; log(`  FAIL ${u.unit}: ${scrub(e.message)}`);
      if (MODE === 'apply') writeUnit({ bucket: BOX_NAME, group: u.group, unit: u.unit, status: 'failed', error: scrub(e.message).slice(0, 300) });
    }
    // Every 200 folders, re-read the box's own df so the stop also holds against bytes the ledger cannot see.
    if (MODE === 'apply' && ROOT === BOX_ROOT && ++n % 200 === 0) {
      const d = await boxUsedBytes(); if (d) held = Math.max(held, d.used);
      if (SKIP_IN.length) readElsewhere();
    }
  });
  st.seconds = Math.round((Date.now() - t0) / 1000);
  if (MODE === 'apply') { st.tb_copied = tb(st.bytes_copied); st.box_held_tb = tb(held); st.stopped_at_cap = stopped; }
  log(`[${g}] ${JSON.stringify(st)}`);
}
const failed = Object.values(stats).reduce((a, s) => a + s.folders_failed, 0);
if (MODE === 'verify') log(failed ? `VERIFY FAILED: ${failed} folder(s) did not match` : 'VERIFY PASSED: every object matched; nothing was written');
process.exit(stopped ? 4 : failed ? 1 : 0);
