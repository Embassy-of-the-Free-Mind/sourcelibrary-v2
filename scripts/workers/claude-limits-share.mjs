#!/usr/bin/env node
// Share the main box's Claude usage poll with the guest job boxes (#6395).
//
// Only the main box runs climits; it reads every box's logins over the mesh (#945). The
// guest boxes (cloudlayer, l7a) run the spare lane for their own accounts but cannot reach
// main over ssh, and main cannot reach them; all three can reach Mongo. So spare-lane.py on
// main pushes ~/.claude-limits/latest.json into ops_reports, and the guests pull it.
//
//   node --env-file=.env.production.local scripts/workers/claude-limits-share.mjs push <latest.json>
//   node --env-file=.env.production.local scripts/workers/claude-limits-share.mjs pull   # prints the JSON
//   node --env-file=.env.production.local scripts/workers/claude-limits-share.mjs push-laptop ~/.claude-limits/latest.json
//
// push-laptop (v3 #1488): the laptop's own climits reading goes to its OWN document, claude-limits:laptop, never over
// main's. It carries the accounts only the laptop holds a login for (security@, Max 5x, ops DECIDED 2026-12-08: no box
// holds it). Main's hourly subscription-waste-report.mjs --forward --push files the accounts main's poll lacks into
// the meter history, at each account's own read time, so the waste records and the forecast see them. No new login or
// key: the laptop already has the Mongo URI this uses.
//
// PRIOR ART: scripts/maintenance/work-board-push.mjs — same ops_reports upsert, but it pushes job and
// lease state for /admin/work, not the climits poll; this is the read side it has no counterpart for.
import fs from 'node:fs';
import os from 'node:os';
import { MongoClient } from 'mongodb';

const [cmd, file] = process.argv.slice(2);
const ID = cmd === 'push-laptop' ? 'claude-limits:laptop' : 'claude-limits:latest';
if (!['push', 'pull', 'push-laptop'].includes(cmd) || (cmd !== 'pull' && !file)) {
  console.error('usage: claude-limits-share.mjs push <latest.json> | push-laptop <latest.json> | pull');
  process.exit(2);
}

const client = new MongoClient(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
try {
  await client.connect();
  const reports = client.db('bookstore').collection('ops_reports');
  if (cmd === 'push' || cmd === 'push-laptop') {
    const latest = JSON.parse(fs.readFileSync(file, 'utf8'));
    // Only the limits travel: no credentials live in latest.json, and spend fields are dropped. Each account keeps
    // its own checked_at and the login it was read through (via): one account can go blind while the poll is fresh,
    // and without them the shared copy stamped a 07:00Z reading with the 22:00Z poll time (v3#945, #931).
    const accounts = latest.accounts.map(({ email, ok, error, limits, checked_at, via, label }) =>
      ({ email, ok, error, limits, checked_at, via, label }));
    // Every box that holds a fresh copy pushes it (spare-lane.py); main's own push (box.sh push-limits) is the newest.
    // A copy older than the one already shared never replaces it.
    const have = await reports.findOne({ _id: ID }, { projection: { checked_at: 1, series: 1 } });
    if (have?.checked_at && latest.checked_at && Date.parse(have.checked_at) > Date.parse(latest.checked_at)) {
      console.error(`kept the shared copy: it is newer (${have.checked_at}) than ${latest.checked_at}`);
    } else {
      // v3 #1950: the last 3 h of each account's week bar travel with the reading, so a box can tell a person on a
      // login from its own lanes (login-watch.mjs personCheck). Main's copy only: the laptop's share keeps none.
      const extra = {};
      if (cmd === 'push') {
        const { nextSeries, packSeries, unpackSeries } = await import('../lib/login-watch.mjs');
        extra.series = packSeries(nextSeries(unpackSeries(have?.series), accounts.map((a) => ({ ...a, checked_at: a.checked_at || latest.checked_at }))));
      }
      await reports.replaceOne({ _id: ID },
        { _id: ID, checked_at: latest.checked_at, accounts, ...extra, pushed_at: new Date().toISOString(), from: os.hostname() },
        { upsert: true });
    }
  } else {
    const doc = await reports.findOne({ _id: ID });
    if (!doc) { console.error('no shared limits yet'); process.exit(1); }
    delete doc._id;
    process.stdout.write(JSON.stringify(doc));
  }
} finally {
  await client.close();
}
