#!/usr/bin/env node
/**
 * Count key-shaped strings in session records, by kind and by place. Never emits a value.
 *
 * PRIOR ART: .gitleaks.toml + .github/workflows/security-scan.yml (v3 #496) scan git, not
 * the boxes' session records, and gitleaks prints the match by design. The laptop's
 * `credscan.sh` (thirteen shapes, counts only) and `secret-lover scrub` (exact Keychain
 * values) are described in the ops plan, security/2026-11-22-transcript-credential-scrub-plan.md
 * section 4: neither runs on the boxes, the first misses most of our vendors, the second
 * only knows values now in the Keychain and skips files over 200 MB. The shapes here are
 * that plan's step 1(d). scripts/audit/hidden-meta-scan.mjs and friends are unrelated scans.
 *
 * WHY (#1730). Nothing scanned the boxes' session records (89 GB on 2026-11-22) for
 * credentials, so nobody knew how many sat there or of which kinds, and the rest of the
 * plan (rotate, redact, backups) could not be decided.
 *
 * THE ONE RULE. Whoever runs this prints its output into a session record, which is
 * one of the places it scans. So nothing a match contains ever leaves this process:
 * not the value, a prefix, a suffix, a length beside a path, a file path below a place
 * root, an error message from a read. The kind of a hit is the label of the pattern
 * that matched. Errors are reported by `err.code` only. Values live only as a salted
 * HMAC in memory (for distinct counts, and to count "matches a value in an env file on
 * this box", which is read in place and hashed the same way). The salt is random per
 * run and never written, so the hashes cannot be compared across runs or boxes.
 * tests/unit/session-record-key-scan.test.ts proves it with invented fixtures.
 *
 * NOT IN SCOPE. It changes nothing (read-only), sends nothing anywhere, and never tries
 * a value against a service. It has no list of values to skip.
 *
 * Usage:
 *   nice -n 19 ionice -c3 node scripts/audit/session-record-key-scan.mjs \
 *     [--default-places] [--place "label=/dir/or/file"]... [--env-file PATH]... \
 *     --out report.json [--md table.md] [--box NAME] [--progress-every N]
 *
 * --default-places adds every place in the plan's section 3 that exists on this box
 * (Claude session records, other Claude state, the text mirror, job logs, scratch,
 * shell history); an absent one is listed as absent, not silently dropped.
 * Files are streamed in pieces with an overlap longer than the longest pattern, so there
 * is no size cap. A file is skipped only as binary (NUL in its first 8 KB), compressed
 * (gzip/zip/zstd/xz/bzip2 magic; their contents are NOT scanned, and the count says so),
 * symlink (not followed), special, or by read error code; every skip is counted.
 */
import { createReadStream, openSync, readSync, closeSync, lstatSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHmac, randomBytes } from 'node:crypto';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Longest possible match is well under this (JWT 3x2000+, bearer 1000, others <600).
export const OVERLAP = 8192;
const READ_CHUNK = 1 << 20;

// Shared tails. `Q` is an optional quote that may be JSON-escaped any number of times.
const Q = String.raw`\\*["']?`;
const ASSIGN = String.raw`${Q}\s*[=:]\s*${Q}`;

/**
 * kind  : the only thing ever reported about a hit.
 * re    : global regex; named group `v` (if any) is the value hashed for distinct counts.
 * lb    : the match must not follow a letter or digit (an escaped \n, \r, \t is fine,
 *         since a .jsonl line holds a newline as backslash-n).
 * mixed : the value must contain both a letter and a digit.
 */
export const PATTERNS = [
  { kind: 'JWT', lb: true, re: /eyJ[A-Za-z0-9_-]{10,2000}\.eyJ[A-Za-z0-9_-]{10,2000}\.[A-Za-z0-9_-]{10,2000}/g },
  { kind: 'AWS key id', lb: true, re: /(?:AKIA|ASIA)[0-9A-Z]{16}(?![0-9A-Za-z])/g },
  { kind: 'AWS signing key', re: new RegExp(String.raw`aws_secret_access_key${ASSIGN}(?<v>[A-Za-z0-9/+]{40})(?![A-Za-z0-9/+])`, 'gi') },
  { kind: 'Anthropic API key', lb: true, re: /sk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{20,300}/g },
  { kind: 'Anthropic OAuth token', lb: true, re: /sk-ant-(?:oat|ort)\d{2}-[A-Za-z0-9_-]{20,300}/g },
  { kind: 'OpenAI key', lb: true, re: /sk-(?:(?:proj|svcacct|admin)-[A-Za-z0-9_-]{20,300}|[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20})/g },
  { kind: 'Google API key', lb: true, re: /AIza[0-9A-Za-z_-]{35}(?![0-9A-Za-z_-])/g },
  { kind: 'Google OAuth token', lb: true, re: /(?:ya29\.[0-9A-Za-z_-]{20,2000}|GOCSPX-[0-9A-Za-z_-]{28}|1\/\/0[0-9A-Za-z_-]{40,512})/g },
  { kind: 'GitHub token', lb: true, re: /(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,255})/g },
  { kind: 'Database URL password', re: /(?:postgres(?:ql)?|mongodb(?:\+srv)?|mysql|mariadb|rediss?|amqps?):\/\/[^\s:/@"'\\<>]{1,128}:(?<v>[^\s@/"'\\<>${}]{3,256})@/g },
  { kind: 'Private key block', re: /-----BEGIN (?:[A-Z0-9]+ ){0,3}PRIVATE KEY(?: BLOCK)?-----(?:\\[nr]|\s){1,8}[A-Za-z0-9+/=_-]{40}/g },
  { kind: 'Vercel token', lb: true, re: /vc[pkiar]_[A-Za-z0-9]{24,100}(?![A-Za-z0-9])/g },
  { kind: 'Supabase key', lb: true, re: /(?:sbp_[a-f0-9]{40}|sb_secret_[A-Za-z0-9_-]{20,100})(?![A-Za-z0-9])/g },
  { kind: 'Hetzner token', re: new RegExp(String.raw`(?:HCLOUD|HETZNER)[A-Z0-9_]{0,40}${ASSIGN}(?<v>[A-Za-z0-9]{64})(?![A-Za-z0-9])`, 'gi') },
  { kind: 'Cloudflare token', re: new RegExp(String.raw`(?:CLOUDFLARE|CF)_[A-Z0-9_]{0,40}(?:TOKEN|KEY)${ASSIGN}(?<v>[A-Za-z0-9_-]{37,64})(?![A-Za-z0-9_-])`, 'gi') },
  { kind: 'Resend key', lb: true, re: /re_[A-Za-z0-9]{8}_[A-Za-z0-9]{20,32}(?![A-Za-z0-9])/g },
  { kind: 'Replicate token', lb: true, re: /r8_[A-Za-z0-9]{37}(?![A-Za-z0-9])/g },
  { kind: 'Hugging Face token', lb: true, re: /hf_[A-Za-z0-9]{34,40}(?![A-Za-z0-9])/g },
  { kind: 'ntfy token', lb: true, re: /tk_[a-z0-9]{29}(?![a-z0-9])/g },
  { kind: 'npm token', lb: true, re: /npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])/g },
  { kind: 'Stripe live key', lb: true, re: /(?:sk|rk)_live_[A-Za-z0-9]{24,99}(?![A-Za-z0-9])/g },
  { kind: 'Slack token', lb: true, re: /xox[abposr]-[A-Za-z0-9-]{10,200}/g },
  { kind: 'HTTP auth header (bearer)', lb: true, mixed: true, re: /[Bb]earer\s{1,4}(?<v>[A-Za-z0-9._~+/-]{20,1000}=*)/g },
  { kind: 'NAME=value (credential-named)', lb: true, mixed: true,
    re: new RegExp(String.raw`[A-Z0-9_]{0,64}(?:KEY|TOKEN|SECRET|PASSWORD|PASS)[A-Z0-9_]{0,64}${ASSIGN}(?<v>[A-Za-z0-9_\-+/.=~]{16,512})`, 'g') },
];

const isAlnum = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

// True when position i in s starts a token (not glued to a preceding letter/digit).
function leftBoundaryOk(s, i) {
  if (i === 0) return true;
  if (!isAlnum(s.charCodeAt(i - 1))) return true;
  // `\n`, `\r`, `\t` escapes inside a JSON string.
  const p = s[i - 1];
  return (p === 'n' || p === 'r' || p === 't') && i >= 2 && s[i - 2] === '\\';
}
const isMixed = (v) => /[A-Za-z]/.test(v) && /[0-9]/.test(v);

// Salt is per process and never leaves it.
const SALT = randomBytes(32);
export const digest = (v) => createHmac('sha256', SALT).update(v).digest('base64').slice(0, 22);

function newKindTally() {
  return { files: 0, hits: 0, distinct: new Set(), hits_matching_env_value: 0, distinct_matching_env_value: new Set() };
}
export function newTally() {
  return { kinds: new Map(), files: 0, bytes: 0, skipped: {}, files_with_any_hit: 0 };
}
function kindOf(tally, kind) {
  let k = tally.kinds.get(kind);
  if (!k) { k = newKindTally(); tally.kinds.set(kind, k); }
  return k;
}

/**
 * Scan one buffer. Count matches whose end lies in [from, buf.length), or up to and
 * including buf.length when `final`. A match touching the end of a non-final buffer is
 * left for the next one, which re-reads it through the overlap.
 */
function scanBuffer(buf, from, final, onHit) {
  for (const p of PATTERNS) {
    p.re.lastIndex = 0;
    let m;
    while ((m = p.re.exec(buf)) !== null) {
      const end = m.index + m[0].length;
      if (end < from) continue;
      if (!final && end >= buf.length) continue;
      if (p.lb && !leftBoundaryOk(buf, m.index)) { p.re.lastIndex = m.index + 1; continue; }
      const v = m.groups?.v ?? m[0];
      if (p.mixed && !isMixed(v)) continue;
      onHit(p.kind, v);
    }
  }
}

/**
 * Scan a readable stream of text. Values go to the tally only as digests. Any stream
 * error is rethrown as a fresh Error carrying only a code, never the original message.
 */
export async function scanStream(stream, tally, opts = {}) {
  const envDigests = opts.envDigests ?? new Set();
  const seenInFile = new Set();
  const onHit = (kind, v) => {
    const k = kindOf(tally, kind);
    const d = digest(v);
    k.hits++;
    k.distinct.add(d);
    if (envDigests.has(d)) { k.hits_matching_env_value++; k.distinct_matching_env_value.add(d); }
    if (!seenInFile.has(kind)) { seenInFile.add(kind); k.files++; }
  };
  let carry = '';
  try {
    for await (const chunk of stream) {
      const s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      tally.bytes += Buffer.byteLength(s);
      const buf = carry + s;
      scanBuffer(buf, carry.length, false, onHit);
      carry = buf.length > OVERLAP ? buf.slice(buf.length - OVERLAP) : buf;
    }
  } catch (e) {
    throw codeOnlyError(e);
  }
  // Final pass: only the matches the last buffer left because they touched its end.
  scanBuffer(carry, carry.length, true, onHit);
  if (seenInFile.size) tally.files_with_any_hit++;
  tally.files++;
}

function codeOnlyError(e) {
  const code = (e && typeof e.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.code)) ? e.code : 'READ_ERROR';
  const err = new Error(`read failed (${code})`);
  err.code = code;
  err.stack = `Error: read failed (${code})`;
  return err;
}

function sniff(path) {
  const fd = openSync(path, 'r');
  try {
    const b = Buffer.alloc(8192);
    const n = readSync(fd, b, 0, 8192, 0);
    const h = b.subarray(0, n);
    if (n >= 2 && h[0] === 0x1f && h[1] === 0x8b) return 'compressed';
    if (n >= 4 && h.readUInt32LE(0) === 0xfd2fb528) return 'compressed';
    if (n >= 4 && h[0] === 0x50 && h[1] === 0x4b && h[2] === 3 && h[3] === 4) return 'compressed';
    if (n >= 6 && h[0] === 0xfd && h[1] === 0x37 && h[2] === 0x7a && h[3] === 0x58) return 'compressed';
    if (n >= 3 && h[0] === 0x42 && h[1] === 0x5a && h[2] === 0x68) return 'compressed';
    if (h.includes(0)) return 'binary';
    return null;
  } finally {
    closeSync(fd);
  }
}

const bump = (tally, why) => { tally.skipped[why] = (tally.skipped[why] ?? 0) + 1; };

/** Scan one file into the tally. Returns { skipped } with a reason code, never a path. */
export async function scanFile(path, tally, opts = {}) {
  try {
    const why = sniff(path);
    if (why) { bump(tally, why); return { skipped: why }; }
    await scanStream(createReadStream(path, { encoding: 'utf8', highWaterMark: READ_CHUNK }), tally, opts);
    return { skipped: null };
  } catch (e) {
    const code = codeOnlyError(e).code;
    bump(tally, code);
    return { skipped: code };
  }
}

/** Walk a place root (dir or file) without following symlinks. */
async function scanRoot(root, tally, opts, progress, exclude) {
  const stack = [resolve(root)];
  while (stack.length) {
    const p = stack.pop();
    if (exclude.has(p)) { bump(tally, 'excluded_own_output'); continue; }
    let st;
    try { st = lstatSync(p); } catch (e) { bump(tally, codeOnlyError(e).code); continue; }
    if (st.isSymbolicLink()) { bump(tally, 'symlink'); continue; }
    if (st.isDirectory()) {
      let names;
      try { names = readdirSync(p); } catch (e) { bump(tally, 'dir_' + codeOnlyError(e).code); continue; }
      for (const n of names) stack.push(join(p, n));
      continue;
    }
    if (!st.isFile()) { bump(tally, 'special'); continue; }
    await scanFile(p, tally, opts);
    progress();
  }
}

// Places from the plan's section 3, the union over all four boxes. Labels are classes,
// never file paths below them.
function defaultPlaces() {
  const homeClaude = [];
  try {
    for (const n of readdirSync('/root')) if (n.startsWith('.claude')) homeClaude.push(join('/root', n));
  } catch { /* /root unreadable: every claude place shows as absent */ }
  const projects = homeClaude.filter((p) => existsSync(join(p, 'projects'))).map((p) => join(p, 'projects'));
  const other = [];
  for (const p of homeClaude) {
    let st;
    try { st = lstatSync(p); } catch { continue; }
    if (st.isFile()) { other.push(p); continue; }
    if (!st.isDirectory()) continue;
    try { for (const n of readdirSync(p)) if (n !== 'projects') other.push(join(p, n)); } catch { other.push(p); }
  }
  const mnt = [];
  try { for (const n of readdirSync('/mnt')) mnt.push(join('/mnt', n, 'claude-projects')); } catch { /* none */ }
  return [
    { label: 'claude projects', roots: [...projects, '/data/scratch/sl/claude-projects', ...mnt] },
    { label: 'claude other state', roots: other },
    { label: 'text mirror', roots: ['/root/claude-text-mirror'] },
    { label: 'job logs', roots: ['/var/log/sourcelibrary/claude-jobs', '/data/scratch/sl/logs', '/root/claude-jobs', '/data/scratch/sl/claude-jobs'] },
    { label: 'scratch', roots: ['/data/scratch/sl/jobs', '/root/jobs', '/tmp'] },
    { label: 'shell history', roots: ['/root/.bash_history', '/root/.zsh_history'] },
  ];
}

/** Hash every value in an env file (and the password inside a URL value). Read in place. */
export function envDigestsFrom(paths) {
  const out = new Set();
  let files = 0, values = 0;
  for (const p of paths) {
    let text;
    try { text = readFileSync(p, 'utf8'); files++; } catch { continue; }
    for (const line of text.split('\n')) {
      const m = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=\s*(.*)$/.exec(line);
      if (!m) continue;
      let v = m[1].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (v.length < 8) continue;
      out.add(digest(v)); values++;
      const u = /^[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:([^\s@/]+)@/i.exec(v);
      if (u && u[1].length >= 3) {
        out.add(digest(u[1]));
        try { out.add(digest(decodeURIComponent(u[1]))); } catch { /* not encoded */ }
      }
    }
  }
  return { digests: out, files, values };
}

function plain(tally) {
  const kinds = {};
  for (const [k, v] of [...tally.kinds.entries()].sort()) {
    kinds[k] = {
      files: v.files, hits: v.hits, distinct: v.distinct.size,
      hits_matching_env_value: v.hits_matching_env_value,
      distinct_matching_env_value: v.distinct_matching_env_value.size,
    };
  }
  return { files_scanned: tally.files, bytes_scanned: tally.bytes, files_with_any_hit: tally.files_with_any_hit, skipped: tally.skipped, kinds };
}

function markdown(report) {
  const L = [];
  L.push(`# Key-shaped strings in session records: ${report.box}`, '');
  L.push(`Scanned ${report.finished_at} by scripts/audit/session-record-key-scan.mjs (#1730). Counts only: no value, prefix or file path below a place is recorded anywhere.`);
  L.push(`Env files hashed for "matches a value in use here": ${report.env.files} (${report.env.values} values).`, '');
  L.push('A string can match more than one kind (a JWT in an auth header counts under both), so kind rows do not sum to a total.', '');
  for (const [label, pl] of Object.entries(report.places)) {
    L.push(`## ${label}`, '');
    L.push(`Roots present: ${pl.roots_present.length}; absent: ${pl.roots_absent.length}. Files scanned: ${pl.files_scanned}, ${(pl.bytes_scanned / 1e9).toFixed(2)} GB; files with any hit: ${pl.files_with_any_hit}.`);
    const sk = Object.entries(pl.skipped);
    L.push(`Skipped: ${sk.length ? sk.map(([k, n]) => `${k} ${n}`).join(', ') : 'none'}.`, '');
    const rows = Object.entries(pl.kinds);
    if (!rows.length) { L.push('No key-shaped strings.', ''); continue; }
    L.push('| Kind | Files | Hits | Distinct values | Hits matching an env value here | Distinct matching |', '|---|---:|---:|---:|---:|---:|');
    for (const [k, v] of rows) L.push(`| ${k} | ${v.files} | ${v.hits} | ${v.distinct} | ${v.hits_matching_env_value} | ${v.distinct_matching_env_value} |`);
    L.push('');
  }
  return L.join('\n');
}

function usage(code) {
  process.stderr.write('usage: session-record-key-scan.mjs [--default-places] [--place label=path]... [--env-file path]... --out report.json [--md table.md] [--box name] [--progress-every N]\n');
  process.exit(code);
}

export async function main(argv) {
  const places = [];
  const envFiles = [];
  let out = null, md = null, box = null, progressEvery = 5000, defaults = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { if (i + 1 >= argv.length) usage(2); return argv[++i]; };
    if (a === '--default-places') defaults = true;
    else if (a === '--place') {
      const s = next();
      const eq = s.indexOf('=');
      if (eq < 1 || eq === s.length - 1) { process.stderr.write('bad --place (expected label=path)\n'); process.exit(2); }
      places.push({ label: s.slice(0, eq), roots: [s.slice(eq + 1)] });
    } else if (a === '--env-file') envFiles.push(next());
    else if (a === '--out') out = next();
    else if (a === '--md') md = next();
    else if (a === '--box') box = next();
    else if (a === '--progress-every') progressEvery = Math.max(1, Number(next()) || 5000);
    else { process.stderr.write(`unknown argument #${i + 1}\n`); process.exit(2); }
  }
  if (!out) usage(2);
  if (defaults) places.unshift(...defaultPlaces());
  if (!places.length) usage(2);

  const env = envDigestsFrom(envFiles);
  const exclude = new Set([out, md].filter(Boolean).map((p) => resolve(p)));
  const report = { box: box ?? 'unnamed', started_at: new Date().toISOString(), env: { files: env.files, values: env.values }, places: {} };
  let n = 0;
  const progress = () => { if (++n % progressEvery === 0) process.stderr.write(`files ${n}\n`); };

  for (const pl of places) {
    const tally = newTally();
    const present = [], absent = [];
    for (const r of pl.roots) {
      if (!existsSync(r)) { absent.push(r); continue; }
      present.push(r);
      await scanRoot(r, tally, { envDigests: env.digests }, progress, exclude);
    }
    const prev = report.places[pl.label];
    const cur = { roots_present: present, roots_absent: absent, ...plain(tally) };
    report.places[pl.label] = prev ? mergePlace(prev, cur) : cur;
    process.stderr.write(`place done (${Object.keys(report.places).length}), files ${n}\n`);
  }
  report.finished_at = new Date().toISOString();
  writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
  if (md) writeFileSync(md, markdown(report) + '\n');

  // Stdout: totals by kind across places, tab-separated, counts only.
  const tot = {};
  for (const pl of Object.values(report.places)) {
    for (const [k, v] of Object.entries(pl.kinds)) {
      const t = (tot[k] ??= { files: 0, hits: 0, env: 0 });
      t.files += v.files; t.hits += v.hits; t.env += v.hits_matching_env_value;
    }
  }
  process.stdout.write('kind\tfiles\thits\thits_matching_env\n');
  for (const [k, t] of Object.entries(tot).sort()) process.stdout.write(`${k}\t${t.files}\t${t.hits}\t${t.env}\n`);
  process.stdout.write(`files scanned\t${n}\n`);
}

// Two --place flags with one label add up (distinct counts are per root then, an upper bound).
function mergePlace(a, b) {
  const kinds = { ...a.kinds };
  for (const [k, v] of Object.entries(b.kinds)) {
    const x = kinds[k];
    kinds[k] = x ? Object.fromEntries(Object.keys(v).map((f) => [f, x[f] + v[f]])) : v;
  }
  const skipped = { ...a.skipped };
  for (const [k, v] of Object.entries(b.skipped)) skipped[k] = (skipped[k] ?? 0) + v;
  return {
    roots_present: [...a.roots_present, ...b.roots_present], roots_absent: [...a.roots_absent, ...b.roots_absent],
    files_scanned: a.files_scanned + b.files_scanned, bytes_scanned: a.bytes_scanned + b.bytes_scanned,
    files_with_any_hit: a.files_with_any_hit + b.files_with_any_hit, skipped, kinds,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main(process.argv.slice(2)).catch((e) => {
    // Never the message: it could carry a path or text. The code is enough to act on.
    process.stderr.write(`failed (${codeOnlyError(e).code})\n`);
    process.exit(1);
  });
}
