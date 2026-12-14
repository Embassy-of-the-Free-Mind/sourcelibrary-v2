#!/usr/bin/env node
// PRIOR ART: scripts/maintenance/alarm-triage.mjs reads alarms.jsonl and judges each alarm's truth, not its loudness;
// PR #1654's first replay inferred repeats from ntfy topic history, the design this one replaced. This replays the
// live uptime-monitor rule (pagedSince, #1654) over the stored uptime_checks rows.
//
// Page-once replay (#1654): would the rule have quieted a FIRST? Walks uptime_checks (Mongo keeps 30 days) per
// endpoint in time order. Every row the monitor ALERTED on is judged as the monitor would judge it now:
//   repeat   an earlier alert of the SAME endpoint sounded after its last OK (or slow) check  -> sent at min
// ("sounded" is modelled as every judged alert: the monitor's paged mark also needs ntfy to have accepted it).
//   first    otherwise                                                               -> sounds
// and, independently of the rule, a row is a TRUE FIRST when no earlier alerted failure of the same endpoint lies
// after that endpoint's last OK. firsts quieted = repeat AND true first; must be 0. It also counts the alerts the
// earlier title-based design would have muted: a "Source Library DOWN" from one endpoint within 48 h of another's.
// Read-only: it reads uptime_checks and writes only to stdout.
//
//   node --env-file=<.env.production.local> scripts/audit/page-once-replay.mjs [--scope=wake|all] [--days=30]
// --scope=wake (default) judges the endpoints whose hard failure is a wake alarm (site "Source Library"); --scope=all
// judges every endpoint as if it were one, a harder test of the streak logic (the Nature Library endpoints fail most).
import { MongoClient } from 'mongodb';
import { ENDPOINTS } from '../uptime-monitor.mjs';

/** Pure: checks (endpoint, ok, alerted, checked_at, status, reason) -> counts. */
export function replay(rows, { scope = 'wake' } = {}) {
  const site = (e) => ENDPOINTS.find((x) => x.name === e)?.site || 'Source Library';
  const latency = (r) => r.status >= 200 && r.status < 300 && String(r.reason || '').startsWith('slow:');
  const state = new Map(); // endpoint -> { paged: Date|null, alertedSinceOk: bool }
  const out = { judged: 0, repeats: 0, firsts: 0, firstsQuieted: 0, titleMuted: 0, byEndpoint: {}, quietedRows: [] };
  let lastTitle = null; // { endpoint, at } of the last "Source Library DOWN" that sounded, for the title-design count
  for (const r of [...rows].sort((a, b) => a.checked_at - b.checked_at)) {
    const s = state.get(r.endpoint) || { paged: null, alertedSinceOk: false };
    // An OK check, or one that answered but slowly, ends the streak (as pagedSince does).
    if (r.ok || latency(r)) { state.set(r.endpoint, { paged: null, alertedSinceOk: false }); continue; }
    if (!r.alerted) { state.set(r.endpoint, s); continue; }
    const wake = site(r.endpoint) === 'Source Library' && !latency(r);
    if (scope === 'wake' && !wake) { state.set(r.endpoint, { ...s, alertedSinceOk: true }); continue; }
    out.judged++;
    const trueFirst = !s.alertedSinceOk;
    const repeat = Boolean(s.paged);
    const b = (out.byEndpoint[r.endpoint] ||= { judged: 0, repeats: 0 });
    b.judged++;
    if (repeat) {
      out.repeats++; b.repeats++;
      out.quietedRows.push({ endpoint: r.endpoint, at: r.checked_at.toISOString(), standingSince: s.paged.toISOString() });
      if (trueFirst) out.firstsQuieted++;
    } else {
      out.firsts++;
      if (wake && lastTitle && lastTitle.endpoint !== r.endpoint && r.checked_at - lastTitle.at < 48 * 3600e3) out.titleMuted++;
      if (wake) lastTitle = { endpoint: r.endpoint, at: r.checked_at };
    }
    state.set(r.endpoint, { paged: s.paged || r.checked_at, alertedSinceOk: true });
  }
  return out;
}

async function main() {
  const arg = (k, d) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
  const scope = arg('scope', 'wake'), days = Number(arg('days', 30));
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  try {
    const since = new Date(Date.now() - days * 86400e3);
    const rows = await client.db('bookstore').collection('uptime_checks')
      .find({ checked_at: { $gte: since } }, { projection: { endpoint: 1, ok: 1, alerted: 1, checked_at: 1, status: 1, reason: 1 } }).toArray();
    const first = rows.reduce((m, r) => (r.checked_at < m ? r.checked_at : m), new Date());
    const r = replay(rows, { scope });
    const { quietedRows, ...counts } = r;
    console.log(JSON.stringify({ scope, days, rows: rows.length, oldest_row: first.toISOString(), alerted: rows.filter((x) => x.alerted).length, ...counts }, null, 2));
    for (const q of quietedRows.slice(0, 20)) console.log(`quieted: ${q.endpoint} ${q.at} (standing since ${q.standingSince})`);
  } finally { await client.close(); }
}
if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
