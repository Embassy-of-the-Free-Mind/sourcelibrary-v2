#!/usr/bin/env node
/**
 * Daily slow-query digest of the self-hosted MongoDB set (v3 #833 item 2): what Atlas's Query Insights and
 * Performance Advisor gave us. Answers "what is slow in the database, who sends it, and which index is unused?"
 * on /platform/admin/database, and opens an issue only when a NEW shape is bad.
 *
 * Runs ON MAIN, from its crontab, shortly after the members' logs turn over at 00:00 UTC:
 *   cd /root/sourcelibrary && SL_DB_SERVERS=<file> node --env-file=.env.production.local \
 *     infrastructure/mongo-selfhost/ops/slow-digest.mjs --alert
 *
 * What one run does, for one UTC day (default: yesterday):
 *   1. sends ops/slowlog.mjs + ops/slowlog.sh to every member over ssh, all at once. On the member, the day's
 *      "Slow query" lines (mongod logs every operation over 100 ms) are grouped by query SHAPE with their
 *      callers; values never leave the member. Also $queryStats (every execution, since restart) and $indexStats.
 *   2. merges the members (ops/slow-merge.mjs) and checks no value slipped into a shape (a fault: the shape is
 *      withheld and the run says so);
 *   3. writes <DB_SLOW_DIR>/YYYY-MM-DD.json on main (kept 90 days), then upserts the day's one row into Mongo
 *      `db_slow_queries` (TTL 90 days on `at`), which the page reads;
 *   4. with --alert: a shape absent from the 7 days before, over 60 s in the day (or a collection scan over 10 s),
 *      from a caller other than the backups, that ran 10+ times or was sent by the site (web, webbox), opens ONE
 *      issue; the next run without such a shape closes it. One-off reads by a session do not file (slow-merge.mjs).
 * Read-only on the members. The profiler is never turned on; mongod.conf is not touched.
 *
 *   SL_DB_SERVERS=<file of "<member> <ssh address>" lines>   required; addresses are never printed
 *   --day YYYY-MM-DD   the day to read (logs are kept 14 days on the members)
 *   --dry              print the summary, write nothing, file nothing
 *   --alert            open / update / close the issue
 *   exit 0 = ran, nothing new · 1 = ran, a new shape over the threshold · 2 = could not run (no member answered,
 *   or the row did not reach Mongo: the page and the alarm read it there)
 *
 * PRIOR ART: ops/collect.mjs (same member list, ssh path and "a missing member is itself evidence" rule; numbers
 *   every 5 min, no query shapes); scripts/audit/db/8-pass2-querystats.mjs and 2-indexes-mongo.mjs (#704, by hand).
 */
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeMembers, findNew, privacyFaults, NEW_TOTAL_MS, NEW_COLLSCAN_MS, LOOKBACK_DAYS, MIN_RUNS } from './slow-merge.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };
const DRY = flag('--dry');
const ALERT = flag('--alert');
const DIR = process.env.DB_SLOW_DIR || '/var/log/sourcelibrary/db-slow-queries';
const KEEP_DAYS = 90;
const COLLECTION = 'db_slow_queries';
const REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v3';
const ISSUE_TITLE = 'Database: new slow query shape';
const MARK = '<!-- slow-digest -->';
const stamp = () => new Date().toISOString().slice(0, 19) + 'Z';
const die = (m) => { console.error(`${stamp()} FAILED: ${m}`); process.exit(2); };

const day = opt('--day') || new Date(Date.now() - 864e5).toISOString().slice(0, 10);
if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) die('--day YYYY-MM-DD');
const serversFile = process.env.SL_DB_SERVERS;
if (!serversFile) die('SL_DB_SERVERS=<file of "<member> <ssh address>" lines> is required');
const members = readFileSync(serversFile, 'utf8').split('\n').map((l) => l.trim().split(/\s+/))
  .filter(([m, a]) => /^sl-db-\d+$/.test(m || '') && a).map(([member, address]) => ({ member, address }));
if (!members.length) die('no sl-db-N member in the servers file');

// The member runs slowlog.sh with the parser in SLOWLOG_JS: one file over one ssh, nothing installed.
const js = readFileSync(join(HERE, 'slowlog.mjs'), 'utf8');
if (js.includes('__SLOWLOG_JS__')) die('slowlog.mjs contains the heredoc marker');
const script = `DAY=${day}\nSLOWLOG_JS=$(cat <<'__SLOWLOG_JS__'\n${js}\n__SLOWLOG_JS__\n)\nexport DAY SLOWLOG_JS\n${readFileSync(join(HERE, 'slowlog.sh'), 'utf8')}`;

/** Run slowlog.sh on one member. Never rejects; never returns or logs the address. */
function read({ member, address }) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', `root@${address}`, 'bash -s'], { stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    const kill = setTimeout(() => p.kill('SIGKILL'), 15 * 60_000);
    p.stdout.on('data', (d) => { out += d; });
    p.on('error', () => {});
    p.on('close', () => {
      clearTimeout(kill);
      const row = { member, reachable: false, ms: Date.now() - t0 };
      for (const line of out.split('\n')) {
        const m = /^(FILES|SLOW|STATS) (\{.*\})$/.exec(line);
        if (!m) continue;
        try { row[m[1].toLowerCase()] = JSON.parse(m[2]); row.reachable = true; } catch { row[`${m[1].toLowerCase()}_error`] = 'cut line'; }
      }
      resolve(row);
    });
    p.stdin.on('error', () => {});
    p.stdin.end(script);
  });
}

const at = new Date();
const read_ = await Promise.all(members.map(read));
const merged = mergeMembers(read_);
const faults = privacyFaults(merged.shapes);
for (const s of merged.shapes) if (faults.includes(s.id)) { s.shape = '<withheld: looked like it held a value>'; s.plans = []; s.callers = s.callers.map((c) => ({ ...c, caller: '<withheld>' })); }

const memberRows = read_.map((m) => ({
  member: m.member, reachable: m.reachable, ms: m.ms, state: m.stats?.state || null, files: m.files?.files || [],
  slow_lines: m.slow?.slow ?? null, joined: m.slow?.joined ?? null, first_t: m.slow?.first_t || null, last_t: m.slow?.last_t || null,
  restarted_at: m.stats?.restarted_at || null, error: m.slow?.error || m.stats?.error || m.stats?.qs_error || (m.reachable ? null : 'did not answer'),
}));
const answered = memberRows.filter((m) => m.reachable).length;
const sum = (k) => merged.shapes.reduce((a, s) => a + (s[k] || 0), 0);
const row = {
  v: 1, day, at, members: memberRows,
  totals: { slow: memberRows.reduce((a, m) => a + (m.slow_lines || 0), 0), joined: memberRows.reduce((a, m) => a + (m.joined || 0), 0),
    total_ms: sum('total_ms'), shapes: merged.shapes_total, collscan_shapes: merged.shapes.filter((s) => s.collscan).length },
  shapes: merged.shapes, unused_indexes: merged.unused_indexes, privacy_faults: faults.length,
  index_since: Object.fromEntries(memberRows.filter((m) => m.restarted_at).map((m) => [m.member, m.restarted_at])),
};

const top = merged.shapes.slice(0, 10).map((s) => `  ${(s.total_ms / 1000).toFixed(1).padStart(8)} s ${String(s.count).padStart(6)}× ${s.collscan ? 'COLLSCAN ' : ''}${s.ns} ${s.op} ${s.shape.slice(0, 90)} ← ${s.callers.map((c) => c.caller).join(', ')}`);
console.log(`${stamp()} ${day}: ${answered}/${members.length} members answered; ${row.totals.slow} slow lines (${row.totals.joined} with a caller), ${row.totals.shapes} shapes, ${row.totals.collscan_shapes} with a collection scan, ${row.unused_indexes.length} unused indexes, ${faults.length} privacy faults`);
for (const m of memberRows) console.log(`  ${m.member}: ${m.reachable ? `${m.slow_lines ?? '?'} slow lines from ${m.files.join(', ') || 'no file'}${m.error ? `; ${m.error}` : ''}` : 'did not answer'}`);
console.log(top.join('\n'));
if (DRY) process.exit(answered ? 0 : 2);
if (!answered) die('no member answered; nothing stored');

let filed = false;
try {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(join(DIR, `${day}.json`), JSON.stringify(row));
  filed = true;
  const cutoff = new Date(at.getTime() - KEEP_DAYS * 864e5).toISOString().slice(0, 10);
  for (const f of readdirSync(DIR)) if (/^\d{4}-\d{2}-\d{2}\.json$/.test(f) && f.slice(0, 10) < cutoff) unlinkSync(join(DIR, f));
} catch (e) { console.error(`${stamp()} file not written: ${e.code || e.message}`); }

let stored = false, why = '', history = [];
const uri = process.env.MONGODB_URI || process.env.MONGODB_URL;
if (!uri) why = 'no MONGODB_URI';
else {
  const { MongoClient } = await import('mongodb');
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 15_000, appName: 'db-slow-digest' });
  try {
    await client.connect();
    const col = client.db(process.env.DB_NAME || 'bookstore').collection(COLLECTION);
    await col.createIndex({ at: 1 }, { name: 'db_slow_queries_ttl_90d', expireAfterSeconds: KEEP_DAYS * 86400 });
    await col.createIndex({ day: -1 }, { name: 'day_unique', unique: true });
    const from = new Date(Date.parse(day) - LOOKBACK_DAYS * 864e5).toISOString().slice(0, 10);
    history = (await col.find({ day: { $gte: from, $lt: day } }, { projection: { _id: 0, day: 1, 'shapes.id': 1 } }).toArray())
      .map((h) => ({ day: h.day, shape_ids: (h.shapes || []).map((s) => s.id) }));
    await col.replaceOne({ day }, row, { upsert: true });
    stored = true;
  } catch (e) { why = String(e.codeName || e.name || 'error'); } finally { await client.close().catch(() => {}); }
}
console.log(`${stamp()} ${stored && filed ? 'ok' : 'PARTIAL'}: file ${filed ? 'written' : 'NOT written'}; mongo ${stored ? 'stored' : `NOT stored (${why})`}`);
if (!stored) process.exit(2); // the page and the alarm both read Mongo: a day missing there is a failed run

// The alarm. Without the earlier days it cannot tell new from old, and says so instead of guessing.
const verdict = stored ? findNew(merged.shapes, history) : { judged: false, flagged: [], reason: `history unreadable (${why})` };
console.log(`${stamp()} alarm: ${verdict.judged ? `${verdict.flagged.length} new shape(s) over the threshold, against ${history.length} earlier day(s)` : `not judged: ${verdict.reason}`}`);
if (ALERT && verdict.judged) alert(verdict.flagged);
process.exit(verdict.flagged.length ? 1 : 0);

function gh(a) { return execFileSync('gh', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
function alert(flagged) {
  try {
    const q = `repo:${REPO} is:issue is:open in:title "${ISSUE_TITLE}"`;
    const list = JSON.parse(gh(['api', '-X', 'GET', 'search/issues', '-f', `q=${q}`, '--jq', `[.items[] | select(.title | startswith("${ISSUE_TITLE}")) | {number, title}]`]) || '[]');
    const open = list[0] || null;
    if (!flagged.length) {
      if (open) {
        gh(['api', `repos/${REPO}/issues/${open.number}/comments`, '-f', `body=Slow-query digest for ${day}: no new shape over the threshold (${row.totals.shapes} shapes, ${answered}/${members.length} members). Closing.`]);
        gh(['api', '-X', 'PATCH', `repos/${REPO}/issues/${open.number}`, '-f', 'state=closed']);
        console.log(`${stamp()} closed #${open.number}`);
      }
      return;
    }
    const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/`/g, "'");
    const body = `${MARK}\n**${flagged.length} query shape(s) appeared on ${day} that were not in the ${LOOKBACK_DAYS} days before, each over ${NEW_TOTAL_MS / 1000} s in the day (or a collection scan over ${NEW_COLLSCAN_MS / 1000} s), and run ${MIN_RUNS}+ times or sent by the site.** `
      + `Shapes carry field names and operators only, never values.\n\n| total | runs | p50 | max | scan | collection | op | caller | shape |\n|---:|---:|---:|---:|---|---|---|---|---|\n`
      + flagged.slice(0, 30).map((s) => `| ${(s.total_ms / 1000).toFixed(1)} s | ${s.count} | ${s.p50_ms} ms | ${(s.max_ms / 1000).toFixed(1)} s | ${s.collscan ? '**COLLSCAN**' : esc(s.plans[0]?.plan || '')} | ${esc(s.ns)} | ${esc(s.op)} | ${esc(s.callers.map((c) => `${c.caller} ${c.n}`).join(', '))} | \`${esc(s.shape.slice(0, 220))}\` |`).join('\n')
      + `\n\nThe caller is the database user the connection signed in as (one per kind of caller), and the driver's appName when one was sent. `
      + `Find the code by its field names (\`git grep\`), add an index or a narrower filter, or say here why it stays. `
      + `All shapes for the day: https://sourcelibrary.org/platform/admin/database. `
      + `Filed by infrastructure/mongo-selfhost/ops/slow-digest.mjs (daily, v3 #833); rewritten each run, closed by the first run with no new shape over the threshold.`;
    if (!open) console.log(`${stamp()} filed ${gh(['api', `repos/${REPO}/issues`, '-f', `title=${ISSUE_TITLE} (${day})`, '-f', `body=${body}`, '--jq', '.html_url'])}`);
    else {
      if (body.length < 100) throw new Error('empty body');
      gh(['api', '-X', 'PATCH', `repos/${REPO}/issues/${open.number}`, '-f', `body=${body}`]);
      gh(['api', `repos/${REPO}/issues/${open.number}/comments`, '-f', `body=Slow-query digest for ${day}: ${flagged.length} new shape(s) over the threshold; the table above is rewritten.`]);
      console.log(`${stamp()} updated #${open.number}`);
    }
  } catch (e) {
    console.error(`${stamp()} GitHub issue step failed: ${String(e.stderr || e.message).split('\n')[0]}`);
  }
}
