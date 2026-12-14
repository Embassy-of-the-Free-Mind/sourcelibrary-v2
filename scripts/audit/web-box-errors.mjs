/**
 * web-box-errors — every 5 minutes on main: per web box, the 5xx answers in Caddy's access log and the error
 * lines in the site processes' logs (next-<port>.log) over the last 15 minutes; pages once when a box crosses
 * the line and once when it is back under it (v3 #1000). Also pages when a box's nightly log copy
 * (infrastructure/web-box/ship-logs-from-main.sh) is over 50 h old.
 *
 * Why: the stop (web-origin-fallbacks.mjs) counts what the Worker sees: a box that fails, times out or answers
 * an error the Worker can tell. A page that renders with an error caught inside it is a 200 there, and a 5xx a
 * box answers to a reader the Worker then covers from Vercel is a fallback, not a box error. Neither read the
 * box's own logs before this.
 *
 * PRIOR ART: scripts/audit/web-origin-fallbacks.mjs — the same 5-minute cron, a state file, and one ntfy page
 * per transition (pageFor), copied in shape; it reads the Worker's counters in Cloudflare, not the boxes.
 * scripts/maintenance/machines-heartbeat.mjs — ssh from main to the boxes with addresses from the Hetzner API
 * (hetznerAddresses, reused here), a fixed probe on stdin, nothing stored.
 *
 * How it reads: one ssh per box, a fixed Python probe on stdin. The probe reads only the bytes each file gained
 * since the last run (offsets and inodes kept in the state file on main), so a run costs what was written in 5
 * minutes, never the whole file. A file that shrank or changed inode (logrotate, Caddy's roll) is read from its
 * start. The first run, or one after a gap of over 20 minutes, starts at the end of each file and counts nothing:
 * an hour of lines in one run would read as a burst. It prints counts only; no log line leaves the box.
 *   5xx      Caddy access-log lines with status >= 500, out of all lines, with "ts" in the last 15 minutes
 *   errors   next-<port>.log lines that open an error event: Next's `⨯` line, `[onRequestError]`, an
 *            unhandled rejection or uncaught exception, a fatal heap error. A stack trace's own lines are not counted.
 *
 * The line (#1000, from the boxes' last 24 h, 2026-11-25 18:21 UTC): sl-web-2 answered 2,369 requests with 2 5xx,
 * sl-web-3 1,784 with 3; the most in any 5 minutes was 2. Error events: 12 on sl-web-2 and 8 on sl-web-3 in
 * every next-*.log since the boxes came up. So:
 *   5xx     FIRE at >= 10 in 15 minutes AND (>= 5% of that box's requests OR >= 100 of them); clear under 5,
 *           or under 10 and under 2.5%
 *   errors  FIRE at >= 10 error events in 15 minutes; clear under 5
 * Both floors are three times or more what a box has done in a day, and the share keeps a busy box from paging
 * on 10 errors out of thousands. The 100 is for a flood: on 2026-11-25 at 20:57 UTC the two boxes were sent about
 * 4,500 pages in five minutes (#916), and 150 failures there would have been 3%, under the share, and a box
 * still failing by the hundred would have "cleared" as the flood thinned the share. A count that large pages by
 * itself and does not clear on share.
 *
 * What it will not do (review of PR #1002):
 *   - clear on a run that read nothing. After a gap the offsets are reset and that run counts 0 by construction;
 *     a box that was firing stays firing until a run that read real lines says otherwise.
 *   - stay silent when it cannot read. Three runs in a row with a box unreachable page once ("cannot read the
 *     logs"), and once more when it reads again. A box whose access log or site-process logs are missing pages
 *     too: a renamed file would otherwise read as zero errors for ever.
 *
 * Test it on purpose (on the box; the seed files are read like the real logs and named in the page):
 *   /var/tmp/sl-errcheck-seed-caddy.jsonl   lines like Caddy's: {"ts":<now>,"status":503}
 *   /var/tmp/sl-errcheck-seed-next.log      lines like Next's:  ⨯ Error: seeded
 * Remove them afterwards; the next runs clear the alarm.
 *
 * Usage:  node --env-file=.env.production.local scripts/audit/web-box-errors.mjs [--dry-run] [--json]
 * Env: HCLOUD_TOKEN (or /root/.hcloud.env), WEB_BOX_NAMES (default sl-web-2,sl-web-3), WEB_BOX_ERRORS_STATE,
 *   WEB_LOGSHIP_DIR (the stamps, default /var/lib/sourcelibrary).
 * Exit: 0 ok, 1 something firing, 2 a box could not be read (the third such run in a row pages).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ntfyPost } from '../lib/ntfy-send.mjs';
import { streak } from '../lib/alarm-streak.mjs';

export const WINDOW_S = 15 * 60;
/** Longer than this since the last run and the offsets are thrown away (see header). */
export const GAP_S = 20 * 60;
export const T = {
  s5xx: { fire: 10, clear: 5, share: 0.05, clearShare: 0.025, flood: 100 },
  /** `hard`: error events in 15 min that page on the first run, with no streak (5x the line). */
  errors: { fire: 10, clear: 5, hard: 50 },
  logshipH: 50,
  /** Runs in a row with a box unreadable before one page says so (15 minutes). */
  unknownRuns: 3,
};
const STATE_FILE = process.env.WEB_BOX_ERRORS_STATE || '/var/lib/sourcelibrary/web-box-errors.json';
const STAMP_DIR = process.env.WEB_LOGSHIP_DIR || '/var/lib/sourcelibrary';
const BOXES = (process.env.WEB_BOX_NAMES || 'sl-web-2,sl-web-3').split(',').map((s) => s.trim()).filter(Boolean);

/** The probe, run on the box as `python3 - '<offsets json>'`. Prints one JSON object; never a log line. */
export const PROBE = String.raw`
import glob, json, os, re, sys, time
st = json.loads(sys.argv[1]) if len(sys.argv) > 1 else {}
fresh = bool(st.pop('__fresh__', False))
now = time.time(); since = now - ${WINDOW_S}
ERR = re.compile(rb'^\s*(\xe2\xa8\xaf|\[onRequestError\])|Unhandled ?Rejection|uncaughtException|FATAL ERROR|JavaScript heap out of memory')
TS = re.compile(rb'"ts":\s*([0-9]+(?:\.[0-9]+)?)'); STATUS = re.compile(rb'"status":\s*([0-9]{3})')
out = {'files': {}, 'req': 0, 's5xx': 0, 'errors': 0, 'seeded': False}
def new_bytes(p):
    try: s = os.stat(p)
    except OSError: return None
    prev = st.get(p) or {}
    off = prev.get('off', 0) if prev.get('ino') == s.st_ino and prev.get('off', 0) <= s.st_size else 0
    if fresh: off = s.st_size
    with open(p, 'rb') as f:
        f.seek(off); data = f.read(64 << 20)
    # keep a partial last line for the next run
    cut = data.rfind(b'\n') + 1
    out['files'][p] = {'ino': s.st_ino, 'off': off + cut}
    return data[:cut]
caddy = ['/var/log/caddy/sl-web.log', '/var/tmp/sl-errcheck-seed-caddy.jsonl']
nxt = sorted(glob.glob('/srv/sl-web/log/next-*.log')) + ['/var/tmp/sl-errcheck-seed-next.log']
for p in caddy:
    b = new_bytes(p)
    if b is None: continue
    if 'seed' in p and b: out['seeded'] = True
    for line in b.splitlines():
        m = TS.search(line[:400])
        if not m or float(m.group(1)) < since: continue
        out['req'] += 1
        s = STATUS.search(line)
        if s and int(s.group(1)) >= 500: out['s5xx'] += 1
for p in nxt:
    b = new_bytes(p)
    if b is None: continue
    if 'seed' in p and b: out['seeded'] = True
    out['errors'] += sum(1 for line in b.splitlines() if ERR.search(line))
out['caddy_present'] = os.path.exists(caddy[0]); out['next_files'] = len(nxt) - 1
print(json.dumps(out))
`;

/** Sum the runs inside the window. ring: [{at, req, s5xx, errors, seeded}] */
export function windowSum(ring, nowS) {
  const inWin = ring.filter((r) => nowS - r.at <= WINDOW_S);
  return inWin.reduce((a, r) => ({ req: a.req + r.req, s5xx: a.s5xx + r.s5xx, errors: a.errors + r.errors, seeded: a.seeded || !!r.seeded }), { req: 0, s5xx: 0, errors: 0, seeded: false });
}

/**
 * Firing or not, with hysteresis: was = the state before this run. Pure.
 * canClear = false on a run that read nothing new (offsets just reset): such a run may start an alarm but never
 * ends one, since its zero is not a measurement.
 */
export function judge(sum, was = {}, canClear = true) {
  const share = sum.req ? sum.s5xx / sum.req : sum.s5xx > 0 ? 1 : 0;
  const t5 = T.s5xx;
  const fire5 = sum.s5xx >= t5.fire && (share >= t5.share || sum.s5xx >= t5.flood);
  const clear5 = sum.s5xx < t5.clear || (share < t5.clearShare && sum.s5xx < t5.fire);
  const s5xx = was.s5xx ? !(canClear && clear5) : fire5;
  const errors = was.errors ? !(canClear && sum.errors < T.errors.clear) : sum.errors >= T.errors.fire;
  return { s5xx, errors, share };
}

/** The page for a box that could not be read `count` runs in a row: one at T.unknownRuns, none before or after. Pure. */
export function unknownPage(box, count, why) {
  if (count !== T.unknownRuns) return null;
  return { title: `${box}: cannot read the logs`, priority: 'high', body: `${count} runs in a row (15 min) could not read ${box}'s logs: ${why}. Until it reads again this check says nothing about ${box}: its 5xx and error-line alarms keep their last state. Try from main: ssh to the box (address from the Hetzner API), then python3 and the two log paths in scripts/audit/web-box-errors.mjs. (#1000)` };
}

/** Age in hours of a box's last good log copy, or null when it never ran (no page until the first one). */
export function logshipAgeH(box, nowS, dir = STAMP_DIR) {
  const f = `${dir}/web-logship-${box}.json`;
  if (!existsSync(f)) return null;
  try {
    const at = Date.parse(JSON.parse(readFileSync(f, 'utf8')).at);
    return Number.isFinite(at) ? (nowS * 1000 - at) / 3600_000 : Infinity;
  } catch {
    return Infinity;
  }
}

/** Pages for one box: one per condition that started or cleared. Pure. */
export function pagesFor(box, was, now, sum, ageH) {
  const pages = [];
  const test = sum.seeded ? 'TEST (seed file present on the box): ' : '';
  const say = `${sum.s5xx} 5xx of ${sum.req} requests (${(100 * (sum.req ? sum.s5xx / sum.req : 0)).toFixed(1)}%) and ${sum.errors} error lines in next-*.log, last 15 min`;
  if (now.s5xx !== !!was.s5xx) {
    pages.push(now.s5xx
      ? { title: `${box}: 5xx answers`, priority: 'high', wake: 'reader-down', body: `${test}${say}. Line: ${T.s5xx.fire} and ${T.s5xx.share * 100}%. Read on the box: the access log /var/log/caddy/sl-web.log (status >= 500) and journalctl -u caddy; the Worker covers a failing box from Vercel, so readers may not see it yet. If both boxes fire, set PERCENT to 0 (workers/web-origin/README.md). (#1000)` }
      : { title: `${box}: 5xx answers cleared`, priority: 'default', wake: 'reader-down', cleared: true, body: `${test}${say}. (#1000)` });
  }
  if (now.errors !== !!was.errors) {
    pages.push(now.errors
      ? { title: `${box}: error lines in the site processes`, priority: 'high', body: `${test}${say}. Line: ${T.errors.fire} error events in 15 min. Read /srv/sl-web/log/next-<port>.log on the box (a page can render with an error caught inside it and answer 200). (#1000)` }
      : { title: `${box}: error lines cleared`, priority: 'default', body: `${test}${say}. (#1000)` });
  }
  const missing = !!now.missing;
  if (missing !== !!was.missing) {
    pages.push(missing
      ? { title: `${box}: a log this check reads is missing`, priority: 'high', body: `${now.missingWhat || 'the access log or the site-process logs'} not found on ${box}, so its 5xx or error-line count is zero by absence, not by measurement. Paths: /var/log/caddy/sl-web.log and /srv/sl-web/log/next-<port>.log (infrastructure/web-box/README.md, Logs). (#1000)` }
      : { title: `${box}: logs found again`, priority: 'default', body: 'The access log and the site-process logs are both there. (#1000)' });
  }
  if (was.unknown >= T.unknownRuns) pages.push({ title: `${box}: logs readable again`, priority: 'default', body: `After ${was.unknown} unreadable runs. ${say}. (#1000)` });
  const old = ageH != null && ageH > T.logshipH;
  if (old !== !!was.logship) {
    pages.push(old
      ? { title: `${box}: nightly log copy is old`, priority: 'default', body: `The last good copy of ${box}'s logs to the bucket is ${Number.isFinite(ageH) ? Math.round(ageH) : '?'} h old (${T.logshipH} h allowed). Main's cron runs infrastructure/web-box/ship-logs-from-main.sh at 01:20 UTC; /var/log/sourcelibrary/web-box-logs.log says why. The box keeps 14 days, so a fixed run sends what was missed. (#1000)` }
      : { title: `${box}: nightly log copy back`, priority: 'default', body: 'The log copy ran again. (#1000)' });
  }
  return { pages, state: { s5xx: now.s5xx, errors: now.errors, logship: old, missing } };
}

/**
 * The announced state: judge()'s raw reading run through the streak (ALARM_STREAK bad runs to page, as many good
 * to clear; ntfy noise, Derek, 2026-11-30), except a flood or an error storm, which pages on the first run.
 * `was` is the stored firing state: s5xx/errors as announced, p5/pe the runs counted toward a flip. Pure.
 */
export function announce(raw, sum, was = {}) {
  const a5 = streak({ bad: !!was.s5xx, pending: was.p5 }, raw.s5xx, { hard: sum.s5xx >= T.s5xx.flood });
  const ae = streak({ bad: !!was.errors, pending: was.pe }, raw.errors, { hard: sum.errors >= T.errors.hard });
  return { s5xx: a5.bad, errors: ae.bad, share: raw.share, rawS5xx: raw.s5xx, rawErrors: raw.errors, p5: a5.pending, pe: ae.pending };
}

/** The judge must fire on a seeded burst and stay quiet on a day like the measured one. */
export function selfTest() {
  const quiet = judge({ req: 300, s5xx: 2, errors: 1 });
  const burst = judge({ req: 300, s5xx: 30, errors: 0 });
  const errs = judge({ req: 300, s5xx: 0, errors: 12 });
  const busy = judge({ req: 10000, s5xx: 12, errors: 0 }); // 0.12%: not a failing box
  const held = judge({ req: 200, s5xx: 7, errors: 6 }, { s5xx: true, errors: true });
  const flood = judge({ req: 4500, s5xx: 150, errors: 0 }); // 3.3%: under the share, a storm all the same
  const blind = judge({ req: 0, s5xx: 0, errors: 0 }, { s5xx: true, errors: true }, false); // a run that read nothing
  return !quiet.s5xx && !quiet.errors && burst.s5xx && errs.errors && !busy.s5xx && held.s5xx && held.errors
    && flood.s5xx && blind.s5xx && blind.errors;
}

function readState() {
  try { return JSON.parse(readFileSync(STATE_FILE, 'utf8')); } catch { return { boxes: {} }; }
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dry = args.has('--dry-run');
  if (!selfTest()) { console.error('SELF-TEST DID NOT FIRE: the judge is broken. Exit 2.'); process.exit(2); }
  if (!process.env.HCLOUD_TOKEN && existsSync('/root/.hcloud.env')) {
    for (const l of readFileSync('/root/.hcloud.env', 'utf8').split('\n')) { const m = l.match(/^\s*(?:export\s+)?HCLOUD_TOKEN=(.*)$/); if (m) process.env.HCLOUD_TOKEN = m[1].trim().replace(/^(['"])(.*)\1$/, '$2'); }
  }
  const { hetznerAddresses } = await import('../maintenance/machines-heartbeat.mjs');
  const reg = JSON.parse(readFileSync(new URL('../../infrastructure/machines.json', import.meta.url), 'utf8'));
  const ids = new Map(reg.machines.map((m) => [m.name, String(m.provider_id)]));
  const addrs = await hetznerAddresses();
  const state = readState();
  const nowS = Date.now() / 1000;
  let exit = 0;
  const lines = [];
  for (const box of BOXES) {
    const bs = state.boxes[box] || { offsets: {}, ring: [], firing: {} };
    const fresh = !bs.at || nowS - bs.at > GAP_S;
    const addr = addrs.get(ids.get(box));
    let probe;
    try {
      if (!addr) throw new Error('no address in the Hetzner API');
      const out = execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=5', `root@${addr}`, 'python3', '-', `'${JSON.stringify({ ...bs.offsets, __fresh__: fresh }).replaceAll("'", '')}'`], { input: PROBE, encoding: 'utf8', timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'] });
      probe = JSON.parse(out.trim().split('\n').pop());
    } catch (e) {
      const why = String(e.stderr || e.message).trim().split('\n').pop().replaceAll(addr || '<none>', '<addr>');
      const unknown = ((bs.firing || {}).unknown || 0) + 1;
      lines.push(`${box} unknown (${unknown} in a row): ${why}`);
      exit = Math.max(exit, 2);
      if (!dry) {
        const p = unknownPage(box, unknown, why);
        if (p) await ntfyPost(null, { headers: { Title: p.title, Priority: p.priority, Tags: 'web-box' }, body: p.body }).catch((e) => console.error(`ntfy failed: ${e.message}`));
        // the alarms keep their last state and `at` is not moved, so the run that reads again after a long gap is fresh
        state.boxes[box] = { ...bs, firing: { ...(bs.firing || {}), unknown } };
      }
      continue;
    }
    const ring = [...(bs.ring || []).filter((r) => nowS - r.at <= WINDOW_S), { at: Math.round(nowS), req: probe.req, s5xx: probe.s5xx, errors: probe.errors, seeded: probe.seeded }];
    const sum = windowSum(ring, nowS);
    const fw = bs.firing || {};
    // judge() keeps its own threshold hysteresis on the raw reading; announce() adds the streak on top.
    const raw = judge(sum, { s5xx: fw.rawS5xx ?? fw.s5xx, errors: fw.rawErrors ?? fw.errors }, !fresh);
    const now = announce(raw, sum, fw);
    const gone = [!probe.caddy_present && 'the access log /var/log/caddy/sl-web.log', !probe.next_files && 'every /srv/sl-web/log/next-<port>.log'].filter(Boolean);
    now.missing = gone.length > 0;
    now.missingWhat = gone.join(' and ');
    const ageH = logshipAgeH(box, nowS);
    const { pages, state: pf } = pagesFor(box, fw, now, sum, ageH);
    const firing = { ...pf, rawS5xx: now.rawS5xx, rawErrors: now.rawErrors, p5: now.p5, pe: now.pe };
    lines.push(`${box} ${now.s5xx || now.errors ? 'FIRING' : 'ok'}: ${sum.s5xx} 5xx / ${sum.req} req, ${sum.errors} error lines (15 min)${fresh ? ', offsets reset (cannot clear this run)' : ''}${now.missing ? ', LOG MISSING' : ''}${sum.seeded ? ', SEEDED' : ''}; log copy ${ageH == null ? 'never ran' : `${ageH.toFixed(0)} h old`}`);
    if (now.s5xx || now.errors || firing.logship || firing.missing) exit = Math.max(exit, 1);
    if (!dry) {
      for (const p of pages) {
        // wake (#1431): only the 5xx page and its all-clear (readers got errors); the rest goes to the quiet topic
        await ntfyPost(null, { headers: { Title: p.title, Priority: p.priority, Tags: 'web-box' }, body: p.body }, { wake: p.wake, cleared: p.cleared }).catch((e) => console.error(`ntfy failed: ${e.message}`));
      }
      state.boxes[box] = { at: Math.round(nowS), offsets: probe.files, ring, firing };
    }
  }
  const at = new Date().toISOString();
  console.log(args.has('--json') ? JSON.stringify({ at, lines }) : lines.map((l) => `${at} ${l}`).join('\n'));
  if (!dry) { mkdirSync(dirname(STATE_FILE), { recursive: true }); writeFileSync(STATE_FILE, JSON.stringify(state)); }
  process.exit(exit);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((e) => { console.error(`web-box-errors could not run: ${e.message}`); process.exit(2); });
}
