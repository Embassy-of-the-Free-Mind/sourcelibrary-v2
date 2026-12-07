#!/usr/bin/env node
// One path for a new secret or setting (#903 item c, #1559): the same value reaches Vercel, every web box and the
// env file on main that make-env.mjs rebuilds a box's environment from, in one run, or nowhere.
//
// PRIOR ART: infrastructure/web-box/make-env.mjs — writes a box's WHOLE env from an allowlist, run by hand per box;
// it adds nothing to Vercel and cannot add a name it does not know. rollback-all.sh — the ssh-from-main shape
// (addresses from the Hetzner API, SSH_BOX for tests), reused here. scripts/maintenance/install-ntfy-env.sh — sets
// two fixed names on Vercel, GitHub and a box by hand-written steps; not general. `vercel env add` — Vercel only.
//
// Run on main (it holds ssh to the boxes, the Hetzner token and .env.production.local):
//
//   node infrastructure/web-box/set-setting.mjs NAME                 # dry run: what would change, where; names only
//   … | node infrastructure/web-box/set-setting.mjs NAME --apply     # the value comes from stdin, nothing else
//
//   --vercel-only            the boxes must not have it (a model, email, payment or write key: make-env.mjs, Trap 4)
//   --vercel-targets a,b     Vercel environments (default production,preview)
//   --sensitive              a new Vercel entry is "sensitive" (cannot be read back; make-env cannot pull it — this
//                            tool is then the only way the boxes get it)
//   --env-file PATH          the env file make-env.mjs reads on main (default .env.production.local)
//
// The value is read from stdin on --apply only, and is never printed, logged or passed as an argument (not to ssh,
// not to a child process): every line this prints goes through say(), which masks it if it ever appears.
//
// Nothing takes effect at once, on either side, by design: Vercel reads a changed variable at its next build, and a
// box at its next restart, which deploy.sh does when it rolls the next release. So both sides switch at the same
// release. (A box's env file is read by its build too, so a NEXT_PUBLIC_ name is inlined at that build, as on Vercel.)
//
// Before writing anything it reads every target (Vercel's list of names, each box's names, the env file). If any
// cannot be read, or a rule below refuses, nothing is written anywhere. A write that then fails part-way says which
// targets have the new value; rerunning is safe (each write replaces the name's line or entry).
//
// Refuses:
//   - a name make-env.mjs does not copy to the boxes, unless --vercel-only: the next make-env run would drop it from
//     the boxes again. Add it to make-env.mjs in a reviewed PR first; that list is what keeps keys off the boxes.
//     The tool asks make-env.mjs itself (it runs it with throwaway inputs and the name), so the two cannot drift.
//   - a name make-env.mjs writes itself (AUTH_SECRET, MONGODB_URI, SL_ASSET_PREFIX, …): it is not one value
//     everywhere. Judged with a random value, never the real one, so a value that happens to equal make-env's own
//     constant cannot slip through.
//   - --vercel-only for a name make-env.mjs does carry: the boxes would keep the old value.
//   - on --apply, a value make-env.mjs would refuse (a reader-policy switch that is not '0' or '1', say), and a value
//     the three readers of an env line would read differently (systemd's EnvironmentFile, deploy.sh's export for
//     the build, Node's --env-file): a newline, \\, #, a quote, `, $, or space at either end.
//
// The value lives only in this process, in make-env.mjs's environment for one check on --apply (root can read a
// process's environment; it is never an argument), and in the request bodies and files it is written to.
//   - VERCEL_* (Vercel's own), and a malformed name.
//   - a Vercel entry for the name that also covers an environment not asked for (development, say), or one of another
//     type than --sensitive asks for: change those in the dashboard, where the other environment is visible.
//
// Env: VERCEL_TOKEN, else VERCEL_API_TOKEN (the name main's .env.production.local holds it under, as
// scripts/audit/spend-daily.mjs reads it); VERCEL_PROJECT_ID / VERCEL_ORG_ID, else .vercel/project.json, else the public ids
// scripts/audit/vercel-prod-watch.mjs uses. HCLOUD_TOKEN (or /root/.hcloud.env). SL_WEB_BOXES (default "sl-web-2
// sl-web-3"). Tests: SSH_BOX (a command taking <box> <remote command>, stdin passed through), VERCEL_API.
// Exit: 0 planned or applied, 1 refused or a write failed, 2 a target could not be read (nothing written).
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '../..');
const BOX_ENV = '/etc/sl-web/env';
// Public identifiers (vercel-prod-watch.mjs): the project sourcelibrary-v2 and its team.
const PROJECT_ID = 'prj_rUw0rjkXvVbIo7iwqpRTl31sxA8s';
const TEAM_ID = 'team_lpvBLTNADOdDvzq054wPGov8';
let SECRET = null;
/** Every line out goes through here: the value is masked if it ever appears (an API error echoing a body, say). */
function say(stream, msg) {
  let s = String(msg);
  // Short values ('1') would mask unrelated text; nothing prints a value-bearing body any more anyway.
  if (SECRET && SECRET.length >= 8) for (const form of [SECRET, JSON.stringify(SECRET).slice(1, -1)]) s = s.split(form).join('[value]');
  stream.write(`${s}\n`);
}
const out = (m) => say(process.stdout, m);
const err = (m) => say(process.stderr, m);

export function parseArgs(argv) {
  const o = { name: null, apply: false, vercelOnly: false, targets: ['production', 'preview'], sensitive: false,
    envFile: '.env.production.local' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') o.apply = true;
    else if (a === '--vercel-only') o.vercelOnly = true;
    else if (a === '--sensitive') o.sensitive = true;
    else if (a === '--vercel-targets') o.targets = String(argv[++i] || '').split(',').map((t) => t.trim()).filter(Boolean);
    else if (a === '--env-file') o.envFile = argv[++i];
    else if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
    else if (o.name) throw new Error(`one name per run (got ${o.name} and ${a})`);
    else o.name = a;
  }
  if (!o.name) throw new Error('usage: set-setting.mjs NAME [--apply] [--vercel-only] [--vercel-targets production,preview] [--sensitive] [--env-file PATH]');
  return o;
}

/**
 * What make-env.mjs does with the name, found by running it (not by reading its source): throwaway inputs as
 * pr-check.mjs gives it, plus NAME=<value> (a random marker in a dry run, the real value on --apply). Returns
 * 'copies' (the box gets exactly that value), 'drops' (it is not on the allowlist), 'own' (make-env writes its own
 * value: per box or a constant), or 'refuses' (make-env validates the name and this value fails, or it failed).
 * BOX_GUARD_MONGO_WRITES is passed through, since a gated name (AI_GATEWAY_API_KEY) depends on it.
 */
export function makeEnvVerdict(name, value) {
  const fake = {
    PATH: process.env.PATH,
    BOX_MONGODB_URI: 'mongodb://webbox:x@127.0.0.1:1/', GUARD_MONGO_HOSTS: '127.0.0.1', MONGODB_DB: 'bookstore',
    SUPABASE_URL: 'https://set-setting.supabase.invalid', SUPABASE_ANON_KEY: 'set-setting-anon',
    PROVENANCE_SECRET_KEY: randomBytes(16).toString('hex'),
    METERED_READER: '1', API_AUTH_ENFORCE: '1', API_ANON_LIMIT_PER_HOUR: '120', AUTHOR_THESAURUS_READPATH: '1',
    ...(process.env.BOX_GUARD_MONGO_WRITES ? { BOX_GUARD_MONGO_WRITES: process.env.BOX_GUARD_MONGO_WRITES } : {}),
    [name]: value,
  };
  // stderr is not read: make-env prints the reader-policy values there.
  const r = spawnSync(process.execPath, [join(HERE, 'make-env.mjs')], { env: fake, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status !== 0) return 'refuses';
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith(`${name}=`));
  if (line === undefined) return 'drops';
  return line === `${name}=${value}` ? 'copies' : 'own';
}

/** Why a name is refused before any target is read, or null. */
export function refusal(o) {
  if (!/^[A-Z][A-Z0-9_]*$/.test(o.name)) return `${o.name}: a name is A-Z, 0-9 and _, starting with a letter`;
  if (/^VERCEL(_|$)/.test(o.name)) return `${o.name}: VERCEL_* names are Vercel's own`;
  if (!o.targets.length || o.targets.some((t) => !['production', 'preview', 'development'].includes(t))) return '--vercel-targets: production, preview, development';
  if (o.sensitive && o.targets.includes('development')) return 'a sensitive variable cannot target development (Vercel)';
  return null;
}

/** Why make-env's verdict stops a run that would write to the boxes, or null. */
export function boxRefusal(name, verdict, { apply }) {
  if (verdict === 'copies') return null;
  if (verdict === 'own') return `${name} is written by make-env.mjs itself (per box, or a constant there); change it in make-env.mjs`;
  if (verdict === 'drops') {
    return `${name} is not copied to the boxes by infrastructure/web-box/make-env.mjs, so its next run would drop it there.\n`
      + '  Add it to make-env.mjs in a reviewed PR first (that list keeps model, email, payment and write keys off the boxes),\n'
      + '  or pass --vercel-only if the boxes must not have it.';
  }
  return apply
    ? `make-env.mjs refuses this value of ${name}, so the boxes could not be rebuilt with it; nothing was written`
    : null; // a validated switch (reader policy): a random marker fails, the real value is checked on --apply
}

/**
 * What to do on Vercel, from its entries for the name (key, target[], type, id, gitBranch): PATCH the entries that
 * cover only asked-for environments, POST one entry for the asked-for environments none covers. Branch-scoped preview
 * entries are left alone and counted.
 */
export function vercelPlan(entries, o) {
  const want = new Set(o.targets);
  const mine = entries.filter((e) => e.key === o.name && !e.gitBranch);
  const branchScoped = entries.filter((e) => e.key === o.name && e.gitBranch).length;
  const type = o.sensitive ? 'sensitive' : 'encrypted';
  const steps = [];
  const covered = new Set();
  for (const e of mine) {
    const ts = e.target || [];
    if (!ts.some((t) => want.has(t))) continue;
    const extra = ts.filter((t) => !want.has(t));
    if (extra.length) return { refuse: `Vercel's ${o.name} entry also covers ${extra.join(', ')}; set it with --vercel-targets ${[...new Set([...ts, ...want])].join(',')} or split it in the dashboard` };
    if (o.sensitive && e.type !== 'sensitive') return { refuse: `Vercel's ${o.name} is ${e.type}, not sensitive; a type cannot be changed in place (remove it in the dashboard first)` };
    steps.push({ op: 'replace', id: e.id, targets: ts, type: e.type });
    ts.forEach((t) => covered.add(t));
  }
  const add = o.targets.filter((t) => !covered.has(t));
  if (add.length) steps.push({ op: 'add', targets: add, type });
  return { steps, branchScoped };
}

/** Does an env file (KEY=value lines) carry the name? Names only; values are never kept. */
export const fileHas = (text, name) => text.split('\n').some((l) => l.startsWith(`${name}=`));

/** The file with the name's line replaced (or added at the end): the value is written, never returned elsewhere. */
export function withSetting(text, name, value) {
  const lines = text.split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const kept = lines.filter((l) => !l.startsWith(`${name}=`));
  return `${[...kept, `${name}=${value}`].join('\n')}\n`;
}

/** Why a value cannot be one env line read alike by systemd, deploy.sh's export and Node's --env-file, or null. */
export function valueRefusal(v) {
  if (!v) return 'the value on stdin is empty';
  if (/[\r\n]/.test(v)) return 'the value has a newline (an env file line cannot hold one)';
  if (/^\s|\s$/.test(v)) return 'the value starts or ends with a space (systemd and Node trim it; the build would not)';
  if (/[\\#'"`$\t]/.test(v)) return 'the value holds \\, #, a quote, `, $ or a tab, which systemd, the build and Node read differently';
  return null;
}

// ── the boxes, over ssh from main (rollback-all.sh's shape) ────────────────────────────────────────────────────────

function boxAddr(box) {
  // The token goes to curl on stdin (-H @-), not in its arguments.
  const r = spawnSync('curl', ['-s', '-m', '20', '-H', '@-', `https://api.hetzner.cloud/v1/servers?name=${box}`],
    { input: `Authorization: Bearer ${process.env.HCLOUD_TOKEN || ''}\n`, encoding: 'utf8' });
  try { return JSON.parse(r.stdout).servers[0].public_net.ipv4.ip; } catch { return null; }
}

/** Run a fixed remote command on a box; `input` (the value) goes on stdin, never into the command. */
function onBox(box, cmd, input = '') {
  if (process.env.SSH_BOX) {
    const [bin, ...pre] = process.env.SSH_BOX.split(' ');
    return spawnSync(bin, [...pre, box, cmd], { input, encoding: 'utf8' });
  }
  const a = boxAddr(box);
  if (!a) return { status: 255, stdout: '', stderr: `${box}: no address from the Hetzner API` };
  return spawnSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', `root@${a}`, cmd], { input, encoding: 'utf8' });
}

/** Remote reads print `present` or `absent`; the name is validated A-Z0-9_ before it is put in a command. */
const boxReadCmd = (name) => `test -r ${BOX_ENV} && { grep -q '^${name}=' ${BOX_ENV} && echo present || echo absent; }`;
/** Keeps the previous file beside it (as README's env.before-886), replaces the name's line, same mode and group. */
/** grep -v exits 1 when it keeps no line (fine) and 2 on a read or write error (stop: the file would be cut short). */
const boxWriteCmd = (name) => [
  'set -eu', `f=${BOX_ENV}`, 'v=$(cat)', `cp -p "$f" "$f.before-set-${name}-$(date -u +%Y%m%dT%H%M%SZ)"`,
  't=$(mktemp "$f.XXXXXX")', 'trap \'rm -f "$t"\' EXIT', `{ grep -v '^${name}=' "$f" > "$t" || [ $? -eq 1 ]; }`,
  `printf '%s=%s\\n' '${name}' "$v" >> "$t"`, 'install -m 0640 -g slweb "$t" "$f"', 'echo written',
].join('; ');

// ── Vercel's REST API ──────────────────────────────────────────────────────────────────────────────────────────────

function vercelIds() {
  let file = {};
  try { file = JSON.parse(readFileSync(join(REPO, '.vercel/project.json'), 'utf8')); } catch { /* optional */ }
  return { projectId: process.env.VERCEL_PROJECT_ID || file.projectId || PROJECT_ID, teamId: process.env.VERCEL_ORG_ID || file.orgId || TEAM_ID };
}

/** Main's env file holds the token as VERCEL_API_TOKEN; the Vercel CLI's own name is VERCEL_TOKEN. Either works. */
const vercelToken = () => process.env.VERCEL_TOKEN || process.env.VERCEL_API_TOKEN || '';

async function vercel(method, path, body) {
  const { teamId } = vercelIds();
  const base = process.env.VERCEL_API || 'https://api.vercel.com';
  const url = `${base}${path}${path.includes('?') ? '&' : '?'}teamId=${teamId}`;
  const res = await fetch(url, { method, headers: { Authorization: `Bearer ${vercelToken()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  // Only Vercel's error code is shown, never the body: a body may echo what was sent.
  if (!res.ok) {
    let code = '';
    try { code = JSON.parse(text)?.error?.code || ''; } catch { /* not JSON */ }
    throw new Error(`Vercel ${method} ${path.split('?')[0]}: HTTP ${res.status}${code ? ` ${code}` : ''}`);
  }
  return text ? JSON.parse(text) : {};
}

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

async function main() {
  let o;
  try { o = parseArgs(process.argv.slice(2)); } catch (e) { err(`set-setting: ${e.message}`); return 1; }
  const why = refusal(o);
  if (why) { err(`set-setting: refused — ${why}`); return 1; }
  if (!process.env.HCLOUD_TOKEN && !process.env.SSH_BOX) {
    try { for (const l of readFileSync('/root/.hcloud.env', 'utf8').split('\n')) { const m = l.match(/^HCLOUD_TOKEN=(.*)$/); if (m) process.env.HCLOUD_TOKEN = m[1]; } } catch { /* reported below */ }
  }
  if (o.apply) {
    if (process.stdin.isTTY) { err('set-setting: --apply reads the value from stdin; pipe it in (it is never an argument)'); return 1; }
    SECRET = await readStdin();
    const bad = valueRefusal(SECRET);
    if (bad) { err(`set-setting: refused — ${bad}`); return 1; }
  }
  // Always judged with a random value first: a real value equal to make-env's own constant must not read as copied.
  const verdict = makeEnvVerdict(o.name, `set-setting-probe-${randomBytes(8).toString('hex')}`);
  if (o.vercelOnly) {
    if (verdict === 'copies' || verdict === 'refuses') {
      err(`set-setting: refused — make-env.mjs carries ${o.name} to the boxes, so --vercel-only would leave them on the old value`);
      return 1;
    }
  } else {
    const no = boxRefusal(o.name, verdict, { apply: false });
    if (no) { err(`set-setting: refused — ${no}`); return 1; }
    if (verdict === 'refuses') {
      if (!o.apply) out(`  note: make-env.mjs validates ${o.name}; the value is checked on --apply`);
      else if (makeEnvVerdict(o.name, SECRET) !== 'copies') { err(`set-setting: refused — ${boxRefusal(o.name, 'refuses', { apply: true })}`); return 1; }
    }
  }
  const boxes = o.vercelOnly ? [] : (process.env.SL_WEB_BOXES || 'sl-web-2 sl-web-3').split(/\s+/).filter(Boolean);

  // 1. Read every target. Any unreadable: write nothing.
  const unreadable = [];
  const plan = [];
  const envFile = resolve(o.envFile);
  if (!o.vercelOnly) {
    if (!existsSync(envFile)) unreadable.push(`${o.envFile}: not found (run on main, or pass --env-file)`);
    else plan.push(`${o.envFile} (make-env.mjs reads it): ${fileHas(readFileSync(envFile, 'utf8'), o.name) ? 'replace' : 'add'} ${o.name}`);
  }
  for (const b of boxes) {
    const r = onBox(b, boxReadCmd(o.name));
    const state = (r.stdout || '').trim();
    if (r.status !== 0 || !['present', 'absent'].includes(state)) unreadable.push(`${b}: could not read ${BOX_ENV} (${(r.stderr || '').trim().split('\n')[0] || `exit ${r.status}`})`);
    else plan.push(`${b} ${BOX_ENV}: ${state === 'present' ? 'replace' : 'add'} ${o.name} (read at the box's next restart: the next release)`);
  }
  let vplan = null;
  const { projectId } = vercelIds();
  if (!vercelToken()) unreadable.push('Vercel: no VERCEL_TOKEN or VERCEL_API_TOKEN');
  else {
    try {
      const { envs = [] } = await vercel('GET', `/v9/projects/${projectId}/env`);
      vplan = vercelPlan(envs.map(({ key, target, type, id, gitBranch }) => ({ key, target, type, id, gitBranch })), o);
      if (vplan.refuse) { err(`set-setting: refused — ${vplan.refuse}`); return 1; }
      for (const s of vplan.steps) plan.push(`Vercel ${s.targets.join('+')}: ${s.op} ${o.name} (${s.type}; read at the next build: the next release)`);
      if (vplan.branchScoped) plan.push(`Vercel: ${vplan.branchScoped} branch-scoped preview entr${vplan.branchScoped === 1 ? 'y' : 'ies'} for ${o.name} left as they are`);
    } catch (e) { unreadable.push(e.message); }
  }
  out(`set-setting ${o.name}${o.apply ? '' : ' (dry run: nothing is written)'}:`);
  for (const p of plan) out(`  ${p}`);
  if (o.vercelOnly) out('  boxes: none (--vercel-only)');
  if (unreadable.length) {
    for (const u of unreadable) err(`  UNREADABLE ${u}`);
    err('set-setting: a target could not be read; nothing was written anywhere');
    return 2;
  }
  if (!o.apply) { out(`To apply: pipe the value in and add --apply. No value was read.`); return 0; }

  // 2. Write: the env file on main, each box, then Vercel. Stop at the first failure and say what has the value.
  const done = [];
  const fail = (what, e) => {
    err(`set-setting: FAILED at ${what}: ${e}`);
    err(`  has the new value: ${done.length ? done.join(', ') : 'nothing'}. Rerunning is safe.`);
    return 1;
  };
  if (!o.vercelOnly) {
    try {
      // A new file of our own (wx: never an old one), the original's mode, then one rename.
      const tmp = `${envFile}.set-setting.${process.pid}.${randomBytes(4).toString('hex')}`;
      try {
        writeFileSync(tmp, withSetting(readFileSync(envFile, 'utf8'), o.name, SECRET), { mode: 0o600, flag: 'wx' });
        chmodSync(tmp, statSync(envFile).mode & 0o777);
        renameSync(tmp, envFile);
      } catch (e) {
        try { unlinkSync(tmp); } catch { /* not created */ }
        throw e;
      }
      done.push(o.envFile);
    } catch (e) { return fail(o.envFile, e.message); }
  }
  for (const b of boxes) {
    const r = onBox(b, boxWriteCmd(o.name), SECRET);
    if (r.status !== 0 || !(r.stdout || '').includes('written')) return fail(b, (r.stderr || '').trim().split('\n')[0] || `exit ${r.status}`);
    done.push(b);
  }
  for (const s of vplan.steps) {
    try {
      if (s.op === 'replace') await vercel('PATCH', `/v9/projects/${projectId}/env/${s.id}`, { value: SECRET });
      else await vercel('POST', `/v10/projects/${projectId}/env`, { key: o.name, value: SECRET, type: s.type, target: s.targets });
      done.push(`Vercel ${s.targets.join('+')}`);
    } catch (e) { return fail(`Vercel ${s.targets.join('+')}`, e.message); }
  }
  out(`set-setting: ${o.name} written to ${done.join(', ')}. It takes effect on Vercel and the boxes at the next release.`);
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === new URL(`file://${resolve(process.argv[1])}`).href;
if (invokedDirectly) process.exitCode = await main();
