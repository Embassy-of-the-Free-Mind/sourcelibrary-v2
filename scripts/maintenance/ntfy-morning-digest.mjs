#!/usr/bin/env node
/**
 * ntfy-morning-digest — the night's job and spend detail, posted SILENT (priority min) since 2026-12-03 (#1431).
 *
 * The one message with sound each morning is the brief (scripts/maintenance/situation.mjs --brief --send, 07:23
 * Amsterdam). Two morning messages at default priority overlapped, and on 2026-12-03 they disagreed ("dial UNSET" /
 * "Stuck: nothing" here, "dial $0/day" / 12 broken there). What only this digest knew (jobs that did not land, the
 * spend check, the edge cache, feedback, stops) is now a Broke line in the brief when it is not fine; this message
 * stays in the topic's list at min, for the job names and decision links, and makes no sound. Nothing reads it back
 * from the topic (classifyNtfy reads job titles, not this one).
 *
 * PRIOR ART: scripts/maintenance/daily-digest.mjs on branch job-daily-digest (PR #5445, #5441,
 *   unmerged, tier:hold since 2026-10-01) — delivers by Telegram/GitHub, scans a month of
 *   Supabase usage per run, and reads the private ops repo's DECISIONS-PENDING.md; Derek's
 *   2026-10-07 tiering asks for ntfy, decisions.txt, and both job boxes. Its "unreadable is said,
 *   never omitted" rule is kept here. scripts/workers/daily-health-snapshot.mjs — corpus counts
 *   (pages translated/OCR'd), not ops; now low priority. scripts/audit/spend-daily.mjs — its
 *   07:00Z ops_reports row (spend-daily-<day>) is READ for the envelope + dial verdict, not
 *   recomputed. scripts/lib/spend-guard.mjs — readDailyBudgetUsd() for the dial.
 *   /root/bin/claude-job.sh status — job states (LIVE hb age, DIED, GAVE-UP), parsed here.
 *
 * What it says (≤ 15 body lines, plain text, full URLs):
 *   - jobs that finished in the ntfy window, on BOTH boxes (from the topic's own history:
 *     ntfy.sh keeps ~12 h, so at 06:00Z that is roughly 18:00–06:00Z), and the ones that did not land
 *   - yesterday's metered Gemini spend (both stores) vs the dial, plus the latest spend-daily verdict
 *     and envelopes at ≥ 90 % of cap (that row is written at 07:00Z, so at 06:00Z it is a day older)
 *   - decisions waiting: new lines in decisions.txt + decision pages from both boxes, top 3 with URLs
 *   - untriaged decisions: rows with no mark on every box (main's file + `box.sh others decisions`) (#8551)
 *   - anything stuck: LIVE jobs with a stale heartbeat, DIED jobs, waiter scripts still running
 *   - tier:hold PRs waiting on Derek
 *   - critical activity: N/N fresh, the stale ones named (scripts/audit/critical-activity-watch.mjs, v3 #1934)
 *   - yesterday's edge-cache share, one line (scripts/workers/edge-cache-daily.mjs, v3 #1051)
 *   - feedback: open rows nobody routed, drafted or closed after 48 h, and reply drafts waiting
 *     (scripts/audit/feedback-untriaged.mjs, v3 #1286)
 *
 * Every source is read independently; one that fails prints "<section>: unreadable (<why>)" and the
 * digest still goes out. Reads only; no model call; writes nothing but the one ntfy message.
 *
 * Run:
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/ntfy-morning-digest.mjs --dry-run
 *   node --env-file=/root/sourcelibrary/.env.production.local scripts/maintenance/ntfy-morning-digest.mjs
 * Env: MONGODB_URI, SUPABASE_SERVICE_ROLE_KEY; NTFY_DIGEST_TOPIC overrides the topic (testing).
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ntfyFetch, ntfyPollEach, ntfyQuietUrl, ntfyUrl } from '../lib/ntfy-send.mjs';

export const MAX_BODY_LINES = 15;
const TOPIC = process.env.NTFY_DIGEST_TOPIC || ntfyUrl();
// Issues opened before 2026-11-12 stay on the public v2 repo; work moved to the private v3 that day (v3#1).
const REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v2';
const GH = `https://github.com/${REPO}`;
const PR_REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v3';
const PR_GH = `https://github.com/${PR_REPO}`;
/** From this day a bare #N written by a job is a v3 issue (CLAUDE.md: "a bare #N means v3"). */
export const V3_FROM = '2026-11-12';
const JOB_SH = '/root/bin/claude-job.sh';
const DECISIONS = '/root/claude-jobs/decisions.txt';
const HB_STALE_MIN = 15;
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://pg-api.sourcelibrary.org';

// ───────────────────────────────────────────── pure helpers (unit-tested)

const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const money = (n) => '$' + (n >= 1000 ? Math.round(n).toLocaleString('en-US') : n.toFixed(2));
const list = (names, n = 4) => names.slice(0, n).join(', ') + (names.length > n ? ` +${names.length - n}` : '');
/**
 * A row's issue ref → full URL, so the phone can tap it. The ref is the row's trailing "(#N)" when it has one, else
 * its last #N. "v2#N" / "v3#N" say their repo. A bare #N is v3 when the row is dated on or after V3_FROM; on an older
 * row, or with no date, it could be either repo, so it is left unlinked rather than guessed (#1431: on 2026-12-03 all
 * three links, #1613, #1409 and #380, opened the wrong v2 issue).
 */
export const issueUrl = (s, day = null) => {
  const refs = [...String(s).matchAll(/(?:\b(v[23]) ?)?#(\d{1,5})\b/g)];
  if (!refs.length) return null;
  const tail = String(s).match(/\((?:(v[23]) ?)?#(\d{1,5})\)\s*$/);
  const [, repo, n] = tail || refs[refs.length - 1];
  const where = repo === 'v2' ? REPO : repo === 'v3' || (day && day >= V3_FROM) ? PR_REPO : null;
  return where ? `https://github.com/${where}/issues/${n}` : null;
};

/** A job notice that is not "landed": group 1 the outcome, group 2 "<job> (<box>)". The brief reads it too (#1431). */
export const NOT_LANDED_TITLE = /^Job (finished but did NOT land|GAVE UP|DIED twice, not resumed|done, report not found): (.+)$/;

/**
 * Bucket the topics' history (ntfy JSON lines) into job outcomes and decision pages. `quietTopic` (the quiet topic's
 * name, #1431): its messages at default or louder are the alarms that would have buzzed before the split; they are
 * counted by title in `quiet`, so the digest lists what the phone no longer says.
 */
export function classifyNtfy(jsonl, quietTopic = null) {
  const out = { landed: [], notLanded: [], decisions: [], since: null, total: 0, quiet: { n: 0, high: 0, titles: {}, top: {} } };
  for (const line of String(jsonl || '').split('\n')) {
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.event !== 'message') continue;
    out.total++;
    if (out.since == null || m.time < out.since) out.since = m.time;
    const t = m.title || '';
    if (quietTopic && m.topic === quietTopic && (m.priority ?? 3) >= 3) {
      out.quiet.n++;
      if ((m.priority ?? 3) >= 4) out.quiet.high++;
      const k = t || '(no title)';
      out.quiet.titles[k] = (out.quiet.titles[k] || 0) + 1;
      out.quiet.top[k] = Math.max(out.quiet.top[k] || 0, m.priority ?? 3);
    }
    let x;
    if ((x = t.match(/^Job done \+ landed: (.+)$/))) out.landed.push(x[1]);
    else if ((x = t.match(NOT_LANDED_TITLE))) out.notLanded.push(x[2]);
    else if ((x = t.match(/^Job (.+): (\d+) decision\(s\) for Derek$/))) out.decisions.push({ name: x[1], n: Number(x[2]) });
  }
  return out;
}

/** decisions.txt rows ("YYYY-MM-DD | job | DECISION: …") dated on/after `sinceDay`, newest first. */
export function recentDecisions(text, sinceDay) {
  return String(text || '').split('\n')
    .map((l) => l.match(/^(\d{4}-\d\d-\d\d) \| ([^|]+) \| DECISION: (.*)$/))
    .filter((m) => m && m[1] >= sinceDay)
    .map((m) => ({ day: m[1], job: m[2].trim(), text: m[3].trim() }))
    .reverse();
}

/**
 * Unmarked decisions.txt rows: a triaged row starts with a mark ("[TRIAGED …]", "[DECIDED …]"), so a row
 * that still starts with its date is waiting on someone. `old` counts rows more than `ageDays` old (#8551:
 * 127 waited a week with no reader). Rows before MARKS_FROM predate marking in place (#7268 began it on the
 * 2026-10-17 rows; earlier sweeps kept their verdicts in reports), so they are not counted.
 */
export const MARKS_FROM = '2026-10-17';
export function untriagedDecisions(text, today, ageDays = 7) {
  const cut = new Date(Date.parse(today) - ageDays * 864e5).toISOString().slice(0, 10);
  const days = untriagedRows(text).map((r) => r.day);
  return { total: days.length, old: days.filter((d) => d < cut).length };
}

/** The unmarked rows themselves, file order (oldest first): { day, job, text }. work-board-push carries them to `situation` (#368). */
export function untriagedRows(text) {
  return String(text || '').split('\n')
    .map((l) => l.match(/^(\d{4}-\d\d-\d\d) \| ([^|]+) \| DECISION: (.*)$/))
    .filter((m) => m && m[1] >= MARKS_FROM)
    .map((m) => ({ day: m[1], job: m[2].trim(), text: m[3].trim() }));
}

/** `box.sh others decisions` output ("== <box>" headers, then that box's rows) → { box: text }. */
export function splitBoxes(text) {
  const out = {};
  let cur = null;
  for (const l of String(text || '').split('\n')) {
    const m = l.match(/^== (\S+)$/);
    if (m) { cur = m[1]; out[cur] = ''; } else if (cur) out[cur] += l + '\n';
  }
  return out;
}

/** `claude-job.sh status` lines → what is stuck. */
export function stuckJobs(statusText, staleMin = HB_STALE_MIN) {
  const stuck = [];
  for (const l of String(statusText || '').split('\n')) {
    let m;
    if ((m = l.match(/^LIVE\s+(\S+)\s+hb=(\d+)m/)) && Number(m[2]) >= staleMin) stuck.push(`${m[1]} (LIVE, heartbeat ${m[2]}m old)`);
    else if ((m = l.match(/^DIED\s+(\S+)/))) stuck.push(`${m[1]} (DIED)`);
  }
  return stuck;
}

/** Envelopes from a spend-daily row at ≥ 90 % and < 100 % of cap (over-cap ones are closed by the gate). */
export function nearCap(envelopes = []) {
  return envelopes
    .filter((e) => e.budget_usd > 0 && e.spent_usd != null && e.spent_usd / e.budget_usd >= 0.9 && e.spent_usd < e.budget_usd)
    .map((e) => `${e.tag} ${Math.round((e.spent_usd / e.budget_usd) * 100)}% (${money(e.spent_usd)}/${money(e.budget_usd)})`);
}

/**
 * Compose the body. Each section is data or { error }; an error prints "unreadable", never nothing
 * (an omitted line reads as "all clear").
 */
export function formatDigest(d) {
  const L = [];
  const un = (label, e) => `${label}: unreadable (${clip(e, 80)})`;

  // Critical activity (v3 #1934): every backup and critical job judged by its product, first so silence means something.
  if (d.critical?.error) L.push(un('critical activity', d.critical.error));
  else if (d.critical) L.push(clip(d.critical.line, 300));

  const n = d.ntfy;
  if (n?.error) L.push(un('Jobs overnight', n.error));
  else {
    const from = n.since ? new Date(n.since * 1000).toISOString().slice(11, 16) + 'Z' : '?';
    L.push(`Jobs since ${from}: ${n.landed.length} landed${n.landed.length ? ` (${list(n.landed)})` : ''}`);
    if (n.pollError) L.push(un('  ntfy (part)', n.pollError));
    if (n.notLanded.length) L.push(`  did NOT land / gave up: ${n.notLanded.length} (${list(n.notLanded)})`);
    // the alarms that no longer make a sound (#1431): one line, the loudest titles first
    if (n.quiet?.n) {
      // Loudest first, then most frequent. Every high (priority 4-5) title is named, however rare: a one-off urgent
      // alarm must not shrink to a "+1" (#1431 review). The rest are capped at four.
      const pri = n.quiet.top || {};
      const fmt = ([t, c]) => `${clip(t, 60)}${c > 1 ? ` ×${c}` : ''}${(pri[t] ?? 3) >= 5 ? ' (urgent)' : ''}`;
      const rows = Object.entries(n.quiet.titles).sort((a, b) => (pri[b[0]] ?? 3) - (pri[a[0]] ?? 3) || b[1] - a[1]);
      const high = rows.filter(([t]) => (pri[t] ?? 3) >= 4).map(fmt);
      const rest = rows.filter(([t]) => (pri[t] ?? 3) < 4).map(fmt);
      L.push(`Quiet alarms (no sound, #1431): ${n.quiet.n}, ${n.quiet.high} high: ${[...high, list(rest, high.length ? 3 : 4)].filter(Boolean).join(', ')}`);
    }
  }

  const s = d.spend;
  if (s?.error) L.push(un(`Spend ${d.yesterday}`, s.error));
  else L.push(`Spend ${d.yesterday}: ${money(s.usd)} metered (both stores${s.partial ? ', PARTIAL' : ''}) · ${s.dial}`);
  const r = d.spendDaily;
  if (r?.error) L.push(un('Spend check', r.error));
  else {
    L.push(`  check ${r.day}: ${clip(r.line.replace(/^spend check: /, ''), 150)}`);
    if (r.nearCap.length) L.push(`  envelopes ≥90% of cap: ${list(r.nearCap, 3)}`);
  }

  // Edge cache (v3 #1051): the newest daily row. Omitted when the caller has no `edgeCache` key; unreadable says so.
  if (d.edgeCache?.error) L.push(un('Edge cache', d.edgeCache.error));
  else if (d.edgeCache) L.push(clip(d.edgeCache.line, 200));

  const dec = d.decisions;
  if (dec?.error) L.push(un('Decisions', dec.error));
  else {
    const pages = d.ntfy?.error ? '' : ` · ${d.ntfy.decisions.reduce((a, x) => a + x.n, 0)} paged from both boxes since ${d.ntfyFrom}`;
    L.push(`Decisions logged since ${dec.sinceDay}: ${dec.rows.length} on hetzner${pages}`);
    for (const x of dec.rows.slice(0, 3)) {
      const url = issueUrl(x.text, x.day);
      L.push(`  ${x.job}: ${clip(x.text.replace(/\s*\(#\d+\)\s*$/, ''), 150)}${url ? ' ' + url : ''}`);
    }
  }

  const u = d.untriaged;
  if (u?.error) L.push(un('Untriaged decisions', u.error));
  else if (u) {
    const boxes = Object.entries(u.boxes);
    const sum = (k) => boxes.reduce((a, [, v]) => a + (v.error ? 0 : v[k]), 0);
    L.push(`Untriaged decisions: ${sum('total')} (${sum('old')} over 7 days) · ` +
      boxes.map(([b, v]) => `${b} ${v.error ? '?' : v.total}`).join(', ') + ` · sweep as in ${GH}/issues/8551`);
  }

  const st = d.stuck;
  if (st?.error) L.push(un('Stuck', st.error));
  else L.push(st.items.length ? `Stuck: ${list(st.items, 3)}` : 'Stuck: nothing (no stale heartbeat, no DIED job)');
  if (d.waiters && !d.waiters.error && d.waiters.length) L.push(`  waiters running: ${list(d.waiters, 3)}`);

  const h = d.holds;
  if (h?.error) L.push(un('tier:hold PRs', h.error));
  else L.push(`tier:hold PRs waiting: ${h.length} ${PR_GH}/pulls?q=is%3Aopen+label%3Atier%3Ahold`);

  // Feedback (v3 #1286): omitted when the caller has no `feedback` key; an unreadable read says so.
  if (d.feedback?.error) L.push(un('Feedback', d.feedback.error));
  else if (d.feedback) L.push(clip(d.feedback.line, 200));

  // Stops (#8283, STOP_ROWS): omitted when the caller has no `stops` key; an unreadable read says so.
  if (d.stops?.error) L.push(un('Stops', d.stops.error));
  else if (d.stops) {
    const s = d.stops;
    L.push(s.length ? `Stops: ${s.length} past review / unowned: ${list(s.map((x) => `${x.key.split('/').slice(-2).join('/')}${x.issue ? ` ${x.issue_repo && x.issue_repo !== 'v2' ? x.issue_repo : ''}#${x.issue}` : ' NO OWNER'}`), 3)} https://sourcelibrary.org/admin/pipeline/now` : 'Stops: every stop has an owner and is in date');
  }

  if (L.length > MAX_BODY_LINES) return [...L.slice(0, MAX_BODY_LINES - 1), '…(cut at 15 lines)'].join('\n');
  return L.join('\n');
}

// ───────────────────────────────────────────── collectors (I/O)

const sh = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60000 });
const settle = async (fn) => { try { return await fn(); } catch (e) { return { error: e.message || String(e) }; } };

async function readNtfy() {
  // both topics (#1431): job notices and every alarm that may not wake the phone are on the quiet one
  if (process.env.NTFY_DIGEST_TOPIC) {
    const res = await ntfyFetch(`${TOPIC}/json?poll=1&since=24h`, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`ntfy HTTP ${res.status}`);
    return classifyNtfy(await res.text());
  }
  // one topic unreadable keeps the other and says which is missing; both unreadable is the section's error
  const each = await ntfyPollEach('/json?poll=1&since=24h', { signal: AbortSignal.timeout(20000) });
  const ok = each.filter((r) => !r.error);
  if (!ok.length) throw each[0].error;
  const n = classifyNtfy(ok.map((r) => r.text.trim()).filter(Boolean).join('\n'), ntfyQuietUrl().split('/').pop() || null);
  const bad = each.filter((r) => r.error);
  if (bad.length) n.pollError = bad.map((r) => `${r.which} topic: ${r.error.message || r.error}`).join('; ');
  return n;
}

/** Yesterday's metered Gemini spend, BOTH stores (they are disjoint per row — sum, never pick). */
async function readSpend(db, ObjectId, dayStart, dayEnd) {
  const { dialText } = await import('../lib/spend-guard.mjs');
  const control = await db.collection('system_config').findOne({ _id: 'processing_control' });
  const id = (d) => ObjectId.createFromTime(Math.floor(d.getTime() / 1000));
  const [m] = await db.collection('gemini_usage').aggregate([
    { $match: { _id: { $gte: id(dayStart), $lt: id(dayEnd) } } },
    { $group: { _id: null, usd: { $sum: { $ifNull: ['$cost_usd', 0] } } } },
  ], { maxTimeMS: 120000 }).toArray();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY missing');
  let supa = 0, partial = false;
  for (let from = 0; ; from += 1000) {
    if (from >= 200_000) { partial = true; break; } // a lower bound, said as PARTIAL
    const resp = await fetch(`${SUPABASE_URL}/rest/v1/gemini_usage?select=cost_usd&timestamp=gte.${dayStart.toISOString()}&timestamp=lt.${dayEnd.toISOString()}&order=id.asc`,
      { headers: { apikey: key, Authorization: `Bearer ${key}`, Range: `${from}-${from + 999}` }, signal: AbortSignal.timeout(30000) });
    if (!resp.ok && resp.status !== 206) throw new Error(`Supabase HTTP ${resp.status}`);
    const rows = await resp.json();
    for (const r of rows) supa += r.cost_usd || 0;
    if (rows.length < 1000) break;
  }
  return { usd: (m?.usd || 0) + supa, partial, dial: dialText(control) };
}

async function readSpendDaily(db) {
  const r = await db.collection('ops_reports').find({ type: 'spend_daily' }).sort({ day: -1 }).limit(1).next();
  if (!r) throw new Error('no spend_daily row');
  return { day: r.day, line: r.line || r.status, nearCap: nearCap(r.checks?.envelopes?.envelopes) };
}

function readDecisions(sinceDay) {
  return { sinceDay, rows: recentDecisions(fs.readFileSync(DECISIONS, 'utf8'), sinceDay) };
}

/** This box's file plus the others' over the mesh (the last 300 rows each). An unreachable box says "?". */
function readUntriaged(today) {
  const boxes = { main: untriagedDecisions(fs.readFileSync(DECISIONS, 'utf8'), today) };
  let others = {};
  try { others = splitBoxes(sh('/root/bin/box.sh', ['others', 'decisions'])); } catch (e) { others = splitBoxes(e.stdout); }
  for (const b of ['gex45', 'l7a', 'cloudlayer']) {
    boxes[b] = others[b]?.trim() ? untriagedDecisions(others[b], today) : { error: 'unreachable' };
  }
  return { boxes };
}

function readStuck() {
  return { items: stuckJobs(sh(JOB_SH, ['status', '3'])) };
}

function readWaiters() {
  return sh('ps', ['-eo', 'args=']).split('\n')
    .filter((a) => /^(\/bin\/)?(ba)?sh \S*waiter\S*/.test(a) || /^node \S*waiter\S*/.test(a))
    .map((a) => path.basename(a.split(/\s+/)[1]));
}

/** The newest edge-cache row (scripts/workers/edge-cache-daily.mjs), as its one digest line. */
export async function readEdgeCache(db) {
  if (!db) throw new Error('no db');
  const { TYPE, digestLine } = await import('../workers/edge-cache-daily.mjs');
  const row = await db.collection('ops_reports').find({ type: TYPE }).sort({ day: -1 }).limit(1).next();
  return { line: digestLine(row) };
}

/** main's critical-activity watcher row (scripts/audit/critical-activity-watch.mjs), as its one digest line. */
export async function readCritical(db) {
  if (!db) throw new Error('no db');
  const { digestLine } = await import('../audit/critical-activity-watch.mjs');
  return { line: digestLine(await db.collection('ops_reports').findOne({ _id: 'critical-activity:main' })) };
}

/** Stops the pipeline-now reports flag (unregistered / unowned / past review / stale), stop-files and gates before holds. */
export async function readStops(db) {
  if (!db) throw new Error('no db');
  const docs = await db.collection('ops_reports').find({ type: 'pipeline-now' }, { projection: { stops: 1 } }).toArray();
  const bad = new Set(['UNREGISTERED', 'NO OWNER', 'PAST REVIEW', 'STALE ROW']);
  const flagged = docs.flatMap((x) => x.stops ?? []).filter((s) => s.flags?.some((f) => bad.has(f.flag)));
  return flagged.sort((a, b) => Number(a.kind === 'hold-reason') - Number(b.kind === 'hold-reason'));
}

/** Untriaged feedback and reply drafts (scripts/audit/feedback-untriaged.mjs), as its one digest line. */
export async function readFeedback(db) {
  if (!db) throw new Error('no db');
  const { measureFeedbackTriage, digestLine } = await import('../audit/feedback-untriaged.mjs');
  return { line: digestLine(await measureFeedbackTriage(db)) };
}

function readHolds() {
  return JSON.parse(sh('gh', ['pr', 'list', '--repo', PR_REPO, '--label', 'tier:hold', '--state', 'open', '--limit', '200', '--json', 'number']));
}

// ───────────────────────────────────────────── main

async function main() {
  const dry = process.argv.includes('--dry-run');
  const now = new Date();
  const todayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const yStart = new Date(todayStart.getTime() - 864e5);
  const day = (d) => d.toISOString().slice(0, 10);

  let db = null, client = null, ObjectId = null, dbError = null;
  try {
    const mongo = await import('mongodb');
    ObjectId = mongo.ObjectId;
    if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI not set');
    client = new mongo.MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
    await client.connect();
    db = client.db('bookstore');
  } catch (e) { dbError = e.message; }

  const ntfy = await settle(readNtfy);
  const data = {
    yesterday: day(yStart),
    ntfy,
    ntfyFrom: ntfy.since ? new Date(ntfy.since * 1000).toISOString().slice(11, 16) + 'Z' : '?',
    spend: db ? await settle(() => readSpend(db, ObjectId, yStart, todayStart)) : { error: dbError },
    spendDaily: db ? await settle(() => readSpendDaily(db)) : { error: dbError },
    decisions: await settle(() => readDecisions(day(yStart))),
    untriaged: await settle(() => readUntriaged(day(now))),
    stuck: await settle(readStuck),
    waiters: await settle(readWaiters),
    holds: await settle(readHolds),
    stops: await settle(() => readStops(db)),
    edgeCache: await settle(() => readEdgeCache(db)),
    critical: await settle(() => readCritical(db)),
    feedback: await settle(() => readFeedback(db)),
  };
  if (client) await client.close().catch(() => {});

  const title = `Morning digest ${day(now)}`; // ASCII: HTTP header
  const body = formatDigest(data);
  console.log(`${title}\n${body}`);
  if (dry) return;
  try {
    // min, not default: the brief is the one morning message with sound (#1431). min, not unsent: it keeps the job
    // names and decision links one scroll away in the app, which the brief has no room for.
    const res = await ntfyFetch(TOPIC, {
      method: 'POST',
      headers: { Title: title, Priority: 'min', Tags: 'sunrise' },
      body, signal: AbortSignal.timeout(20000),
    }, { wake: 'summary' }); // stays on the alarm topic, silent (#1431)
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    console.log('[morning-digest] sent');
  } catch (e) {
    console.error(`[morning-digest] ntfy send failed: ${e.message}`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error('[morning-digest] FAILED:', e.message); process.exit(1); });
}
