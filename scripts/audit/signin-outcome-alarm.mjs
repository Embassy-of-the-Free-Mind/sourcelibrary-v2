/**
 * signin-outcome-alarm — every 15 minutes on main: are readers actually getting in? Pages once when a rule starts
 * and once when it clears (v3 #1736).
 *
 * Why: `/api/health/auth` (every 10 minutes) checks that sign-in is CONFIGURED: Google discovery answers, the
 * Resend key is valid, AUTH_SECRET exists, users reads. A flow that is configured and still fails for readers was
 * invisible until one wrote to us (#1722, 2026-12-03: "How would we not be alerted on this kind of huge issue?").
 * This reads OUTCOMES: the sign-ins Auth.js recorded (`auth_events`, kind `signin`, src/lib/auth-events.ts) and the
 * error-page landings (`application_errors`, source `auth_error_page`, src/app/auth/error/AuthErrorCapture.tsx).
 *
 * PRIOR ART: scripts/audit/web-box-errors.mjs: the state file, the streak (scripts/lib/alarm-streak.mjs) and one
 * ntfy page per transition (scripts/lib/ntfy-send.mjs), copied in shape. scripts/workers/traffic-anomaly-alert.mjs
 * (hourly, scraper networks) and scripts/workers/daily-health-snapshot.mjs (daily) read neither sign-ins nor
 * auth errors, and their cadences are too slow for a door that sticks; scripts/analytics/auth-events-report.mjs is
 * a one-off report, not a watcher. So this is new rather than an extension.
 *
 * The three rules. The thresholds (T below) were set by replaying 30 days of real rows, 2026-11-03 to 12-03 (#1736):
 *   quiet     no sign-in at all for as long as the same stretch of the clock averaged >= 8 over the previous 7 days:
 *             90 minutes on a busy afternoon, up to 6 hours at night (90, 2 h, 3 h, 4 h, 6 h; the shortest that
 *             reaches 8). A night's usual zero is judged on a long stretch, never on 90 minutes. Replay: 2 pages a
 *             month (2026-11-15 20:45, 11-30 07:15, neither a known outage); armed 98.7% of the time. The issue's first
 *             guess (90 min, average >= 3) would have paged 13 times.
 *   provider  google: no Google sign-in in 3 h, while Google averaged >= 8 in that clock window over 7 days and
 *             email had >= 3 sign-ins in the same 3 h. email: no email sign-in in 3 h while >= 5 distinct readers
 *             were sent a link in it (auth_events magic_link_sent, up to 15 minutes ago). Email is judged on its
 *             measured demand because its quiet afternoons were all lulls in which almost nobody asked for a link
 *             (conversion held at 0.63-0.77 every day of the month). Replay: 0 pages (the first guess: 8).
 *   stuck     >= 5 distinct readers (address prefix + browser) landed on /auth/error in an hour and did not get in:
 *             no sign-in from the same address and browser from an hour before the error to 30 minutes after it.
 *             Only rows classed `human` count, so a bot opening old email links cannot fire it. The hour judged is
 *             the one that ended 30 minutes ago, so every error in it has had its full 30 minutes. Replay: 0 pages;
 *             the most in any hour of the month was 2.
 * Synthetic outages (every sign-in of one kind removed for 4 h from 13:00 UTC on Tuesday 2026-11-24): Google pages
 * 150 min in, email 180 min in, all sign-ins 90 min in (quiet); each clears within 90 min of the end.
 *
 * Paging: a rule pages (high) on the first run that reads it bad: each reading is already 90 minutes to 6 hours of
 * zero, which is the confirmation alarms-and-probes.md asks for. It clears after T.clearRuns good runs in a row
 * (30 minutes), so one sign-in in the middle of an outage does not page "clear" and then "down" again. A good run
 * must SEE the door work (observedGood: a sign-in, of the stopped kind for the provider rule); a rule that merely
 * stopped being armed (night, too few email sign-ins or link requests) holds the alarm up. A page ntfy refuses
 * leaves the state unwritten, so the next run sends it again.
 * "Could not read" is as loud as broken: T.unreadableRuns failed runs in a row (45 minutes) page once, and once more
 * when it reads again. While unreadable, the rules keep their last state.
 *
 * Reads (all read-only, every one an `_id` range: `_id` is an ObjectId stamped at insert, within 1 s of `ts`, and
 * `_id_` is the only index on either collection; plans measured 2026-12-03, all IXSCAN(_id_)):
 *   auth_events         kind signin, 7 days + 6 h back to 5 h 40 min ago, provider only   ~1,100 keys, ~670 rows, ~37 KB
 *   auth_events         signin + magic_link_sent, the last 5 h 40 min, + ip + user_agent   ~30 rows, ~6 KB
 *   application_errors  source auth_error_page, the last 2 h 30 min                        ~20 keys, ~0 rows
 * About 45 KB a run, 96 runs a day: about 130 MB a month.
 * Writes: only its own state file (STATE_FILE below, /var/lib/sourcelibrary/signin-outcome-alarm.json; the --test
 * runs use signin-outcome-alarm.test.json beside it). Nothing reads either but this script.
 *
 * Off switch: `touch /var/lib/sourcelibrary/signin-outcome-alarm.off` (the run prints that it is off and exits 0;
 * rm to turn it back on), or remove the cron line.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/audit/signin-outcome-alarm.mjs [--dry-run] [--json]
 *   ... --replay [--days 30] [--drop google@2026-11-18T13:00Z+4h] [--json]   what the rules would have done
 *   ... --at <iso> --test [--drop ...]    one run as of <iso>, pages titled TEST, kept in a separate test state file
 * Exit: 0 ok, 1 a rule is firing, 2 could not read.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { streak } from '../lib/alarm-streak.mjs';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const T = {
  /** The shortest of these silences the last 7 days would have expected `expect` sign-ins in. */
  quiet: { windowsMin: [90, 120, 180, 240, 360], expect: 8 },
  /** google: zero while it averaged >= minBaseline and email had >= otherMin. email: >= linkReaders asked for a link. */
  provider: { windowMin: 180, otherMin: 3, minBaseline: 8, linkReaders: 5, linkGraceMin: 15 },
  stuck: { windowMin: 60, rescueAfterMin: 30, rescueBeforeMin: 60, minPeople: 5 },
  baselineDays: 7,
  clearRuns: 2,
  unreadableRuns: 3,
};
export const PROVIDERS = { google: 'Google', nodemailer: 'email link' };
export const RULES = ['quiet', 'provider', 'stuck'];

const STATE_FILE = process.env.SIGNIN_ALARM_STATE || '/var/lib/sourcelibrary/signin-outcome-alarm.json';
const TEST_STATE_FILE = process.env.SIGNIN_ALARM_TEST_STATE || '/var/lib/sourcelibrary/signin-outcome-alarm.test.json';
const OFF_FILE = process.env.SIGNIN_ALARM_OFF_FILE || '/var/lib/sourcelibrary/signin-outcome-alarm.off';

const count = (signins, from, to, provider) =>
  signins.reduce((n, s) => n + (s.t >= from && s.t < to && (!provider || s.provider === provider) ? 1 : 0), 0);

/** Mean count in the same clock window on each of the previous `days` days. */
function baseline(signins, now, windowMs, provider, days = T.baselineDays) {
  let sum = 0;
  for (let d = 1; d <= days; d++) sum += count(signins, now - d * DAY - windowMs, now - d * DAY, provider);
  return sum / days;
}

/**
 * Rule 1. signins: [{ t: ms, provider }], covering at least now - 7 d - the longest window. The window is the
 * shortest silence in which the same clock window of the last 7 days averaged `expect` sign-ins: 90 minutes in a
 * busy afternoon, longer at night, so a quiet night is judged on a longer stretch instead of not at all. When even
 * the longest window averaged less, the rule is not armed (armed: false). Pure.
 */
export function quietDoor(signins, now, t = T.quiet) {
  for (const m of t.windowsMin) {
    const base = baseline(signins, now, m * MIN);
    if (base < t.expect) continue;
    const n = count(signins, now - m * MIN, now);
    return { bad: n === 0, armed: true, windowMin: m, n, baseline: base };
  }
  const m = t.windowsMin[t.windowsMin.length - 1];
  return { bad: false, armed: false, windowMin: m, n: count(signins, now - m * MIN, now), baseline: baseline(signins, now, m * MIN) };
}

/**
 * Rule 2. One way in stopped while the other works. Pure.
 *   google  no Google sign-in in 3 h, Google averaged >= minBaseline in that clock window over 7 days, and email
 *           sign-ins >= otherMin in the same 3 h (so the site and the database are up).
 *   email   no email sign-in in 3 h while >= linkReaders distinct readers were sent a link in it (up to 15 minutes
 *           ago, so each has had time to click). The demand is measured, not guessed: an afternoon in which nobody
 *           asked for a link cannot fire it. links: [{ t, key }] from auth_events kind magic_link_sent.
 */
export function providerDown(signins, now, t = T.provider, links = []) {
  const w = t.windowMin * MIN;
  const per = {};
  for (const p of Object.keys(PROVIDERS)) per[p] = { n: count(signins, now - w, now, p), baseline: baseline(signins, now, w, p) };
  const asked = new Set(links.filter((l) => l.t >= now - w && l.t < now - t.linkGraceMin * MIN).map((l) => l.key)).size;
  per.nodemailer.linkReaders = asked;
  const down = [];
  if (per.google.n === 0 && per.google.baseline >= t.minBaseline && per.nodemailer.n >= t.otherMin) down.push('google');
  if (per.nodemailer.n === 0 && asked >= t.linkReaders) down.push('nodemailer');
  return { bad: down.length > 0, down, per };
}

/**
 * Rule 3. errors: [{ t, key, human }], signins: [{ t, key }] where key = address prefix + browser (kept in memory,
 * never printed). Judges the hour [now - 90 min, now - 30 min). Pure.
 */
export function stuckErrors(errors, signins, now, t = T.stuck) {
  const to = now - t.rescueAfterMin * MIN;
  const from = to - t.windowMin * MIN;
  const people = new Map(); // key -> all of their errors in the hour were unrescued
  let visits = 0;
  for (const e of errors) {
    if (!e.human || e.t < from || e.t >= to) continue;
    visits++;
    const rescued = signins.some((s) => s.key === e.key && s.t >= e.t - t.rescueBeforeMin * MIN && s.t <= e.t + t.rescueAfterMin * MIN);
    people.set(e.key, (people.get(e.key) ?? true) && !rescued);
  }
  const stuck = [...people.values()].filter(Boolean).length;
  return { bad: stuck >= t.minPeople, stuck, people: people.size, visits, hourFrom: from };
}

export function evaluate({ signins, errors, links = [] }, now) {
  return { quiet: quietDoor(signins, now), provider: providerDown(signins, now, T.provider, links), stuck: stuckErrors(errors, signins, now) };
}

const hm = (ms) => new Date(ms).toISOString().slice(11, 16);
const fmt1 = (x) => (Math.round(x * 10) / 10).toString();
const dur = (m) => (m % 60 ? `${m} min` : `${m / 60} h`);
const OFF_HINT = `Off switch: touch ${OFF_FILE} on main. (#1736)`;

/** The page for a transition. `r` is the reading; for a clear, the reading that cleared it. Pure. */
export function pageFor(rule, up, r, now, since) {
  const check = 'Check: sign in at https://sourcelibrary.org/auth/signin with Google and with an email link; read https://sourcelibrary.org/api/health/auth; the Vercel function log for /api/auth.';
  const was = since ? ` Started ${new Date(since).toISOString().slice(0, 16).replace('T', ' ')} UTC.` : '';
  if (rule === 'quiet') {
    return up
      ? { title: `Sign-in: no reader has got in for ${dur(r.windowMin)}`, priority: 'high', body: `No sign-in recorded between ${hm(now - r.windowMin * MIN)} and ${hm(now)} UTC. The same ${dur(r.windowMin)} on the last 7 days averaged ${fmt1(r.baseline)}. Either the door is stuck, or sign-ins work and auth_events stopped recording them (then users.lastLogin still moves). ${check} ${OFF_HINT}` }
      : { title: 'Sign-in: readers are getting in again', priority: 'default', body: `${r.n} sign-in(s) in the last ${dur(r.windowMin)}.${was} (#1736)` };
  }
  if (rule === 'provider') {
    const names = (r.down || []).map((p) => PROVIDERS[p]).join(' and ');
    const per = Object.entries(r.per || {}).map(([p, v]) => `${PROVIDERS[p]} ${v.n} (7-day average ${fmt1(v.baseline)}${v.linkReaders != null ? `; ${v.linkReaders} readers sent a link` : ''})`).join(', ');
    const why = (r.down || []).map((p) => (p === 'google' ? 'no Google sign-in in 3 hours while email sign-ins go through' : `${r.per.nodemailer.linkReaders} readers were sent an email link in 3 hours and none signed in with one`)).join('; ');
    return up
      ? { title: `Sign-in: ${names} sign-ins stopped`, priority: 'high', body: `${why[0].toUpperCase()}${why.slice(1)}. Last 3 h: ${per}. ${check} ${OFF_HINT}` }
      : { title: 'Sign-in: both ways in work again', priority: 'default', body: `Last 3 h: ${per}.${was} (#1736)` };
  }
  return up
    ? { title: `Sign-in: ${r.stuck} readers hit an error and did not get in`, priority: 'high', body: `Between ${hm(r.hourFrom)} and ${hm(r.hourFrom + HOUR)} UTC, ${r.stuck} distinct readers (classed human) landed on /auth/error and no sign-in followed from the same address and browser within 30 minutes (${r.visits} error visits from ${r.people} readers). The usual is 0 to 2 in an hour. Read application_errors source auth_error_page for the error codes. ${check} ${OFF_HINT}` }
    : { title: 'Sign-in: error-page readers are getting in again', priority: 'default', body: `${r.stuck} reader(s) stuck in the hour from ${hm(r.hourFrom)} UTC.${was} (#1736)` };
}

/**
 * A firing rule clears only on what was observed: a sign-in of the kind that stopped. A reading that is "not bad"
 * only because the rule is no longer armed (night thins the baseline, email drops under 3, nobody asks for a link)
 * says nothing about the door, so it holds the alarm up instead of paging "getting in again" over a zero. Pure.
 */
export function observedGood(rule, r, was) {
  if (rule === 'quiet') return r.n > 0;
  if (rule === 'provider') return (was.down || []).every((p) => (r.per?.[p]?.n ?? 0) > 0);
  return true; // stuck: fewer stuck readers IS the observation
}

/**
 * One run: readings through the streak, pages for each transition. state: { rules: { quiet: { bad, pending, since } … } }.
 * Pure; returns the new state and the pages to send.
 */
export function step(state, readings, now) {
  const rules = { ...(state?.rules || {}) };
  const pages = [];
  for (const rule of RULES) {
    const was = rules[rule] || { bad: false, pending: 0 };
    const r = readings[rule];
    const held = !!was.bad && !r.bad && !observedGood(rule, r, was);
    const s = streak(was, r.bad || held, { raiseRuns: 1, clearRuns: T.clearRuns });
    const since = s.changed && s.bad ? now : was.since;
    rules[rule] = { bad: s.bad, pending: s.pending, since: s.bad ? since : undefined };
    if (rule === 'provider' && s.bad) rules[rule].down = r.bad ? r.down : was.down;
    if (s.changed) pages.push({ rule, up: s.bad, ...pageFor(rule, s.bad, r, now, was.since) });
  }
  return { state: { ...state, rules, unreadable: 0, unreadableSince: undefined }, pages };
}

/** A run that could not read: the rules keep their state; the Nth such run in a row pages once. Pure. */
export function stepUnreadable(state, why, now) {
  const n = (Number(state?.unreadable) || 0) + 1;
  const pages = n === T.unreadableRuns
    ? [{ rule: 'unreadable', up: true, title: 'Sign-in alarm cannot read', priority: 'high', body: `${n} runs in a row (${n * 15} min) could not read auth_events / application_errors: ${why}. Until it reads again this alarm says nothing about sign-in. ${OFF_HINT}` }]
    : [];
  return { state: { ...state, unreadable: n, unreadableSince: state?.unreadableSince ?? now }, pages };
}

/** After an unreadable stretch that paged, the first good read says so. Pure. */
export function readAgainPage(state) {
  return (Number(state?.unreadable) || 0) >= T.unreadableRuns
    ? { rule: 'unreadable', up: false, title: 'Sign-in alarm reads again', priority: 'default', body: `Could not read for ${state.unreadable} runs; reading again. (#1736)` }
    : null;
}

/** Replay the rules every `stepMin` minutes over [from, to). Returns the pages it would have sent. Pure. */
export function replay(rows, from, to, stepMin = 15) {
  let state = {};
  const out = [];
  for (let now = from; now < to; now += stepMin * MIN) {
    const r = step(state, evaluate(rows, now), now);
    state = r.state;
    for (const p of r.pages) out.push({ at: now, ...p });
  }
  return out;
}

/** --drop provider@isoStart+Nh: remove that provider's sign-ins in the window (a synthetic outage). Pure. */
export function applyDrop(rows, spec) {
  if (!spec) return rows;
  const m = String(spec).match(/^(\w+|all)@(.+?)\+(\d+(?:\.\d+)?)h$/);
  if (!m) throw new Error(`--drop wants provider@ISO+Nh, got ${spec}`);
  const [, prov, iso, h] = m;
  const a = Date.parse(iso);
  const b = a + Number(h) * HOUR;
  if (!Number.isFinite(a)) throw new Error(`--drop: bad time ${iso}`);
  const keep = (s) => !(s.t >= a && s.t < b && (prov === 'all' || s.provider === prov));
  return { ...rows, signins: rows.signins.filter(keep), drop: { provider: prov, from: a, to: b } };
}

// ---------------------------------------------------------------------------------------------- the runner

async function loadRows(db, from, to) {
  const { ObjectId } = await import('mongodb');
  const oid = (ms) => ObjectId.createFromTime(Math.floor(ms / 1000));
  const keyed = Math.max(from, to - T.provider.windowMin * MIN - T.stuck.rescueAfterMin * MIN - T.stuck.windowMin * MIN - T.stuck.rescueBeforeMin * MIN - 10 * MIN);
  // ObjectId time is whole seconds: the inner boundary is exact (no row in both reads); the outer end takes the
  // current second and the rows are trimmed to t < to below.
  const range = (a, b, end = false) => ({ $gte: oid(a), $lt: oid(end ? b + 1000 : b) });
  const ae = db.collection('auth_events');
  // Counts need only the provider; the join key is read only for the last few hours.
  const plain = await ae.find({ _id: range(from, keyed), kind: 'signin' }, { projection: { provider: 1 } }).toArray();
  const recent = await ae.find({ _id: range(keyed, to, true), kind: { $in: ['signin', 'magic_link_sent'] } }, { projection: { kind: 1, provider: 1, ip: 1, user_agent: 1 } }).toArray();
  const errs = await db.collection('application_errors')
    .find({ _id: range(Math.max(from, to - 2 * HOUR - 30 * MIN), to, true), source: 'auth_error_page' }, { projection: { ip: 1, user_agent: 1, traffic_class: 1 } }).toArray();
  const key = (d) => `${d.ip ?? ''}|${d.user_agent ?? ''}`;
  const signins = [
    ...plain.map((d) => ({ t: d._id.getTimestamp().getTime(), provider: d.provider })),
    ...recent.filter((d) => d.kind === 'signin').map((d) => ({ t: d._id.getTimestamp().getTime(), provider: d.provider, key: key(d) })),
  ].filter((s) => s.t < to);
  const links = recent.filter((d) => d.kind === 'magic_link_sent').map((d) => ({ t: d._id.getTimestamp().getTime(), key: key(d) })).filter((l) => l.t < to);
  const errors = errs.map((d) => ({ t: d._id.getTimestamp().getTime(), key: key(d), human: d.traffic_class === 'human' })).filter((e) => e.t < to);
  return { signins, errors, links };
}

/** The replay reads every row with its key (30 days is ~4,000 sign-ins and ~140 errors). */
async function loadAll(db, from, to) {
  const { ObjectId } = await import('mongodb');
  const range = { $gte: ObjectId.createFromTime(Math.floor(from / 1000)), $lt: ObjectId.createFromTime(Math.floor(to / 1000)) };
  const key = (d) => `${d.ip ?? ''}|${d.user_agent ?? ''}`;
  const s = await db.collection('auth_events').find({ _id: range, kind: { $in: ['signin', 'magic_link_sent'] } }, { projection: { kind: 1, provider: 1, ip: 1, user_agent: 1 } }).toArray();
  const e = await db.collection('application_errors').find({ _id: range, source: 'auth_error_page' }, { projection: { ip: 1, user_agent: 1, traffic_class: 1 } }).toArray();
  return {
    signins: s.filter((d) => d.kind === 'signin').map((d) => ({ t: d._id.getTimestamp().getTime(), provider: d.provider, key: key(d) })),
    links: s.filter((d) => d.kind === 'magic_link_sent').map((d) => ({ t: d._id.getTimestamp().getTime(), key: key(d) })),
    errors: e.map((d) => ({ t: d._id.getTimestamp().getTime(), key: key(d), human: d.traffic_class === 'human' })),
  };
}

function readState(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return {}; }
}

async function send(p, test) {
  const { ntfyPost } = await import('../lib/ntfy-send.mjs');
  const title = test ? `TEST ${p.title}` : p.title;
  const res = await ntfyPost(null, { method: 'POST', headers: { Title: title, Priority: p.priority, Tags: p.up ? 'door,rotating_light' : 'door,white_check_mark' }, body: test ? `TEST, not a real outage. ${p.body}` : p.body });
  let id = null;
  try { id = (await res.json()).id; } catch { /* not JSON: leave null */ }
  console.log(`sent: ${title}${id ? ` (ntfy id ${id})` : ''}${res.ok ? '' : ` HTTP ${res.status}`}`);
  return res.ok;
}

/**
 * Send every page; true only if ntfy took them all. A refused page (429, 5xx) leaves the state file unwritten, so
 * the next run sees the same transition and sends it again instead of losing it (a rule pages only on a change).
 */
async function sendAll(pages, test) {
  let ok = true;
  for (const p of pages) { try { if (!(await send(p, test))) ok = false; } catch (e) { ok = false; console.log(`send failed: ${p.title}: ${String(e.message).slice(0, 120)}`); } }
  return ok;
}

const arg = (args, name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };

async function main() {
  const args = process.argv.slice(2);
  const has = (f) => args.includes(f);
  const json = has('--json');
  if (has('--replay')) return replayMain(args, json);
  const test = has('--test');
  if (!test && existsSync(OFF_FILE)) { console.log(`${new Date().toISOString()} off (${OFF_FILE} exists)`); return 0; }
  const dry = has('--dry-run');
  const now = arg(args, '--at') ? Date.parse(arg(args, '--at')) : Date.now();
  if (!Number.isFinite(now)) throw new Error('--at: bad time');
  if (arg(args, '--at') && !test && !dry) throw new Error('--at runs only with --test or --dry-run (it must not move the live state)');
  const file = test ? TEST_STATE_FILE : STATE_FILE;
  let state = readState(file);
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20_000 });
  let rows;
  try {
    if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI not set');
    await client.connect();
    const db = client.db(process.env.MONGODB_DB || 'bookstore');
    rows = applyDrop(await loadRows(db, now - T.baselineDays * DAY - Math.max(T.provider.windowMin, ...T.quiet.windowsMin) * MIN - 5 * MIN, now), arg(args, '--drop'));
  } catch (e) {
    const why = String(e.message).replace(/mongodb(\+srv)?:\/\/\S+/g, '<uri>').slice(0, 200);
    const r = stepUnreadable(state, why, now);
    console.log(`${new Date(now).toISOString()} could not read (${r.state.unreadable} in a row): ${why}`);
    if (!dry && (await sendAll(r.pages, test))) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, JSON.stringify(r.state)); }
    return 2;
  } finally {
    await client.close().catch(() => {});
  }
  const back = readAgainPage(state);
  const readings = evaluate(rows, now);
  const r = step(state, readings, now);
  const firing = RULES.filter((k) => r.state.rules[k].bad);
  const line = `${new Date(now).toISOString()} ${firing.length ? `FIRING ${firing.join(',')}` : 'ok'}: quiet ${readings.quiet.n} in ${dur(readings.quiet.windowMin)} (7-day ${fmt1(readings.quiet.baseline)}${readings.quiet.armed ? '' : ', not armed'}); `
    + `3 h ${Object.entries(readings.provider.per).map(([p, v]) => `${p} ${v.n} (${fmt1(v.baseline)})`).join(', ')}, ${readings.provider.per.nodemailer.linkReaders} link readers; `
    + `stuck ${readings.stuck.stuck} of ${readings.stuck.people} error readers (${readings.stuck.visits} visits) in the hour from ${hm(readings.stuck.hourFrom)}`
    + `${rows.drop ? `; DROP ${rows.drop.provider} ${new Date(rows.drop.from).toISOString()}..${new Date(rows.drop.to).toISOString()}` : ''}${test ? '; TEST' : ''}`;
  console.log(json ? JSON.stringify({ at: new Date(now).toISOString(), readings, pages: r.pages, state: r.state }) : line);
  if (!dry) {
    if (await sendAll([...(back ? [back] : []), ...r.pages], test)) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ ...r.state, at: new Date(now).toISOString() }));
    } else {
      console.log('a page was refused: state not advanced, the next run sends it again');
      return 2;
    }
  } else {
    for (const p of r.pages) console.log(`would send: ${p.title}`);
  }
  return firing.length ? 1 : 0;
}

async function replayMain(args, json) {
  const days = Number(arg(args, '--days') || 30);
  const to = arg(args, '--to') ? Date.parse(arg(args, '--to')) : Math.floor(Date.now() / (15 * MIN)) * 15 * MIN;
  const from = to - days * DAY;
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  let rows;
  try {
    rows = await loadAll(client.db(process.env.MONGODB_DB || 'bookstore'), from - T.baselineDays * DAY - 7 * HOUR, to);
  } finally { await client.close(); }
  rows = applyDrop(rows, arg(args, '--drop'));
  const pages = replay(rows, from, to);
  if (json) { console.log(JSON.stringify({ from, to, signins: rows.signins.length, errors: rows.errors.length, drop: rows.drop, pages })); return 0; }
  console.log(`replay ${new Date(from).toISOString()} .. ${new Date(to).toISOString()}, every 15 min; ${rows.signins.length} sign-ins, ${rows.errors.length} error rows read${rows.drop ? `; DROP ${rows.drop.provider} from ${new Date(rows.drop.from).toISOString()} for ${(rows.drop.to - rows.drop.from) / HOUR} h` : ''}`);
  for (const rule of RULES) {
    const ups = pages.filter((p) => p.rule === rule && p.up);
    console.log(`${rule}: ${ups.length} page(s)`);
    for (const p of pages.filter((q) => q.rule === rule)) console.log(`  ${new Date(p.at).toISOString().slice(0, 16)} ${p.up ? 'START' : 'clear'}  ${p.title}`);
  }
  if (rows.drop) {
    const first = pages.find((p) => p.up && p.at >= rows.drop.from && p.at <= rows.drop.to + 3 * HOUR);
    console.log(first ? `synthetic outage: first page ${Math.round((first.at - rows.drop.from) / MIN)} min in (${first.rule})` : 'synthetic outage: NO page');
  }
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => process.exit(code ?? 0)).catch((e) => { console.error(`signin-outcome-alarm could not run: ${String(e.message).replace(/mongodb(\+srv)?:\/\/\S+/g, '<uri>')}`); process.exit(2); });
}
