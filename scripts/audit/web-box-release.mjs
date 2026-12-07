/**
 * web-box-release — every 5 minutes on main: is each web box serving what the `release` branch points at, and
 * can it still follow the next release (v3 #903 item d). Pages once when a box falls behind, once when it has
 * caught up; once when a box is held on an older release, and again a day later if it still is.
 *
 * Why: Vercel builds every release and says so in its dashboard and on the PR. A box builds `release` from a
 * 5-minute timer and, when the build fails, keeps serving the last good release without a word: readers of
 * /book get the old pages, and a fix that "shipped" has not. Nothing read that before this.
 *
 * PRIOR ART: scripts/audit/web-box-errors.mjs — the same cron shape (ssh from main with addresses from the
 * Hetzner API, a fixed Python probe on stdin, a state file, one ntfy page per change); it reads 5xx and error
 * lines, not which release is live. infrastructure/web-box/rollback-all.sh `status` — prints each box's live
 * release and hold for a person; it compares nothing and pages nobody. scripts/audit/vercel-prod-watch.mjs —
 * the same question for Vercel's production deployment, read from Vercel's API.
 *
 * What it reads, per box (one ssh, nothing written on the box, no log line leaves it):
 *   `sl-web-deploy --status`           live release, hold, built releases
 *   systemd                            the deploy timer's state; the deploy unit's last exit code and time
 *   /srv/sl-web/log/deploy.log         only deploy.sh's own lines: the newest "BUILD FAILED for <sha>",
 *                                      "port N did not come up on <sha>" or "could not …" with no good roll after it
 * and on main: `git ls-remote origin refs/heads/release`, the commit a box should be on.
 *
 * The four things it can say:
 *   behind    live is not release's commit, release has pointed there for BEHIND_MIN (20) minutes, and the box is
 *             not held. A healthy box takes 2 to 6 minutes: up to 5 for the timer, about 45 s to build, 20 s to
 *             roll (03:48 to 03:50 UTC on 2026-12-02, both boxes). The clock starts when THIS check first sees the
 *             commit, so its first run never pages. No streak: twenty minutes is the confirmation. Once firing it
 *             stays firing until the box is on release, even if release moves again meanwhile. Priority high.
 *   stuck     the box is on release, but could not follow the next one: the timer is not active, no deploy run
 *             for STALE_MIN (20) minutes, or the last run exited non-zero (it cannot reach GitHub, say). Three
 *             runs in a row (15 min) to page, three to clear. Not raised while the box is behind or waiting out
 *             the 20 minutes: `behind` carries the same reason then, so one cause is one page.
 *   held      a rollback left /srv/sl-web/HOLD: the box ignores release until `sl-web-deploy --resume`. One
 *             page when the hold appears, one when it goes, one reminder at HOLD_REMIND_H (24). A held box is
 *             never `behind` or `stuck`.
 *   unknown   a box, or the release branch, could not be read UNKNOWN_RUNS (3) runs in a row: one page, and one
 *             when it reads again. Until then the box keeps its last state; it is never "ok" by absence.
 * Two boxes with the same news in one run make one page naming both.
 *
 * Test it on purpose (on main; nothing on a box changes): run with `--test-head <any 40 hex>` and a throwaway
 * state file. The check then believes release points at that commit, so both boxes read as not on release:
 *   WEB_BOX_RELEASE_STATE=/tmp/relcheck.json WEB_BOX_RELEASE_BEHIND_MIN=0 \
 *     node scripts/audit/web-box-release.mjs --test-head 0000000000000000000000000000000000000000
 * pages "behind release", marked TEST. Remove the state file afterwards. `--test-head` refuses the real state file.
 *
 * Usage:  node --env-file=.env.production.local scripts/audit/web-box-release.mjs [--dry-run] [--json] [--test-head <sha>]
 * Env: HCLOUD_TOKEN (or /root/.hcloud.env), WEB_BOX_NAMES (default sl-web-2,sl-web-3), WEB_BOX_RELEASE_STATE,
 *   WEB_BOX_RELEASE_BEHIND_MIN (default 20), WEB_BOX_RELEASE_REMOTE (default origin).
 * Exit: 0 every box on release and able to follow, 1 something firing or a box held, 2 something unreadable.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ntfyPost } from '../lib/ntfy-send.mjs';
import { streak } from '../lib/alarm-streak.mjs';

export const T = {
  /** Minutes release may point at a commit before a box not on it is behind. */
  behindMin: Number.isFinite(Number(process.env.WEB_BOX_RELEASE_BEHIND_MIN || 'x')) ? Number(process.env.WEB_BOX_RELEASE_BEHIND_MIN) : 20,
  /** Minutes without a deploy run before the timer counts as not running (it fires every 5). */
  staleMin: 20,
  /** Hours a hold may stand before one reminder. */
  holdRemindH: 24,
  /** Runs in a row with a box (or the release branch) unreadable before one page says so (15 minutes). */
  unknownRuns: 3,
};
const DEFAULT_STATE = '/var/lib/sourcelibrary/web-box-release.json';
const STATE_FILE = process.env.WEB_BOX_RELEASE_STATE || DEFAULT_STATE;
const BOXES = (process.env.WEB_BOX_NAMES || 'sl-web-2,sl-web-3').split(',').map((s) => s.trim()).filter(Boolean);
const REMOTE = process.env.WEB_BOX_RELEASE_REMOTE || 'origin';
const SHA = /^[0-9a-f]{40}$/;

/** The probe, run on the box as `python3 -`. Prints one JSON object. Reads only; runs nothing but --status. */
export const PROBE = String.raw`
import json, re, subprocess, time
def sh(*a):
    try: return subprocess.run(a, capture_output=True, text=True, timeout=20).stdout
    except Exception: return ''
def show(unit, *props):
    args = ['systemctl', 'show', unit, '--timestamp=unix']
    for p in props: args += ['-p', p]
    return dict(l.split('=', 1) for l in sh(*args).splitlines() if '=' in l)
out = {'now': time.time(), 'status': sh('/usr/local/bin/sl-web-deploy', '--status')}
out['timer'] = show('sl-web-deploy.timer', 'ActiveState', 'LastTriggerUSec')
out['service'] = show('sl-web-deploy.service', 'ActiveState', 'Result', 'ExecMainStatus', 'ExecMainExitTimestamp')
# deploy.sh's own lines only (its log() calls); build output is never copied out.
FAIL = re.compile(r'^(\d{4}-\d\d-\d\dT[\d:]+Z) (BUILD FAILED for [0-9a-f]{7,40}|port \d+ did not come up on [0-9a-f]{7,40}|could not [a-z ]{1,60})')
GOOD = re.compile(r'^\d{4}-\d\d-\d\dT[\d:]+Z live [0-9a-f]{40} ')
last = None
try:
    with open('/srv/sl-web/log/deploy.log', 'rb') as f:
        f.seek(0, 2); f.seek(max(0, f.tell() - (512 << 10)))
        for line in f.read().decode('utf-8', 'replace').splitlines():
            m = FAIL.match(line)
            if m: last = {'at': m.group(1), 'what': m.group(2).strip()}
            elif GOOD.match(line): last = None
except OSError:
    out['log_missing'] = True
out['last_fail'] = last
print(json.dumps(out))
`;

/**
 * The last line of a failed command, safe to put in a page and a log: a remote written as
 * https://user:token@host loses everything before its LAST `@` (a password can hold one), and the box's
 * address becomes <addr>. git prints the remote's URL in its errors, so this is not hypothetical.
 */
export function lastLine(e, addr) {
  let why = String(e?.stderr || e?.message || e).trim().split('\n').pop().replace(/:\/\/\S*@/g, '://<redacted>@');
  if (addr) why = why.replaceAll(addr, '<addr>');
  return why.slice(0, 300);
}

const short = (sha) => (SHA.test(sha || '') ? sha.slice(0, 8) : String(sha || 'none'));
const unix = (v) => { const m = /^@(\d+)/.exec(String(v || '')); return m ? Number(m[1]) : null; };
const hhmm = (s) => new Date(s * 1000).toISOString().slice(11, 16) + 'Z';

/** `sl-web-deploy --status` text → { live, hold, built }. live is null when the line is missing. Pure. */
export function parseStatus(text) {
  const field = (k) => { const m = new RegExp(`^${k}: (.*)$`, 'm').exec(text || ''); return m ? m[1].trim() : null; };
  const live = field('live');
  const hold = field('hold');
  return { live, hold: hold && hold !== 'none' ? hold : null, built: (field('built') || '').split(/\s+/).filter(Boolean) };
}

/** The probe's JSON → the facts judge() needs, or { unreadable: why }. Pure. */
export function readProbe(p) {
  const st = parseStatus(p?.status);
  if (!st.live) return { unreadable: '`sl-web-deploy --status` printed no live line (a deploy script older than #903, or it could not run)' };
  const now = Number(p.now) || Date.now() / 1000;
  const lastExit = unix(p.service?.ExecMainExitTimestamp);
  const lastTrigger = unix(p.timer?.LastTriggerUSec);
  const lastRun = Math.max(lastExit || 0, lastTrigger || 0) || null;
  return {
    ...st,
    timerActive: p.timer?.ActiveState === 'active',
    running: p.service?.ActiveState === 'activating',
    exit: p.service?.ExecMainStatus != null && p.service.ExecMainStatus !== '' ? Number(p.service.ExecMainStatus) : null,
    result: p.service?.Result || null,
    lastExit,
    lastRunAgoMin: lastRun ? (now - lastRun) / 60 : null,
    lastFail: p.last_fail || null,
    logMissing: !!p.log_missing,
  };
}

/** What the box itself says about why it is not moving, most specific first. Pure. */
export function whyNotMoving(f) {
  if (f.lastFail) return `deploy.log: "${f.lastFail.what}" at ${f.lastFail.at}, and no good roll since`;
  if (!f.timerActive) return 'the deploy timer (sl-web-deploy.timer) is not active';
  if (f.running) return 'a deploy run is going right now';
  if (f.lastRunAgoMin != null && f.lastRunAgoMin > T.staleMin) return `no deploy run for ${Math.round(f.lastRunAgoMin)} min (the timer fires every 5)`;
  if (f.lastRunAgoMin == null) return 'the deploy unit has never run';
  if (f.exit || (f.result && f.result !== 'success')) return `the last deploy run exited ${f.exit ?? '?'} (${f.result})${f.lastExit ? ` at ${hhmm(f.lastExit)}` : ''}: it could not fetch from GitHub, install, or roll`;
  return 'the deploy runs exit 0 and the live release still does not change';
}

/**
 * This run's reading for one box. Pure.
 *   f      readProbe()'s facts
 *   head   { sha, since } the release commit and when this check first saw it (seconds); null when unreadable
 *   was    the box's stored state
 *   nowS   seconds
 *   t      the limits (T; the self-test passes the defaults, so a test run with BEHIND_MIN=0 still checks the real rule)
 */
export function judge(f, head, was = {}, nowS = Date.now() / 1000, t = T) {
  const held = !!f.hold;
  // The 20 minutes start again when a hold ends: `--resume` leaves the box up to 5 minutes from its next build.
  const clockFrom = held ? null : was.held ? nowS : was.clockFrom || null;
  let behind = !!was.behind;
  let behindMin = null;
  if (held) behind = false;
  else if (head) {
    const on = f.live === head.sha;
    const waited = (nowS - Math.max(head.since, clockFrom || 0)) / 60;
    behindMin = on ? null : Math.max(0, waited);
    behind = on ? false : was.behind || waited >= t.behindMin;
  }
  // `stuck` is only for a box that IS on release (or whose release could not be read): see the header.
  const catchingUp = !held && head && f.live !== head.sha;
  const cannotFollow = !f.timerActive
    || (!f.running && (f.lastRunAgoMin == null || f.lastRunAgoMin > t.staleMin))
    || (!f.running && (!!f.exit || (!!f.result && f.result !== 'success')));
  const rawStuck = !held && !catchingUp && cannotFollow;
  return { held, hold: f.hold, clockFrom, behind, behindMin, rawStuck, why: whyNotMoving(f) };
}

/** One page: `lead` is this box's news, `tail` what to do about it (said once when two boxes share a page). */
const pg = (kind, box, title, priority, lead, tail) => ({ kind, box, title, priority, lead, tail, body: `${lead} ${tail}` });

/** Pages for one box: one per condition that started or cleared. Pure. `test` marks a --test-head run. */
export function pagesFor(box, was, now, f, head, nowS, test = false) {
  const pages = [];
  const t = test ? 'TEST (--test-head; release was not read): ' : '';
  const rel = head ? short(head.sha) : 'unreadable';
  const say = `${box} serves ${short(f.live)}; release is ${rel}`;
  if (now.behind !== !!was.behind) {
    pages.push(now.behind
      ? pg('behind', box, `${box}: behind release`, 'high',
        `${t}${say}, and has been for ${Math.round(now.behindMin ?? 0)} min. Why, as far as the box says: ${now.why}.`,
        `A healthy box takes 2 to 6 minutes; the line is ${T.behindMin}. Readers of /book on a box that is behind get the older release, and the box keeps serving it. Read on the box: tail /srv/sl-web/log/deploy.log, and journalctl -u sl-web-deploy -n 50. If the build itself is broken, fix or revert on main and release again. (#903)`)
      : pg('behind-clear', box, `${box}: on release again`, 'default',
        `${t}${now.held ? `${box} is now held (${now.hold}), so it is no longer counted as behind` : say}.`, '(#903)'));
  }
  const stuck = streak({ bad: !!was.stuck, pending: was.pStuck }, now.rawStuck);
  if (stuck.changed) {
    pages.push(stuck.bad
      ? pg('stuck', box, `${box}: cannot follow the next release`, 'default',
        `${t}${head ? `${say}, so nothing is late yet` : say}. But ${now.why}.`,
        'The next release will not reach such a box until that is fixed. Check on the box: systemctl status sl-web-deploy.timer sl-web-deploy.service. (#903)')
      : pg('stuck-clear', box, `${box}: following release again`, 'default', `${t}${say}.`, 'The deploy timer runs and its last run exited 0. (#903)'));
  }
  const heldSince = now.held ? was.heldSince || nowS : null;
  let reminded = now.held ? !!was.reminded : false;
  const resume = 'To follow release again, on main: bash infrastructure/web-box/rollback-all.sh resume. (#903)';
  if (now.held !== !!was.held) {
    pages.push(now.held
      ? pg('held', box, `${box}: held on an older release`, 'default',
        `${t}${box} is held: ${now.hold}. Release is ${rel}.`,
        `A held box ignores release until someone ends the hold. That is what a rollback does on purpose; this page is so the hold is not forgotten. ${resume}`)
      : pg('held-clear', box, `${box}: hold ended`, 'default', `${t}${box} follows release again.`, `Its timer builds ${rel} within 5 minutes. (#903)`));
  } else if (now.held && !reminded && (nowS - heldSince) / 3600 >= T.holdRemindH) {
    reminded = true;
    pages.push(pg('held-remind', box, `${box}: still held after ${T.holdRemindH} h`, 'default',
      `${t}${box} is still held: ${now.hold}. Release is ${rel}.`,
      `It has ignored every release since the hold. If the reason is gone: ${resume} No further reminder.`));
  }
  return {
    pages,
    state: { live: f.live, behind: now.behind, stuck: stuck.bad, pStuck: stuck.pending, held: now.held, heldSince, reminded, clockFrom: now.clockFrom, unknown: 0 },
  };
}

/** The page for something unreadable `count` runs in a row: one at T.unknownRuns, none before or after. Pure. */
export function unknownPage(what, count, why) {
  if (count !== T.unknownRuns) return null;
  return { kind: 'unknown', box: what, title: `${what}: cannot read the release state`, priority: 'high', body: `${count} runs in a row (15 min) could not read ${what}: ${why}. Until it reads again this check cannot say whether ${what === 'release branch' ? 'any box is' : `${what} is`} on release; the last known state stands. (#903)` };
}

/** Two boxes with the same news in one run become one page: each box's line, then what to do, once. Pure. */
export function mergePages(pages) {
  const byKind = new Map();
  for (const p of pages) byKind.set(p.kind, [...(byKind.get(p.kind) || []), p]);
  return [...byKind.values()].map((group) => {
    if (group.length === 1) return group[0];
    const boxes = group.map((p) => p.box).join(', ');
    const body = group[0].lead ? `${group.map((p) => p.lead).join('\n')}\n${group[0].tail}` : group.map((p) => p.body).join('\n\n');
    return { ...group[0], box: boxes, title: group[0].title.replace(group[0].box, boxes), body };
  });
}

/** Track the release commit and when this check first saw it. Pure. */
export function nextHead(was, sha, nowS) {
  if (!sha) return was || null;
  return was && was.sha === sha ? was : { sha, since: nowS };
}

/** The judge must fire on a box left behind and stay quiet on a normal release. */
export function selfTest() {
  const A = 'a'.repeat(40);
  const B = 'b'.repeat(40);
  const ok = { live: A, hold: null, timerActive: true, running: false, exit: 0, result: 'success', lastRunAgoMin: 2, lastFail: null };
  const now = 100_000;
  const t = { ...T, behindMin: 20 };
  const fresh = judge({ ...ok, live: B }, { sha: A, since: now - 4 * 60 }, {}, now, t); // release moved 4 min ago
  const late = judge({ ...ok, live: B }, { sha: A, since: now - 25 * 60 }, {}, now, t);
  const held = judge({ ...ok, live: B, hold: `${B} since x` }, { sha: A, since: now - 25 * 60 }, {}, now, t);
  const dead = judge({ ...ok, timerActive: false }, { sha: A, since: now - 25 * 60 }, {}, now, t);
  const stays = judge({ ...ok, live: B }, { sha: A, since: now - 60 }, { behind: true }, now, t); // release moved again
  const quiet = judge(ok, { sha: A, since: now - 25 * 60 }, {}, now, t);
  return !fresh.behind && late.behind && !held.behind && !held.rawStuck && dead.rawStuck && !dead.behind && stays.behind
    && !quiet.behind && !quiet.rawStuck && !late.rawStuck;
}

function readState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return { boxes: {} }; }
}

async function send(pages, dry) {
  for (const p of mergePages(pages)) {
    if (dry) { console.log(`would page [${p.priority}] ${p.title}: ${p.body}`); continue; }
    await ntfyPost(null, { headers: { Title: p.title, Priority: p.priority, Tags: 'web-box' }, body: p.body }).catch((e) => console.error(`ntfy failed: ${e.message}`));
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const args = new Set(argv);
  const dry = args.has('--dry-run');
  const testHead = args.has('--test-head') ? argv[argv.indexOf('--test-head') + 1] : null;
  if (!selfTest()) { console.error('SELF-TEST DID NOT FIRE: the judge is broken. Exit 2.'); process.exit(2); }
  if (testHead != null && !SHA.test(testHead)) { console.error('--test-head needs 40 hex characters'); process.exit(2); }
  if (testHead && !dry && STATE_FILE === DEFAULT_STATE) { console.error('--test-head refuses the real state file: set WEB_BOX_RELEASE_STATE to a throwaway path'); process.exit(2); }
  if (!process.env.HCLOUD_TOKEN && existsSync('/root/.hcloud.env')) {
    for (const l of readFileSync('/root/.hcloud.env', 'utf8').split('\n')) { const m = l.match(/^\s*(?:export\s+)?HCLOUD_TOKEN=(.*)$/); if (m) process.env.HCLOUD_TOKEN = m[1].trim().replace(/^(['"])(.*)\1$/, '$2'); }
  }
  const state = readState();
  const nowS = Date.now() / 1000;
  const pages = [];
  const lines = [];
  let exit = 0;

  // The commit a box should be on.
  let headSha = testHead;
  if (!headSha) {
    try {
      const out = execFileSync('git', ['ls-remote', REMOTE, 'refs/heads/release'], { cwd: fileURLToPath(new URL('../..', import.meta.url)), encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] });
      headSha = out.trim().split(/\s+/)[0];
      if (!SHA.test(headSha || '')) throw new Error(`git ls-remote ${REMOTE} refs/heads/release printed no commit`);
    } catch (e) {
      headSha = null;
      const why = lastLine(e);
      state.headUnknown = (state.headUnknown || 0) + 1;
      lines.push(`release unknown (${state.headUnknown} in a row): ${why}`);
      exit = 2;
      const p = unknownPage('release branch', state.headUnknown, why);
      if (p) pages.push(p);
    }
  }
  if (headSha) {
    if (state.headUnknown >= T.unknownRuns) pages.push({ kind: 'unknown-clear', box: 'release branch', title: 'release branch: readable again', priority: 'default', body: `After ${state.headUnknown} unreadable runs. Release is ${short(headSha)}. (#903)` });
    state.headUnknown = 0;
    state.head = nextHead(state.head, headSha, nowS);
  }
  // With the branch unreadable, `behind` keeps its last state and holds and the timer are still read.
  const head = headSha ? state.head : null;

  const { hetznerAddresses } = await import('../maintenance/machines-heartbeat.mjs');
  const reg = JSON.parse(readFileSync(new URL('../../infrastructure/machines.json', import.meta.url), 'utf8'));
  const ids = new Map(reg.machines.map((m) => [m.name, String(m.provider_id)]));
  let addrs = new Map();
  let addrWhy = 'no address in the Hetzner API';
  try { addrs = await hetznerAddresses(); } catch (e) { addrWhy = `the Hetzner API could not be read: ${e.message}`; }

  for (const box of BOXES) {
    const was = state.boxes[box] || {};
    const addr = addrs.get(ids.get(box));
    let f;
    try {
      if (!addr) throw new Error(addrWhy);
      const out = execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5', `root@${addr}`, 'python3', '-'], { input: PROBE, encoding: 'utf8', timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'] });
      f = readProbe(JSON.parse(out.trim().split('\n').pop()));
      if (f.unreadable) throw new Error(f.unreadable);
    } catch (e) {
      const why = lastLine(e, addr);
      const unknown = (was.unknown || 0) + 1;
      lines.push(`${box} unknown (${unknown} in a row): ${why}`);
      exit = Math.max(exit, 2);
      const p = unknownPage(box, unknown, why);
      if (p) pages.push(p);
      state.boxes[box] = { ...was, unknown };
      continue;
    }
    if (was.unknown >= T.unknownRuns) pages.push({ kind: 'unknown-clear', box, title: `${box}: release state readable again`, priority: 'default', body: `After ${was.unknown} unreadable runs. ${box} serves ${short(f.live)}. (#903)` });
    const now = judge(f, head, was, nowS);
    const { pages: mine, state: next } = pagesFor(box, was, now, f, head, nowS, !!testHead);
    pages.push(...mine);
    state.boxes[box] = next;
    const level = next.behind ? 'BEHIND' : next.held ? 'HELD' : next.stuck ? 'STUCK' : 'ok';
    const rel = !head ? 'release unreadable' : f.live === head.sha ? `= release (seen ${Math.round((nowS - head.since) / 60)} min ago)` : `release is ${short(head.sha)} (${Math.round(now.behindMin ?? 0)} of ${T.behindMin} min)`;
    lines.push(`${box} ${level}: live ${short(f.live)} ${rel}; ${f.hold ? `hold: ${f.hold}` : 'no hold'}; timer ${f.timerActive ? 'active' : 'NOT ACTIVE'}, last run ${f.lastRunAgoMin == null ? 'never' : `${Math.round(f.lastRunAgoMin)} min ago`}${f.running ? ' (running now)' : ''}, exit ${f.exit ?? '?'}${now.rawStuck || next.behind ? `; why: ${now.why}` : ''}${f.logMissing ? '; deploy.log missing' : ''}${testHead ? '; TEST HEAD' : ''}`);
    if (next.behind || next.stuck || next.held) exit = Math.max(exit, 1);
  }

  await send(pages, dry);
  const at = new Date().toISOString();
  console.log(args.has('--json') ? JSON.stringify({ at, lines }) : lines.map((l) => `${at} ${l}`).join('\n'));
  if (!dry) { mkdirSync(dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(state)); }
  process.exit(exit);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`web-box-release could not run: ${e.message}`); process.exit(2); });
}
