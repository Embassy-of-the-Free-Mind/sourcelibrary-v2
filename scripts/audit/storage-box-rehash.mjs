#!/usr/bin/env node
/**
 * PRIOR ART: scripts/audit/moved-masters-agree.mjs (#1637, #2282) checks every moved folder's COUNT and BYTES on its
 *   box daily, never content. scripts/maintenance/copy-r2-to-storage-box.mjs --verify re-hashes against R2, which
 *   cannot be done once R2 has deleted the folder. scripts/maintenance/r2-delete-moved-masters.mjs hashes a folder on
 *   the box once, on the day it leaves R2; its `realBox` (ssh under the host-wide box lock) is reused here, not
 *   copied. Looked in scripts/audit, scripts/maintenance, scripts/lib and `git grep -n md5sum scripts`.
 *
 * storage-box-rehash — a rolling content check of the page-image masters on the Storage Boxes (#2282, parent #1613).
 * Once a folder's R2 copy is deleted, the box holds the only copy we keep. Each object was hashed by the box at copy
 * time and again the day its R2 copy was deleted, and never after. This asks the box to `md5sum` a slice of its
 * objects every run and compares with the MD5 recorded at copy time.
 *
 * READ ONLY. It runs `md5sum` and `stat` on the boxes and HEAD/LIST/GET in R2. It never writes to R2 or to a box,
 * except `control-put`, which writes one small control file under `r2/_control/` (the copy tool's scratch prefix).
 * It repairs nothing.
 *
 * EXPECTED MD5s: an index per box (`index`), from the copy ledgers' `<ledger>.objects` files (the MD5 the box
 * computed over its own copy, #1614 / #1818) and the R2 delete batches' `*.objects.tsv.gz` (the same facts, for
 * the folders that left R2). Last ledger line per key wins; a key whose sources disagree on the MD5 is counted
 * (`conflicts`) and the ledger's latest is used. A key with no usable MD5 is counted and reported every run
 * (`no_md5`), never skipped silently: it is hashed and its MD5 printed, but it cannot be judged. The index is
 * rebuilt when a source's size or mtime changes; a source that has gone (archived by disk-steward) keeps the index.
 *
 * ORDER, per box: the control file first (a positive control: it must hash to CONTROL_MD5, or the run is blind);
 * then RANDOM objects drawn from the whole index; then the SOLE copies (keys in a folder with a moved-masters marker,
 * i.e. gone from R2) from their own cursor, for `--sole-share` of the time; then the REST from theirs. Each cursor
 * walks the index in key order and wraps; a completed walk is a `pass` line in the ledger. A sole-copy pass starts at
 * most once every SOLE_MIN_PERIOD_DAYS (7, the snapshots' reach); time it does not need goes to the rest.
 *
 * CONNECTIONS. Every box call goes through realBox (r2-delete-moved-masters.mjs): `flock` on one lock file per box
 * account, host-wide, so this script and the delete tool never hold two connections to one account at once through
 * these tools. Calls are kept short (CALL_MAX_FILES / CALL_MAX_BYTES, about 15–40 s) and each is followed by a
 * pause, so a delete unit waiting on the lock gets it next. At the start of a run: if the #1614 copy tool is running
 * (up to 9 connections) the box is skipped for the run. Before each call: if this host already holds SAFE_SSH or more
 * ssh connections to the account (the account allows 10), it waits, then skips. Both say so in the ledger.
 *
 * ON A FINDING (an MD5 that differs, or an object the box no longer has, each confirmed by a second call): one
 * high-priority ntfy page per run naming each key (up to 5 in detail), its box, whether R2 still holds it, whether a
 * daily snapshot taken while it was last known good is still kept (7 kept, ~04:12Z), whether it is a sole copy, and
 * whether it is tier 0 (Glacier holds tier-0 masters only; its ledger is on gex45). Nothing else happens.
 *
 * FILES (--dir, default /mnt/HC_Volume_105839809/jobs/box-rehash; touched daily, so disk-steward never sees it idle)
 *   index-<box>.tsv   key \t size \t md5 \t ts \t source, sorted by key (LC_ALL=C)   manifest.json  its sources
 *   cursor.json       per box and phase: last key checked, pass number   ledger.jsonl  append-only: run, pass, finding
 * --state-dir (default /var/lib/sourcelibrary/storage-box-rehash): latest.json, written only by a run that measured
 *   both boxes (the product infrastructure/critical-activity.json watches), and state.json (the blind streak).
 *
 * EXIT  0 ran, every object checked matched · 1 ran, a confirmed mismatch or missing object (paged with --alert) ·
 *       2 could not run (no index, R2 unreachable, a box unreachable or yielded all run, the control failed).
 *       Three runs in a row that could not run page (--alert).
 *
 * USAGE (on main):
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/audit/storage-box-rehash.mjs index
 *   … run [--budget-min 420] [--sole-share 0.8] [--random 40] [--boxes sl-masters-1,sl-masters-2] [--alert] [--test]
 *        [--control-list <tsv>]   (key \t size \t md5 \t box: extra keys checked first; used by the proof)
 *   … measure --box sl-masters-2 [--seconds 120] [--sequential]   (md5sum rate over random objects, or consecutive
 *        keys from a random start as a run reads them; writes nothing but a ledger line)
 *   … control-put --box sl-masters-1                  (writes the control file under r2/_control/; the one write)
 *   … status                                           (index, cursors, pass times; no connection)
 */
import { spawnSync } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { boxPathFor, boxCheckTargets, parseHashOutput, parseStatOutput, CONTROL_ROOT } from '../lib/storage-box-copy-plan.mjs';
import { unitOfKey, STORES } from '../lib/moved-masters.mjs';

export const DEFAULT_DIR = '/mnt/HC_Volume_105839809/jobs/box-rehash';
export const DEFAULT_STATE_DIR = '/var/lib/sourcelibrary/storage-box-rehash';
export const COPY_LEDGERS = {
  'sl-masters-1': '/mnt/HC_Volume_105839809/jobs/masters-box-1614/ledger.jsonl.objects',
  'sl-masters-2': '/mnt/HC_Volume_105839809/jobs/masters-box2-1818/ledger.jsonl.objects',
};
/** Batch object lists (key \t size \t md5 \t box). In git for batches 1–2; batch 3's are release assets (README). */
export const BATCH_GLOBS = ['scripts/maintenance/r2-delete-batches', '/mnt/HC_Volume_105839809/jobs/box-rehash/batch-objects'];
/** Per box call. One ssh handshake costs ~3–6 s, so calls are as large as a short lock hold allows (override: --call-files, --call-mb). */
export const CALL_MAX_FILES = 1000;
export const CALL_MAX_BYTES = 1024 * 1024 * 1024;
export const CALL_PAUSE_MS = 2000;
export const CALL_LIMITS = { files: CALL_MAX_FILES, bytes: CALL_MAX_BYTES };
export const SAFE_SSH = 6;
/** Second reads per call group; a mass failure past this pages on its first read, marked unconfirmed (#2299 review). */
export const CONFIRM_MAX = 20;

/**
 * Confirmed findings a run wrote to the ledger as it found them (kind 'confirmed') but never reported, because the
 * run died before its 'run' line (timeout, reboot, OOM), or whose page was not delivered (`paged: false` on the run
 * line: no --alert, or ntfy refused or failed). The next run pages them. `carried` lines, written only after a
 * delivered page, mark them done.
 */
export function orphanFindings(lines) {
  const closed = new Set();
  for (const l of lines) {
    if (l.kind === 'run' && l.paged !== false) closed.add(`${l.run}|${l.box}`); // paged:false = found, page not delivered
    if (l.kind === 'carried') closed.add(`${l.of_run}|${l.box}`);
  }
  return lines.filter((l) => l.kind === 'confirmed' && !closed.has(`${l.run}|${l.box}`));
}

/** A rebuild must not drop a copy ledger the index was built from (archived away): its keys would leave the walk. */
export function lostLedgers(manifest, ledgerFiles, exists = fs.existsSync) {
  const had = new Set((manifest?.sources ?? []).filter((x) => !x.gone).map((x) => x.file));
  return ledgerFiles.filter((f) => had.has(f) && !exists(f));
}
export const BLIND_RUNS_PAGE = 3;
export const SNAPSHOTS_KEPT = 7;
/** A sole-copy pass starts at most this often; time it does not need goes to the rest (#2282). */
export const SOLE_MIN_PERIOD_DAYS = 7;
export const SNAPSHOT_UTC = { h: 4, m: 12 };
/** The control: one small file per box under r2/_control/ with known bytes. Its MD5 must come back exactly. */
export const CONTROL_KEY = 'rehash-2282/control.txt';
export const CONTROL_BODY = 'Storage Box re-hash control (#2282). This file is checked on every run; do not edit.\n';
export const CONTROL_MD5 = createHash('md5').update(CONTROL_BODY).digest('hex');
const MD5_RE = /^[0-9a-f]{32}$/;
/** The copy ledger's unit for any key: `<prefix>/<folder>/` (archived/, archive/, pages/, books/). */
export const folderOf = (key) => { const p = String(key).split('/'); return p.length > 2 ? `${p[0]}/${p[1]}/` : ''; };

// ── pure ─────────────────────────────────────────────────────────────────────
/**
 * `md5sum` stderr → Map path → message, for every error that is NOT "No such file" (an I/O error, permission
 * denied, is a directory). An object the box cannot read is a finding the walk moves past, never a stall (#2299 review).
 */
export function readErrorsFromStderr(stderr) {
  const out = new Map();
  for (const line of String(stderr ?? '').split('\n')) {
    const m = line.match(/^(?:\S*\/)?md5sum: '?(.+?)'?: (.+)$/);
    if (m && m[2] !== 'No such file or directory') out.set(m[1], m[2]);
  }
  return out;
}

/** `md5sum` stderr → Set of paths it reported as absent. */
export function missingFromStderr(stderr) {
  const out = new Set();
  for (const line of String(stderr ?? '').split('\n')) {
    // The Storage Box prints its full path (`/usr/bin/md5sum: …`, measured 2026-12-11); GNU prints `md5sum: …`.
    const m = line.match(/^(?:\S*\/)?md5sum: '?(.+?)'?: No such file or directory$/);
    if (m) out.add(m[1]);
  }
  return out;
}

/**
 * Items (in order) → call groups of at most `maxFiles` files and `maxBytes` bytes, each within one directory (the
 * box quotes one path per file, so a group may span folders, but grouping by directory keeps calls local).
 */
export function callGroups(items, { maxFiles = CALL_LIMITS.files, maxBytes = CALL_LIMITS.bytes } = {}) {
  const out = [];
  let g = [], b = 0;
  for (const it of items) {
    if (g.length && (g.length >= maxFiles || b + it.size > maxBytes)) { out.push(g); g = []; b = 0; }
    g.push(it); b += it.size;
  }
  if (g.length) out.push(g);
  return out;
}

/**
 * Compare the box's answers with the expected MD5s. → { ok: [], mismatch: [], missing: [], unanswered: [], noMd5: [] }
 * An object md5sum could not read (`errors`) is a mismatch with `got: null` and `err`, so it is confirmed and paged.
 */
export function judgeGroup(items, { md5s, missing, errors = new Map() }, root = 'r2') {
  const r = { ok: [], mismatch: [], missing: [], unanswered: [], noMd5: [] };
  for (const it of items) {
    const p = boxPathFor(it.key, it.root ?? root);
    const got = md5s.get(p);
    if (got === undefined) {
      if (missing.has(p)) r.missing.push(it);
      else if (errors.has(p)) r.mismatch.push({ ...it, got: null, err: errors.get(p) });
      else r.unanswered.push(it);
      continue;
    }
    if (!MD5_RE.test(it.md5 ?? '')) { r.noMd5.push({ ...it, got }); continue; }
    if (got === it.md5) r.ok.push(it); else r.mismatch.push({ ...it, got });
  }
  return r;
}

/** The daily snapshot times (~04:12Z) still kept at `now`, newest first. */
export function keptSnapshots(now, { kept = SNAPSHOTS_KEPT, at = SNAPSHOT_UTC } = {}) {
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), at.h, at.m);
  if (t > now) t -= 86400e3;
  return Array.from({ length: kept }, (_, i) => t - i * 86400e3);
}

/**
 * Can a kept snapshot still hold a good copy? `lastGood` (ms) is when the object was last verified on the box.
 * Assumes one change between then and now. → { verdict: 'likely'|'unknown', text }
 */
export function snapshotVerdict(lastGood, now) {
  const snaps = keptSnapshots(now);
  const iso = (t) => new Date(t).toISOString().slice(0, 16) + 'Z';
  const oldest = snaps[snaps.length - 1];
  if (!Number.isFinite(lastGood)) return { verdict: 'unknown', text: `last good check unknown; the oldest kept snapshot is ~${iso(oldest)}` };
  const before = snaps.filter((s) => s <= lastGood);
  if (before.length) {
    const s = before[0];
    return { verdict: 'likely', text: `likely: last verified good ${iso(lastGood)}, and the snapshot of ~${iso(s)} was taken before that; it is kept until ~${iso(s + SNAPSHOTS_KEPT * 86400e3)}` };
  }
  return { verdict: 'unknown', text: `unknown: last verified good ${iso(lastGood)}, before the oldest kept snapshot (~${iso(oldest)}); a snapshot holds a good copy only if the file changed after that` };
}

/** Is the sole-copy phase between passes (the last began under SOLE_MIN_PERIOD_DAYS ago and the next has not begun)? */
export function soleWaits(c, now) {
  if (!c || c.pass_started || c.after || !c.last_pass_started) return false;
  return now - Date.parse(c.last_pass_started) < SOLE_MIN_PERIOD_DAYS * 86400e3;
}

/** Next blind streak; page on the BLIND_RUNS_PAGE-th blind run in a row and after. */
export function nextStreak(prev, outcome) {
  const streak = outcome === 'blind' ? (Number(prev?.streak) || 0) + 1 : 0;
  return { streak, page: streak >= BLIND_RUNS_PAGE };
}

/**
 * The index merge over lines already sorted by key, then preference (ledger before batch, newest first):
 * `key \t prio \t seq \t size \t md5 \t ts \t src`. Emits one row per key (the first) and counts conflicts (another
 * source with a different valid MD5) and keys with no valid MD5.
 */
export function mergeSorted(lines, emit) {
  let cur = null, md5s = null;
  const stats = { keys: 0, conflicts: 0, no_md5: 0, conflict_sample: [] };
  const flush = () => {
    if (!cur) return;
    stats.keys++;
    if (!MD5_RE.test(cur.md5)) stats.no_md5++;
    if (md5s.size > 1) { stats.conflicts++; if (stats.conflict_sample.length < 20) stats.conflict_sample.push({ key: cur.key, md5s: [...md5s] }); }
    emit(cur);
  };
  for (const line of lines) {
    if (!line) continue;
    const [key, , , size, md5, ts, src] = line.split('\t');
    if (cur && key === cur.key) { if (MD5_RE.test(md5)) md5s.add(md5); continue; }
    flush();
    cur = { key, size: Number(size), md5, ts, src };
    md5s = new Set(MD5_RE.test(md5) ? [md5] : []);
  }
  flush();
  return stats;
}

// ── files ────────────────────────────────────────────────────────────────────
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(obj, null, 1)}\n`);
  fs.renameSync(tmp, file);
}
const appendLine = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, `${JSON.stringify(obj)}\n`); };
const indexFile = (dir, box) => path.join(dir, `index-${box}.tsv`);

function batchFiles() {
  const out = [];
  for (const d of BATCH_GLOBS) {
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) if (f.endsWith('.objects.tsv.gz') || f.endsWith('.objects.tsv')) out.push(path.join(d, f));
  }
  return out.sort();
}
const sourceFacts = (files) => files.map((f) => { try { const s = fs.statSync(f); return { file: f, size: s.size, mtime: s.mtimeMs }; } catch { return { file: f, gone: true }; } });

/** Does the index need a rebuild? Only when a source that still exists changed or a new one appeared. */
export function indexStale(manifest, facts) {
  if (!manifest?.sources) return true;
  const was = new Map(manifest.sources.map((s) => [s.file, s]));
  return facts.some((f) => !f.gone && (!was.has(f.file) || was.get(f.file).size !== f.size || was.get(f.file).mtime !== f.mtime));
}

async function* linesOf(file) {
  let stream = fs.createReadStream(file, { highWaterMark: 1 << 20 });
  if (file.endsWith('.gz')) stream = stream.pipe(zlib.createGunzip());
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

async function buildIndex(dir, log) {
  fs.mkdirSync(dir, { recursive: true });
  const t0 = Date.now();
  const raw = Object.fromEntries(STORES.map((b) => [b, fs.createWriteStream(path.join(dir, `raw-${b}.tsv`))]));
  const write = (box, s) => { if (raw[box] && !raw[box].write(s)) return new Promise((r) => raw[box].once('drain', r)); return null; };
  let seq = 0;
  const counts = {};
  const ledgers = Object.entries(COPY_LEDGERS);
  for (const [box, file] of ledgers) {
    if (!fs.existsSync(file)) { log(`  ${box}: copy ledger ${file} is gone (archived?)`); continue; }
    for await (const line of linesOf(file)) {
      if (!line.trim()) continue;
      let e; try { e = JSON.parse(line); } catch { counts[`${box}:unparsable`] = (counts[`${box}:unparsable`] ?? 0) + 1; continue; }
      if (!e?.key || e.bucket !== box) continue;
      seq++;
      const w = write(box, `${e.key}\t1\t${String(seq).padStart(10, '0')}\t${e.size}\t${e.md5 ?? ''}\t${e.ts ?? ''}\tcopy\n`);
      if (w) await w;
      counts[`${box}:copy`] = (counts[`${box}:copy`] ?? 0) + 1;
    }
  }
  const batches = batchFiles();
  for (const file of batches) {
    for await (const line of linesOf(file)) {
      if (!line.trim()) continue;
      const [key, size, md5, box] = line.split('\t');
      if (!STORES.includes(box)) continue;
      seq++;
      const w = write(box, `${key}\t0\t${String(seq).padStart(10, '0')}\t${size}\t${(md5 ?? '').toLowerCase()}\t\t${path.basename(file)}\n`);
      if (w) await w;
      counts[`${box}:batch`] = (counts[`${box}:batch`] ?? 0) + 1;
    }
  }
  await Promise.all(Object.values(raw).map((s) => new Promise((r) => s.end(r))));
  const stats = {};
  for (const box of STORES) {
    const rawF = path.join(dir, `raw-${box}.tsv`), sorted = path.join(dir, `sorted-${box}.tsv`);
    // key asc; then ledger (1) before batch (0); then the newest line first
    const s = spawnSync('sort', ['-t', '\t', '-k1,1', '-k2,2r', '-k3,3r', '-S', '1G', '-T', dir, '-o', sorted, rawF], { env: { ...process.env, LC_ALL: 'C' }, stdio: ['ignore', 'inherit', 'inherit'] });
    if (s.status !== 0) throw new Error(`sort failed for ${box}: exit ${s.status}`);
    fs.rmSync(rawF);
    const out = fs.createWriteStream(`${indexFile(dir, box)}.tmp`);
    const perUnit = new Map();
    const st = await mergeFile(sorted, out, perUnit);
    await new Promise((r) => out.end(r));
    st.uncovered = await uncoveredFolders(box, perUnit);
    fs.renameSync(`${indexFile(dir, box)}.tmp`, indexFile(dir, box));
    fs.rmSync(sorted);
    stats[box] = st;
    if (counts[`${box}:unparsable`]) log(`  ${box}: ${counts[`${box}:unparsable`]} copy-ledger line(s) did not parse: their objects are not in the index (the uncovered count below catches a done folder they leave short)`);
    log(`  ${box}: ${st.keys} keys, ${(st.bytes / 1e12).toFixed(3)} TB, ${st.no_md5} with no MD5, ${st.conflicts} with sources that disagree; folders the copy ledger calls done with objects missing from the objects file: ${st.uncovered.folders} (${st.uncovered.objects} objects)`);
  }
  const manifest = { built_at: new Date().toISOString(), seconds: Math.round((Date.now() - t0) / 1000), sources: sourceFacts([...Object.values(COPY_LEDGERS), ...batches]), lines: counts, stats };
  writeJson(path.join(dir, 'manifest.json'), manifest);
  return manifest;
}

async function mergeFile(sorted, out, perUnit = new Map()) {
  let bytes = 0;
  const pending = [];
  const emit = (r) => {
    bytes += r.size; pending.push(`${r.key}\t${r.size}\t${r.md5}\t${r.ts}\t${r.src}\n`);
    const u = folderOf(r.key); perUnit.set(u, (perUnit.get(u) ?? 0) + 1);
  };
  // mergeSorted is synchronous over an iterable; feed it in chunks cut at a key boundary so a key never splits.
  const total = { keys: 0, conflicts: 0, no_md5: 0, conflict_sample: [] };
  const add = (st) => { total.keys += st.keys; total.conflicts += st.conflicts; total.no_md5 += st.no_md5; for (const c of st.conflict_sample) if (total.conflict_sample.length < 20) total.conflict_sample.push(c); };
  let buf = [];
  for await (const line of linesOf(sorted)) {
    buf.push(line);
    if (buf.length >= 200000) {
      const lastKey = buf[buf.length - 1].split('\t', 1)[0];
      let cut = buf.length;
      while (cut > 0 && buf[cut - 1].split('\t', 1)[0] === lastKey) cut--;
      if (cut === 0) continue;
      add(mergeSorted(buf.slice(0, cut), emit));
      buf = buf.slice(cut);
      if (!out.write(pending.splice(0).join(''))) await new Promise((r) => out.once('drain', r));
    }
  }
  add(mergeSorted(buf, emit));
  out.write(pending.splice(0).join(''));
  return { ...total, bytes };
}

/**
 * Objects the box holds with NO recorded MD5 at all: a folder the copy ledger marks `done` with more objects than
 * the index has keys for it (an objects-file line that was never written). Counted and listed, never skipped.
 */
async function uncoveredFolders(box, perUnit) {
  const unitLedger = COPY_LEDGERS[box]?.replace(/\.objects$/, '');
  if (!unitLedger || !fs.existsSync(unitLedger)) return { folders: null, objects: null, why: `${unitLedger} is gone: coverage not checked`, sample: [] };
  const last = new Map();
  for await (const line of linesOf(unitLedger)) {
    if (!line.includes('"unit"')) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e?.bucket === box && e.unit) last.set(e.unit, e);
  }
  const short = [];
  for (const [unit, e] of last) if (e.status === 'done' && Number(e.objects) > (perUnit.get(unit) ?? 0)) short.push({ unit, objects: Number(e.objects), indexed: perUnit.get(unit) ?? 0 });
  return { folders: short.length, objects: short.reduce((a, x) => a + x.objects - x.indexed, 0), sample: short.slice(0, 20) };
}

/** Scan the index for up to `maxBytes` of rows after `after` (key order) that pass `keep`; wraps once. */
async function collect(file, { after, keep, maxBytes, maxItems = Infinity }) {
  const out = [];
  let bytes = 0, wrapped = false, reachedEnd = false;
  const take = async (from, until) => {
    for await (const line of linesOf(file)) {
      const tab = line.indexOf('\t');
      const key = line.slice(0, tab);
      if (from !== null && key <= from) continue;
      if (until !== null && key > until) return true;
      if (!keep(key)) continue;
      const [, size, md5, ts, src] = line.split('\t');
      out.push({ key, size: Number(size), md5, ts, src });
      bytes += Number(size);
      if (bytes >= maxBytes || out.length >= maxItems) return true;
    }
    return false;
  };
  const stopped = await take(after ?? null, null);
  if (!stopped) {
    reachedEnd = true;
    if (after) { wrapped = true; await take(null, after); }
  }
  return { items: out, bytes, reachedEnd, wrapped };
}

/** `n` rows drawn at random byte offsets of the index. */
function randomRows(file, n) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const out = new Map();
    const buf = Buffer.alloc(4096);
    for (let i = 0; i < n * 3 && out.size < n && size > 0; i++) {
      const off = randomInt(0, size);
      const got = fs.readSync(fd, buf, 0, buf.length, off);
      const s = buf.subarray(0, got).toString('utf8');
      const a = s.indexOf('\n');
      const b = a < 0 ? -1 : s.indexOf('\n', a + 1);
      if (b < 0) continue;
      const [key, size2, md5, ts, src] = s.slice(a + 1, b).split('\t');
      if (key) out.set(key, { key, size: Number(size2), md5, ts, src });
    }
    return [...out.values()];
  } finally { fs.closeSync(fd); }
}

// ── box ──────────────────────────────────────────────────────────────────────
function sshCountTo(user, host) {
  const r = spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
  return String(r.stdout ?? '').split('\n').filter((l) => /^ssh\b/.test(l) && l.includes(`${user}@${host}`)).length;
}
/** node processes running a script whose path matches `re` (not shells or sessions that merely mention it). */
export const nodeScriptLines = (psText, re) => String(psText ?? '').split('\n').filter((l) => /^\S*\bnode\s/.test(l) && re.test(l));
const procRunning = (re) => nodeScriptLines(spawnSync('ps', ['-eo', 'args'], { encoding: 'utf8' }).stdout, re);

async function openBox(boxName) {
  const { realBox } = await import('../maintenance/r2-delete-moved-masters.mjs');
  const b = realBox(boxName);
  /** md5sum the items; → { md5s: Map(path → hex), missing: Set(path) }. Throws when ssh itself failed. */
  const hash = async (items, root = 'r2') => {
    const byDir = new Map();
    for (const it of items) {
      const p = boxPathFor(it.key, it.root ?? root);
      const d = p.slice(0, p.lastIndexOf('/') + 1);
      if (!byDir.has(d)) byDir.set(d, []);
      byDir.get(d).push(p.slice(d.length));
    }
    const args = [];
    for (const [d, names] of byDir) for (const t of boxCheckTargets(d, names, { chunkSize: 100000, globMax: 0 })) args.push(...t);
    const r = await b.ssh(`md5sum ${args.join(' ')}`, { maxBytes: 64 * 1024 * 1024 });
    if (r.code === 255 || r.code === null || r.code < 0) throw new Error(`ssh md5sum: exit ${r.code} ${String(r.stderr).slice(0, 160)}`);
    return { md5s: parseHashOutput(r.stdout.toString()), missing: missingFromStderr(r.stderr), errors: readErrorsFromStderr(r.stderr) };
  };
  const stat = async (p) => {
    const r = await b.ssh(`stat -c '%s|%n' '${p}'`, { maxBytes: 1 << 20 });
    if (r.code === 255 || r.code === null || r.code < 0) throw new Error(`ssh stat: exit ${r.code}`);
    const got = parseStatOutput(r.stdout.toString()).get(p);
    if (got !== undefined) return got;
    if (/No such file or directory/.test(String(r.stderr))) return null; // absent, said so
    throw new Error(`stat gave neither a size nor "No such file": ${String(r.stderr).slice(0, 120)}`);
  };
  return { name: boxName, user: b.user, host: b.host, hash, stat, ssh: b.ssh };
}

// ── run ──────────────────────────────────────────────────────────────────────
async function listMovedUnitsR2() {
  const { listMovedMarkers, loadStores } = await import('../lib/master-read.mjs');
  const got = await listMovedMarkers({ stores: loadStores() });
  if (!got) throw new Error('R2 is not configured on this box: cannot tell which folders left R2');
  return got.units;
}

async function rehashBox(box, ctx) {
  const { dir, budgetMs, soleShare, randomN, moved, cursors, log, ledger, runId, controls, deadlineAt } = ctx;
  const cur = (cursors[box] ??= { sole: { after: null, pass: 1, pass_started: null }, rest: { after: null, pass: 1, pass_started: null }, rate_mb_s: null });
  const res = { box, objects: 0, bytes: 0, ok: 0, mismatch: [], missing: [], noMd5: [], unhashable: 0, unhashableKeys: [], calls: 0, phases: {}, yielded: null, blind: null, control: null, deleteUnits: [] };
  const t0 = Date.now();
  const until = Math.min(t0 + budgetMs, deadlineAt);
  let b;
  try { b = await openBox(box); } catch (e) { res.blind = e.message; return res; }
  const copyJob = procRunning(/copy-r2-to-storage-box\.mjs/);
  if (copyJob.length) { res.yielded = `the #1614 copy tool is running (${copyJob.length} process(es); it holds up to 9 connections)`; return res; }
  res.deleteUnits = procRunning(/r2-delete-moved-masters\.mjs/).length;

  const gate = async () => {
    for (let i = 0; i < 10; i++) {
      const n = sshCountTo(b.user, b.host);
      if (n < SAFE_SSH) return true;
      log(`  ${box}: ${n} ssh connections from this host already (limit here ${SAFE_SSH} of the account's 10); waiting`);
      await new Promise((r) => setTimeout(r, 30_000));
    }
    return false;
  };
  const confirm = async (found) => {
    const sure = { mismatch: [], missing: [], unanswered: [] };
    let n = 0;
    for (const it of found.mismatch) {
      if (n++ >= CONFIRM_MAX) { sure.mismatch.push({ ...it, unconfirmed: true }); continue; }
      const again = await b.hash([it], it.root);
      const p = boxPathFor(it.key, it.root ?? 'r2');
      const g = again.md5s.get(p);
      if (g && !MD5_RE.test(it.md5 ?? '')) { log(`  ${box}: ${it.key} read on the second try (${g}); it has no recorded MD5, so not a finding`); continue; }
      if (g && g !== it.md5) sure.mismatch.push({ ...it, got: g, size_now: await b.stat(p) });
      else if (g === it.md5) log(`  ${box}: ${it.key} matched on the second read (first read ${it.got}); not a finding`);
      else if (again.missing.has(p) && (await b.stat(p)) === null) sure.missing.push(it);
      else if (again.errors?.has(p)) sure.mismatch.push({ ...it, got: null, err: again.errors.get(p), size_now: await b.stat(p) });
      else sure.unanswered.push(it); // the second read said nothing: not an answer, so the run is blind
    }
    for (const it of found.missing) {
      if (n++ >= CONFIRM_MAX) { sure.missing.push({ ...it, unconfirmed: true }); continue; }
      const p = boxPathFor(it.key, it.root ?? 'r2');
      if ((await b.stat(p)) === null) sure.missing.push(it);
      else log(`  ${box}: ${it.key} answered stat on the second call; not a finding`);
    }
    return sure;
  };
  /** → 'done' (every item answered), 'time' (stopped at `stopAt`), 'fail' (res.blind or res.yielded says why) */
  const check = async (items, phase, stopAt = until) => {
    const ph = (res.phases[phase] ??= { objects: 0, bytes: 0, last: null });
    for (const g of callGroups(items)) {
      if (Date.now() > stopAt && phase !== 'control') return 'time';
      if (!(await gate())) { res.yielded = `this host held ${SAFE_SSH}+ ssh connections to ${box} for 5 min`; return 'fail'; }
      const quotable = g.filter((it) => !boxPathFor(it.key, it.root ?? 'r2').includes("'"));
      for (const it of g) if (!quotable.includes(it)) { res.unhashable += 1; if (res.unhashableKeys.length < 20) res.unhashableKeys.push(it.key); }
      let ans;
      try { ans = await b.hash(quotable); } catch (e) { res.blind = e.message; return 'fail'; }
      res.calls++;
      const j = judgeGroup(quotable, ans);
      if (j.unanswered.length) { res.blind = `${j.unanswered.length} object(s) got no answer from md5sum (e.g. ${j.unanswered[0].key})`; return 'fail'; }
      let sure = { mismatch: [], missing: [], unanswered: [] };
      if (j.mismatch.length || j.missing.length) {
        try { sure = await confirm(j); } catch (e) { res.blind = `second read: ${e.message}`; return 'fail'; }
      }
      // On the ledger now, before the cursor moves past them: a run that dies later cannot lose them (orphanFindings).
      for (const x of [...sure.mismatch, ...sure.missing]) appendLine(ledger, { at: new Date().toISOString(), run: runId, kind: 'confirmed', box, phase, key: x.key, size: x.size, md5: x.md5, got: x.got ?? null, err: x.err || undefined, ts: x.ts, src: x.src, unconfirmed: x.unconfirmed || undefined, test: ctx.test || undefined });
      res.mismatch.push(...sure.mismatch.map((x) => ({ ...x, phase })));
      res.missing.push(...sure.missing.map((x) => ({ ...x, phase })));
      if (sure.unanswered.length) { res.blind = `${sure.unanswered.length} object(s) mismatched on the first read and got no answer on the second (e.g. ${sure.unanswered[0].key})`; return 'fail'; }
      res.noMd5.push(...j.noMd5);
      res.ok += j.ok.length;
      const nb = g.reduce((a, x) => a + x.size, 0);
      res.objects += g.length; res.bytes += nb; ph.objects += g.length; ph.bytes += nb; ph.last = g[g.length - 1].key;
      if (phase === 'sole' || phase === 'rest') { cur[phase].after = ph.last; writeJson(path.join(dir, 'cursor.json'), cursors); }
      await new Promise((r) => setTimeout(r, CALL_PAUSE_MS));
    }
    return 'done';
  };

  // 1. control: must hash to CONTROL_MD5 (the wiring works), and every extra control-list key is judged as usual.
  const ctl = { key: CONTROL_KEY, size: CONTROL_BODY.length, md5: CONTROL_MD5, root: CONTROL_ROOT };
  try {
    const a = await b.hash([ctl], CONTROL_ROOT);
    const got = a.md5s.get(boxPathFor(CONTROL_KEY, CONTROL_ROOT));
    res.control = got === CONTROL_MD5 ? 'ok' : `control ${CONTROL_ROOT}/${CONTROL_KEY} hashed to ${got ?? 'nothing'}, expected ${CONTROL_MD5}`;
    if (res.control !== 'ok') { res.blind = res.control; return res; }
  } catch (e) { res.blind = `control: ${e.message}`; return res; }
  const extra = controls.filter((c) => c.box === box);
  if (extra.length && (await check(extra.map((c) => ({ ...c, root: CONTROL_ROOT })), 'control')) === 'fail') return res;

  const file = indexFile(dir, box);
  // 2. random draw from everything
  if (randomN > 0 && (await check(randomRows(file, randomN), 'random')) === 'fail') return res;
  // 3. sole copies, then 4. the rest; each slice sized from the last measured rate, with room to spare
  const rate = (cur.rate_mb_s ?? 30) * 1e6;
  const soleMs = Math.max(0, (until - Date.now()) * soleShare);
  for (const phase of ['sole', 'rest']) {
    const left = until - Date.now();
    if (left <= 0) break;
    const stopAt = Date.now() + (phase === 'sole' ? Math.min(left, soleMs) : left);
    const keep = phase === 'sole' ? (k) => moved.has(unitOfKey(k) ?? '') : (k) => !moved.has(unitOfKey(k) ?? '');
    const c = cur[phase];
    if (phase === 'sole' && soleWaits(c, Date.now())) {
      log(`  ${box}: sole-copy pass ${c.pass - 1} ended ${c.last_pass_ended}; the next starts ${SOLE_MIN_PERIOD_DAYS} days after the last one began. Its time goes to the rest.`);
      continue;
    }
    if (!c.pass_started) c.pass_started = new Date().toISOString();
    const slice = await collect(file, { after: c.after, keep, maxBytes: Math.max(64e6, (rate * (stopAt - Date.now())) / 1000 * 1.3) });
    // after a wrap, the slice continues from the start of the index: those items open the next pass
    const wrapAt = slice.wrapped ? slice.items.findIndex((it) => it.key <= c.after) : -1;
    const first = wrapAt > -1 ? slice.items.slice(0, wrapAt) : slice.items;
    const got = await check(first, phase, stopAt);
    if (got === 'fail') return res;
    const hadAny = first.length > 0 || c.after !== null;
    if (got === 'done' && slice.reachedEnd && hadAny) {
      appendLine(ledger, { at: new Date().toISOString(), run: runId, kind: 'pass', box, phase, pass: c.pass, started: c.pass_started, ended: new Date().toISOString() });
      log(`  ${box}: ${phase} pass ${c.pass} complete (started ${c.pass_started})`);
      c.last_pass_started = c.pass_started; c.last_pass_ended = new Date().toISOString();
      c.pass += 1; c.pass_started = null; c.after = null;
      writeJson(path.join(dir, 'cursor.json'), cursors);
      if (phase === 'sole' && soleWaits(c, Date.now())) continue;
      c.pass_started = new Date().toISOString();
      if (wrapAt > -1 && (await check(slice.items.slice(wrapAt), phase, stopAt)) === 'fail') return res;
    }
  }
  const secs = (Date.now() - t0) / 1000;
  if (res.bytes > 256e6 && secs > 60) cur.rate_mb_s = Math.round((res.bytes / 1e6 / secs) * 10) / 10;
  writeJson(path.join(dir, 'cursor.json'), cursors);
  return res;
}

async function findingFacts(f, box, moved) {
  const facts = { key: f.key, box, what: f.err ? `the box cannot read it: md5sum says "${String(f.err).slice(0, 120)}" (${f.md5} recorded)`
    : f.got ? `MD5 ${f.got} on the box, ${f.md5} recorded (${f.src}${f.ts ? `, ${f.ts}` : ''})`
    : f.unconfirmed ? 'not on the box (md5sum says no such file)' : 'not on the box (md5sum and stat both say no such file)' };
  if (f.unconfirmed) facts.what += ` (first read only: more than ${CONFIRM_MAX} findings in one call, so not read twice)`;
  facts.sole = moved.has(unitOfKey(f.key) ?? '') ? 'yes: its folder has left R2' : 'no: R2 should still hold it';
  try {
    const { loadStores } = await import('../lib/master-read.mjs');
    const r2 = loadStores().r2;
    const h = await r2.head(f.key);
    facts.r2 = h === 'absent' ? 'no' : `yes (${h.size} bytes${h.size === f.size ? ', the recorded size' : `, recorded ${f.size}`})`;
  } catch (e) { facts.r2 = `unknown (${e.message.slice(0, 80)})`; }
  const lastGood = Date.parse(f.ts || '') || NaN;
  facts.snapshots = snapshotVerdict(lastGood, Date.now()).text;
  try {
    const id = (unitOfKey(f.key) ?? '').split('/')[1];
    const { MongoClient, ObjectId } = await import('mongodb');
    const mc = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10_000 });
    await mc.connect();
    try {
      const or = [{ id }, { _id: id }];
      if (/^[0-9a-f]{24}$/.test(id)) or.push({ _id: new ObjectId(id) });
      const book = await mc.db(process.env.MONGODB_DB || 'bookstore').collection('books').findOne({ $or: or }, { projection: { 'image_source.provider': 1, visible: 1 } });
      const { TIER0_PROVIDERS } = await import('../maintenance/r2-delete-moved-masters.mjs');
      const p = book?.image_source?.provider;
      facts.tier0 = !book ? 'no books record' : TIER0_PROVIDERS.includes(p) ? `yes (${p}): Glacier holds tier-0 masters; its ledger is on gex45 (/root/jobs/cold-copy/ledger.jsonl)` : `no (${p ?? 'no provider'}): Glacier holds tier-0 only, so not there`;
    } finally { await mc.close(); }
  } catch (e) { facts.tier0 = `unknown (${e.message.slice(0, 80)})`; }
  return facts;
}

/** → true only when the topic answered 2xx. A refusal or a network error is logged and returns false, never throws. */
async function ntfy(title, body, test, log = console.log) {
  try {
    const { ntfyPost } = await import('../lib/ntfy-send.mjs');
    const r = await ntfyPost(null, { method: 'POST', headers: { Title: test ? `TEST (ignore): ${title}` : title, Priority: 'high', Tags: test ? 'test_tube' : 'rotating_light' }, body, signal: AbortSignal.timeout(15_000) },
      { src: 'storage-box-rehash' });
    if (r?.ok) return true;
    log(`PAGE NOT DELIVERED: ntfy answered ${r?.status ?? 'nothing'}`);
  } catch (e) { log(`PAGE NOT DELIVERED: ${e.message}`); }
  return false;
}

async function run(argv, log) {
  const opt = (k, d) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
  const dir = opt('--dir', DEFAULT_DIR), stateDir = opt('--state-dir', DEFAULT_STATE_DIR);
  const alert = argv.includes('--alert'), test = argv.includes('--test');
  const boxes = opt('--boxes', STORES.join(',')).split(',').filter(Boolean);
  const budgetMs = Number(opt('--budget-min', '420')) * 60e3;
  const soleShare = Math.min(1, Math.max(0, Number(opt('--sole-share', '0.8'))));
  const randomN = parseInt(opt('--random', '40'), 10) || 0;
  const ledger = path.join(dir, 'ledger.jsonl');
  const runId = new Date().toISOString();
  const controls = [];
  if (opt('--control-list')) {
    for (const line of fs.readFileSync(opt('--control-list'), 'utf8').split('\n')) {
      if (!line.trim() || line.startsWith('#')) continue;
      const [key, size, md5, box] = line.split('\t');
      controls.push({ key, size: Number(size), md5, box, src: 'control-list' });
    }
  }
  const blind = async (why) => {
    const st = nextStreak(readJson(path.join(stateDir, 'state.json')), 'blind');
    writeJson(path.join(stateDir, 'state.json'), { at: new Date().toISOString(), streak: st.streak, last_error: String(why).slice(0, 300) });
    appendLine(ledger, { at: new Date().toISOString(), run: runId, kind: 'blind', why: String(why).slice(0, 300), streak: st.streak });
    log(`could not run: ${why}`);
    if (st.page && alert) await ntfy(`Storage Box re-hash blind: ${st.streak} runs in a row`, `scripts/audit/storage-box-rehash.mjs could not check the masters on the boxes on ${st.streak} runs in a row. Last: ${String(why).slice(0, 200)} (#2282)`, test);
    return 2;
  };

  for (const box of boxes) if (!fs.existsSync(indexFile(dir, box))) return blind(`no index for ${box} in ${dir}: run \`index\` first`);
  const manifest = readJson(path.join(dir, 'manifest.json'));
  if (indexStale(manifest, sourceFacts([...Object.values(COPY_LEDGERS), ...batchFiles()]))) {
    const lost = lostLedgers(manifest, Object.values(COPY_LEDGERS));
    if (lost.length) return blind(`a source changed, but a rebuild would drop ${lost.join(', ')} (gone since the index was built, archived?): every object R2 still holds would leave the walk. Restore it, or rebuild by hand with \`index\` knowing that`);
    log('a source of the expected MD5s changed: rebuilding the index');
    await buildIndex(dir, log);
  }
  let moved;
  try { moved = await listMovedUnitsR2(); } catch (e) { return blind(`R2 moved-masters list: ${e.message}`); }
  const cursors = readJson(path.join(dir, 'cursor.json'), {});
  const deadlineAt = Date.now() + budgetMs + 20 * 60e3;
  for (const box of boxes) {
    const u = readJson(path.join(dir, 'manifest.json'))?.stats?.[box]?.uncovered;
    log(`${box}: objects on the box with no recorded MD5 (not in the copy ledger's objects file, so never judged): ${u?.objects ?? 'unknown'}${u?.folders ? ` in ${u.folders} folder(s), e.g. ${u.sample?.[0]?.unit}` : ''}${u?.why ? ` (${u.why})` : ''}`);
  }
  log(`${runId}: ${moved.size} folder(s) have left R2; boxes ${boxes.join(', ')}; ${budgetMs / 60e3} min per box, sole copies ${Math.round(soleShare * 100)}% of it`);
  const results = await Promise.all(boxes.map((box) => rehashBox(box, { dir, budgetMs, soleShare, randomN, moved, cursors, log, ledger, runId, controls, deadlineAt, test })));

  const findings = [];
  // Confirmed findings from a run that died before reporting them (orphanFindings): page them with this run's.
  const ledgerLines = fs.existsSync(ledger) ? fs.readFileSync(ledger, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }) : [];
  const orphans = orphanFindings(ledgerLines).filter((o) => o.run !== runId && !!o.test === !!test);
  for (const o of orphans) {
    const facts = await findingFacts(o, o.box, moved);
    facts.what += ` (found by run ${o.run}, which stopped before it reported, or whose page was not delivered)`;
    findings.push(facts);
    log(`  FINDING (carried from ${o.run}) ${o.box} ${o.key}: ${facts.what}`);
  }
  const runLines = [];
  for (const r of results) {
    const line = { at: new Date().toISOString(), run: runId, kind: 'run', box: r.box, objects: r.objects, bytes: r.bytes, ok: r.ok, mismatch: r.mismatch.length, missing: r.missing.length, no_md5: r.noMd5.length,
      unhashable: r.unhashable, unhashable_keys: r.unhashableKeys, calls: r.calls, phases: r.phases, control: r.control, yielded: r.yielded, blind: r.blind, delete_units_running: r.deleteUnits, rate_mb_s: cursors[r.box]?.rate_mb_s ?? null, cursors: cursors[r.box] ?? null, test: test || undefined };
    runLines.push(line);
    log(`${r.box}: ${r.objects} objects, ${(r.bytes / 1e9).toFixed(1)} GB in ${r.calls} calls; ok ${r.ok}, mismatch ${r.mismatch.length}, missing ${r.missing.length}, no recorded MD5 ${r.noMd5.length}; control ${r.control}${r.yielded ? `; YIELDED: ${r.yielded}` : ''}${r.blind ? `; BLIND: ${r.blind}` : ''}; ${r.deleteUnits} delete-tool process(es) sharing the box; phases ${JSON.stringify(r.phases)}`);
    for (const x of r.noMd5) log(`  ${r.box}: ${x.key} has no recorded MD5 (box says ${x.got})`);
    if (r.unhashable) log(`  ${r.box}: NOT CHECKED: ${r.unhashable} object(s) whose key cannot be quoted for the box shell, e.g. ${r.unhashableKeys.join(', ')}`);
    for (const f of [...r.mismatch, ...r.missing]) {
      const facts = await findingFacts(f, r.box, moved);
      appendLine(ledger, { at: new Date().toISOString(), run: runId, kind: 'finding', phase: f.phase, ...facts, test: test || undefined });
      findings.push(facts);
      log(`  FINDING ${r.box} ${f.key}: ${facts.what}; sole copy ${facts.sole}; R2 ${facts.r2}; snapshots ${facts.snapshots}; tier 0 ${facts.tier0}`);
    }
  }
  // Paged first; then the 'run' lines (paged:false keeps this run's findings open) and the 'carried' lines (only
  // after a delivered page), so a finding is closed only once someone was told (#2299 review).
  let paged = null;
  if (findings.length && alert) {
    const sole = findings.filter((f) => f.sole.startsWith('yes')).length;
    const body = findings.slice(0, 5).map((f) => `${f.key} on ${f.box}: ${f.what}. Sole copy: ${f.sole}. R2 holds it: ${f.r2}. Snapshot: ${f.snapshots}. Tier 0: ${f.tier0}.`).join('\n\n')
      + `${findings.length > 5 ? `\n\n…and ${findings.length - 5} more in ${ledger}` : ''}\n\nNothing was repaired.${sole ? ' Start no new R2 delete wave until this is understood (#2230).' : ''} (#2282)`;
    paged = await ntfy(`Storage Box masters changed or missing: ${findings.length} object(s)${sole ? `, ${sole} sole cop${sole === 1 ? 'y' : 'ies'}` : ''}`, body, test, log);
  } else if (findings.length) paged = false;
  for (const line of runLines) appendLine(ledger, (line.mismatch || line.missing) && paged !== null ? { ...line, paged } : line);
  if (paged) for (const key of new Set(orphans.map((o) => `${o.run}|${o.box}`))) { const [ofRun, box] = key.split('|'); appendLine(ledger, { at: new Date().toISOString(), run: runId, kind: 'carried', of_run: ofRun, box }); }
  if (findings.length && !paged) log(`findings stay open on the ledger: the next run${alert ? '' : ' with --alert'} pages them`);
  const blindBoxes = results.filter((r) => r.blind || r.yielded);
  const summary = { at: new Date().toISOString(), run: runId, boxes: results.map((r) => ({ box: r.box, objects: r.objects, bytes: r.bytes, mismatch: r.mismatch.length, missing: r.missing.length, no_md5: r.noMd5.length, control: r.control, yielded: r.yielded, blind: r.blind, unhashable: r.unhashable })), findings: findings.length };
  if (!test && !controls.length) {
    if (!blindBoxes.length) { writeJson(path.join(stateDir, 'latest.json'), summary); writeJson(path.join(stateDir, 'state.json'), { at: summary.at, streak: 0 }); }
  }
  if (findings.length) return 1;
  if (blindBoxes.length) return test || controls.length ? 2 : blind(blindBoxes.map((r) => `${r.box}: ${r.blind ?? r.yielded}`).join('; '));
  return 0;
}

async function measure(argv, log) {
  const opt = (k, d) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
  const dir = opt('--dir', DEFAULT_DIR), box = opt('--box');
  const seconds = Number(opt('--seconds', '120'));
  if (!STORES.includes(box)) throw new Error(`--box must be one of ${STORES.join(', ')}`);
  const b = await openBox(box);
  // --sequential: a run's real shape (consecutive keys, folder by folder) from a random start; default: random objects
  const seq = argv.includes('--sequential');
  const rows = seq
    ? (await collect(indexFile(dir, box), { after: randomRows(indexFile(dir, box), 1)[0]?.key ?? null, keep: () => true, maxBytes: 20e9, maxItems: 30000 })).items
    : randomRows(indexFile(dir, box), 4000);
  const t0 = Date.now();
  let bytes = 0, n = 0, calls = 0;
  for (const g of callGroups(rows)) {
    if (Date.now() - t0 > seconds * 1000) break;
    const c0 = Date.now();
    const a = await b.hash(g);
    calls++;
    const j = judgeGroup(g, a);
    bytes += j.ok.reduce((s, x) => s + x.size, 0) + j.mismatch.reduce((s, x) => s + x.size, 0);
    n += j.ok.length + j.mismatch.length;
    if (j.mismatch.length || j.missing.length) log(`  note: ${j.mismatch.length} mismatch, ${j.missing.length} missing in this sample (confirm with run)`);
    log(`  call ${calls}: ${g.length} objects, ${(g.reduce((s, x) => s + x.size, 0) / 1e6).toFixed(0)} MB in ${((Date.now() - c0) / 1000).toFixed(1)} s`);
  }
  const secs = (Date.now() - t0) / 1000;
  const out = { at: new Date().toISOString(), kind: 'measure', mode: seq ? 'sequential' : 'random', box, objects: n, bytes, seconds: Math.round(secs), mb_s: Math.round((bytes / 1e6 / secs) * 10) / 10, calls, delete_units_running: procRunning(/r2-delete-moved-masters\.mjs/).length };
  appendLine(path.join(dir, 'ledger.jsonl'), out);
  log(JSON.stringify(out));
  return 0;
}

async function controlPut(argv, log) {
  const opt = (k, d) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
  const box = opt('--box');
  if (!STORES.includes(box)) throw new Error(`--box must be one of ${STORES.join(', ')}`);
  const target = boxPathFor(CONTROL_KEY, CONTROL_ROOT);
  if (!target.startsWith(`${CONTROL_ROOT}/`)) throw new Error('control path escaped r2/_control');
  const { realBox, BOX_LOCK_WAIT_S } = await import('../maintenance/r2-delete-moved-masters.mjs');
  const b = realBox(box);
  const tmp = path.join(process.env.TMPDIR || '/tmp', `rehash-control-${process.pid}.txt`);
  fs.writeFileSync(tmp, CONTROL_BODY);
  const dirs = target.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/')).filter((d) => d.startsWith(CONTROL_ROOT));
  const batch = [...dirs.map((d) => `-mkdir ${d}`), `put ${tmp} ${target}`].join('\n');
  const r = spawnSync('flock', ['-w', String(BOX_LOCK_WAIT_S), b.lock, 'sftp', '-P', '23', '-o', 'BatchMode=yes', '-b', '-', `${b.user}@${b.host}`], { input: `${batch}\n`, encoding: 'utf8' });
  fs.rmSync(tmp, { force: true });
  if (r.status !== 0) throw new Error(`sftp exit ${r.status}: ${b.scrub(r.stderr).slice(0, 200)}`);
  const a = await (await openBox(box)).hash([{ key: CONTROL_KEY, size: CONTROL_BODY.length, md5: CONTROL_MD5, root: CONTROL_ROOT }], CONTROL_ROOT);
  log(`${box}: wrote ${target} (${CONTROL_BODY.length} bytes); box md5 ${a.md5s.get(target)}, expected ${CONTROL_MD5}`);
  return a.md5s.get(target) === CONTROL_MD5 ? 0 : 1;
}

function status(argv, log) {
  const opt = (k, d) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
  const dir = opt('--dir', DEFAULT_DIR);
  log(JSON.stringify({ manifest: readJson(path.join(dir, 'manifest.json')), cursors: readJson(path.join(dir, 'cursor.json')) }, null, 1));
  return 0;
}

async function main() {
  const argv = process.argv.slice(2);
  const o = (k) => { const i = argv.indexOf(k); return i > -1 ? Number(argv[i + 1]) : NaN; };
  if (o('--call-files') > 0) CALL_LIMITS.files = o('--call-files');
  if (o('--call-mb') > 0) CALL_LIMITS.bytes = o('--call-mb') * 1024 * 1024;
  const log = (s) => console.log(s);
  const cmd = argv[0];
  if (cmd === 'index') { const m = await buildIndex((() => { const i = argv.indexOf('--dir'); return i > -1 ? argv[i + 1] : DEFAULT_DIR; })(), log); log(JSON.stringify(m.stats)); return 0; }
  if (cmd === 'run') return run(argv, log);
  if (cmd === 'measure') return measure(argv, log);
  if (cmd === 'control-put') return controlPut(argv, log);
  if (cmd === 'status') return status(argv, log);
  console.error('usage: storage-box-rehash.mjs index | run [--alert] [--test] | measure --box X | control-put --box X | status (see the header)');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then((c) => { process.exitCode = c; }).catch((e) => { console.error(`could not run: ${e.stack || e.message}`); process.exitCode = 2; });
}
