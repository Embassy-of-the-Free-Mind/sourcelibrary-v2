#!/usr/bin/env node
// PRIOR ART: the ops repo's costs/spend-dashboard/time-from-transcripts.py — monthly, private, and it mixes the job
// servers' scripted sessions into Derek's hours; this one is weekly, public, and counts only interactive sessions.
// scripts/audit/update-log-missing.mjs finds missing entries, not numbers.
/**
 * The numbers under each week of the update log (https://sourcelibrary.org/updates): how much work went into
 * the library that week. Writes src/content/update-stats.json, one row per finished week (Monday, UTC):
 *
 *   commits   commits on main that week (exact; from git). Since autumn 2026 each is one merged pull request;
 *             before that, work went in as many small commits, so early weeks are not comparable one for one.
 *   sessions  interactive Claude Code sessions on Source Library with at least one typed prompt that week
 *   prompts   prompts typed into those sessions
 *   hours     time spent steering them: each prompt counts the gap to the next one, capped at 20 minutes
 *             (5 minutes when the next prompt is further away), on one timeline across all open windows, so ten
 *             parallel windows do not count ten times. Thinking away from the keyboard is not in it.
 *
 * Sessions, prompts and hours come from the Claude Code transcripts on the machine that runs this (Derek's
 * laptop: ~/.claude/projects and ~/.claude-archive/live/projects, folders whose name contains "sourcelibrary").
 * Scripted runs (`claude -p`, entrypoint sdk-*) and sessions on the job servers are left out: they are machines
 * working, not a person. On a machine without transcripts only `commits` is refreshed; the other figures keep
 * their stored values. Transcripts before May 2026 were not kept, so those weeks show commits only.
 *
 * Usage: node --env-file=.env.production.local scripts/maintenance/update-log-stats.mjs [--ref origin/main]
 *        [--no-transcripts] [--dry-run]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { execFileSync } from 'node:child_process';

const OUT = 'src/content/update-stats.json';
const CAP_MIN = 20;
const TAIL_MIN = 5;
const ROOTS = [path.join(os.homedir(), '.claude/projects'), path.join(os.homedir(), '.claude-archive/live/projects')];
// Transcripts were kept from May 2026. The few that survive from March and April are fragments ("1 session, 1
// prompt" in a week of 344 commits), which would read as a measurement, so sessions, prompts and hours start here.
const TRANSCRIPTS_FROM = '2026-05-04';
const SKIP_PREFIX =['<', 'Caveat:', '[Request interrupted'];

const args = process.argv.slice(2);
const ref = args.includes('--ref') ? args[args.indexOf('--ref') + 1] : 'origin/main';
const dryRun = args.includes('--dry-run');

/** Monday of the UTC week of a timestamp or date, YYYY-MM-DD (same rule as weekStart in src/lib/site-updates.ts). */
function weekOf(ts) {
  const d = new Date(ts);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
const thisWeek = weekOf(Date.now());

function commitsByWeek() {
  const out = execFileSync('git', ['log', ref, '--format=%aI'], { encoding: 'utf8', maxBuffer: 1 << 26 });
  const c = {};
  for (const line of out.split('\n')) if (line) { const w = weekOf(line); c[w] = (c[w] ?? 0) + 1; }
  return c;
}

/** The typed text of a top-level human prompt, or null (tool results, subagents, commands, notices). */
function humanText(o) {
  if (o.type !== 'user' || o.isMeta || o.isSidechain) return null;
  let c = o.message?.content;
  if (Array.isArray(c)) {
    if (c.some((x) => x?.type === 'tool_result')) return null;
    c = c.find((x) => x?.type === 'text')?.text;
  }
  if (typeof c !== 'string' || !c.trim()) return null;
  const t = c.trimStart();
  if (SKIP_PREFIX.some((p) => t.startsWith(p)) || t.includes('<<autonomous-loop')) return null;
  return t;
}

function transcriptFiles() {
  const files = [];
  for (const root of ROOTS) {
    if (!fs.existsSync(root)) continue;
    for (const dir of fs.readdirSync(root)) {
      // Laptop folders are named after the absolute path (-Users-...); job-server folders are not.
      if (!dir.includes('sourcelibrary') || !dir.startsWith('-Users-')) continue;
      const full = path.join(root, dir);
      for (const f of fs.readdirSync(full)) if (f.endsWith('.jsonl')) files.push(path.join(full, f));
    }
  }
  return files;
}

async function promptsFrom(file, seen, out) {
  const rl = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  let scripted = null;
  for await (const line of rl) {
    if (scripted === null && line.includes('"entrypoint"')) {
      const m = line.match(/"entrypoint":"([^"]*)"/);
      if (m) { scripted = m[1].startsWith('sdk'); if (scripted) break; }
    }
    if (!line.includes('"user"')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.entrypoint?.startsWith('sdk')) break;
    if (!o.timestamp || !o.uuid || seen.has(o.uuid) || humanText(o) === null) continue;
    seen.add(o.uuid);
    out.push({ t: Date.parse(o.timestamp), s: o.sessionId ?? file });
  }
  rl.close();
}

async function sessionsByWeek() {
  const files = transcriptFiles();
  if (!files.length) return null;
  const seen = new Set();
  const prompts = [];
  for (const [i, f] of files.entries()) {
    await promptsFrom(f, seen, prompts);
    if (i % 2000 === 0) process.stderr.write(`${i}/${files.length} transcripts\n`);
  }
  prompts.sort((a, b) => a.t - b.t);
  const w = {};
  prompts.forEach((p, i) => {
    const k = weekOf(p.t);
    const row = (w[k] ??= { sessions: new Set(), prompts: 0, minutes: 0 });
    const gap = i + 1 < prompts.length ? (prompts[i + 1].t - p.t) / 60000 : Infinity;
    row.prompts += 1;
    row.minutes += gap <= CAP_MIN ? gap : TAIL_MIN;
    row.sessions.add(p.s);
  });
  return w;
}

/**
 * Books and collections added each week, from the production database (read-only), when MONGODB_URI is set.
 * books: books open to read TODAY (visible, with pages; the live filter of /api/books/library), counted in the
 * week they were added, with the running total. A book later hidden or removed is not counted in any week, so
 * the totals are what a reader can open now, not what was online at the time. collections: by created_at; the
 * first collections (January 2026) carry no date, so the count starts in February 2026.
 */
async function libraryByWeek() {
  if (!process.env.MONGODB_URI) return null;
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  try {
    const db = client.db('bookstore');
    const week = { $dateTrunc: { date: '$created_at', unit: 'week', startOfWeek: 'monday', timezone: 'UTC' } };
    const perWeek = (coll, match) => db.collection(coll).aggregate([
      { $match: { created_at: { $type: 'date' }, ...match } },
      { $group: { _id: week, n: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ], { allowDiskUse: true }).toArray();
    const out = {};
    const add = (rows, name) => {
      let total = 0;
      for (const r of rows) {
        total += r.n;
        const k = r._id.toISOString().slice(0, 10);
        out[k] = { ...(out[k] ?? {}), [`${name}_added`]: r.n, [`${name}_total`]: total };
      }
    };
    add(await perWeek('books', { visible: true, pages_count: { $gt: 0 } }), 'books');
    add(await perWeek('collections', {}), 'collections');
    // Books readable in English: the headline count (homepage_stats.readableInEnglish), which snapshot-metrics
    // copies into metrics_history once a day. Kept from 28 October 2026; no record exists before that, and the
    // count cannot be rebuilt from books (a re-translation moves last_translation_at). The week's figure is its
    // last day's count; the change is against the last day of the week before, so the first week has a total only.
    const days = await db.collection('metrics_history')
      .find({ readableInEnglish: { $type: 'number' } }, { projection: { date: 1, readableInEnglish: 1, readableInEnglishAt: 1 } })
      .sort({ date: 1 }).toArray();
    const closing = {};
    for (const d of days) {
      // homepage-stats keeps the previous count when too few books carry a translation stamp, and the daily copy
      // takes it anyway: a count computed more than 36 hours before the day's end is a stale reading, so skip it.
      const at = d.readableInEnglishAt ? new Date(d.readableInEnglishAt).getTime() : NaN;
      if (!(at >= new Date(`${d.date}T23:59:59Z`).getTime() - 36 * 3600e3)) continue;
      closing[weekOf(`${d.date}T12:00:00Z`)] = d.readableInEnglish;
    }
    let before;
    for (const k of Object.keys(closing).sort()) {
      out[k] = { ...(out[k] ?? {}), readable_total: closing[k], ...(before !== undefined ? { readable_added: closing[k] - before } : {}) };
      before = closing[k];
    }
    return out;
  } finally {
    await client.close();
  }
}

const LIBRARY_FIELDS = ['books_added', 'books_total', 'collections_added', 'collections_total', 'readable_added', 'readable_total'];
const commits = commitsByWeek();
const library = await libraryByWeek();
const sessions = args.includes('--no-transcripts') ? null : await sessionsByWeek();
const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')).weeks ?? {} : {};
const weeks = {};
for (const k of [...new Set([...Object.keys(commits), ...Object.keys(sessions ?? {}), ...Object.keys(library ?? {}), ...Object.keys(prev)])].sort()) {
  if (k >= thisWeek) continue; // only finished weeks
  const row = { commits: commits[k] ?? 0 };
  const s = sessions?.[k];
  if (sessions) {
    if (s && k >= TRANSCRIPTS_FROM) Object.assign(row, { sessions: s.sessions.size, prompts: s.prompts, hours: Math.round(s.minutes / 60) });
  } else if (prev[k]?.prompts !== undefined) {
    Object.assign(row, { sessions: prev[k].sessions, prompts: prev[k].prompts, hours: prev[k].hours });
  }
  const lib = library ? library[k] : prev[k];
  for (const f of LIBRARY_FIELDS) if (lib?.[f] !== undefined) row[f] = lib[f];
  weeks[k] = row;
}
const doc = {
  note: 'Written by scripts/maintenance/update-log-stats.mjs; how each figure is measured is in that file.',
  generated: new Date().toISOString().slice(0, 10),
  weeks,
};
const text = JSON.stringify(doc, null, 1) + '\n';
if (dryRun) process.stdout.write(text);
else fs.writeFileSync(OUT, text);
const ks = Object.keys(weeks);
console.error(`${ks.length} weeks, ${ks[0]} to ${ks.at(-1)}; transcripts ${sessions ? 'read' : 'not read, kept stored values'}; library ${library ? 'read' : 'not read (no MONGODB_URI), kept stored values'}${dryRun ? ' (dry run)' : ` → ${OUT}`}`);
