#!/usr/bin/env node
/**
 * Harvest USTC holdings (copy locations) and digitisation links.
 *
 * Fetches edition pages from ustc.ac.uk, parses the Inertia.js data-page JSON,
 * and stores copies (library holdings) and digitisation URLs in Mongo
 * `ustc_holdings`, one row per USTC serial number (`ustc_sn`, a string).
 *
 * EVERY number asked gets a row with a `status` (#1779), so "no row" means
 * "never asked", not "no copies":
 *   links      found, at least one digitisation link
 *   no_link    found, no digitisation link (copies may still be listed)
 *   not_found  HTTP 404 or 410
 *   unparsed   a 2xx page we could not read as an edition: no data-page JSON, USTC's
 *              Error component, or no `edition` in it (a layout change, or a block page
 *              served with 200)
 *   refused    403, 429 or 5xx
 *   error      network error or timeout
 * unparsed / refused / error are NON-ANSWERS: retried on a later run, never written over
 * a row that holds an answer.
 *
 * STOPS (#1779, Derek 2026-12-03): three refusals in a row (403, 429, 5xx, or a network
 * error), or 10 refusals among the last 50 answers, stop the run with exit 3; ten
 * non-answers in a row of any kind (a page shape the parser no longer reads), 20 not_found
 * in a row or 100 no_link in a row (answers that are probably wrong: every listed number is
 * in our catalogue copy, and about a third of editions have a link) stop it with exit 4.
 * Neither is retried: a systemd unit must list both in RestartPreventExitStatus.
 * Exception, --standing only (Derek 2026-12-08, "keep the harvester going indefinitely"):
 * network errors with no HTTP status (timeouts, resets) do not count as refusals. Three in
 * a row make the run wait 30 min and go on; six such waits with no answer between them
 * stop it with exit 3. A 403, 429 or 5xx still counts at once. With
 * --notify-issue=N a stop, a finished list, and a --standing start refused by the lock each
 * send one ntfy page (scripts/lib/ntfy.sh) and one comment on issue N with the last answers.
 *
 * POLITENESS. USTC's robots.txt sets `Crawl-delay: 10` for every agent, so the
 * delay defaults to 10,000 ms and cannot be set lower; a lock file stops a second
 * run from halving it. A run asks at most 2,000 numbers (--max, which cannot be
 * raised) unless --standing, which only the one standing unit uses (`ustc-links-1779`
 * on gex45, a fixed list file, about 8,640 numbers a day). After a refusal stop, do
 * not retry with another agent string or address. If this change is ever reverted,
 * keep the 10 s floor.
 *
 * Numbers that already have an answer (links / no_link / not_found) are skipped
 * unless --refetch.
 *
 * Usage:
 *   node --env-file=.env.production.local scripts/catalog-coverage/harvest-ustc-holdings.mjs --sns-file=sns.txt
 *   node --env-file=.env.production.local scripts/catalog-coverage/harvest-ustc-holdings.mjs --sns=2007765 --refetch
 *   node ... --sample=100            # random draw from the USTC CSV (legacy)
 *   node ... --limit=2000 --unscanned-only
 * --refetch asks again even where a row holds an answer, and a not_found answer then
 * empties that row's copies and links.
 *   node ... --dry-run --sns=2007765 # fetch, print, write nothing
 *   node ... --standing --sns-file=list.txt --run=ustc-links-1779 --notify-issue=1779
 *   node ... --test-notify --notify-issue=1779   # send one test page through ntfy, ask nothing
 */

import { MongoClient } from 'mongodb';
import { createReadStream, readFileSync, writeFileSync, openSync, closeSync, unlinkSync } from 'fs';
import { createInterface } from 'readline';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';

const argVal = (name) => process.argv.find(a => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=');
const DRY_RUN = process.argv.includes('--dry-run');
const REFETCH = process.argv.includes('--refetch');
const UNSCANNED_ONLY = process.argv.includes('--unscanned-only');
const SAMPLE = parseInt(argVal('sample') || '0');
const LIMIT = parseInt(argVal('limit') || '0');
const SNS_FILE = argVal('sns-file');
const SNS_ARG = argVal('sns');
const RUN_TAG = argVal('run') || null;          // recorded on each row as `run`
const MIN_DELAY_MS = 10_000;                     // robots.txt Crawl-delay: 10
const DELAY_MS = Math.max(MIN_DELAY_MS, parseInt(argVal('delay-ms') || String(MIN_DELAY_MS)));
const MAX_CONSECUTIVE_REFUSALS = 3;             // 403 / 429 / 5xx / network error in a row → exit 3
const MAX_CONSECUTIVE_NON_ANSWERS = 10;          // any non-answer in a row (e.g. unparsed pages) → exit 4
const MAX_CONSECUTIVE_NOT_FOUND = 20;            // not_found in a row → exit 4
const MAX_CONSECUTIVE_NO_LINK = 100;             // no_link in a row → exit 4 (P ≈ 0.65^100 if nothing is wrong)
const REFUSAL_WINDOW = 50, MAX_REFUSALS_IN_WINDOW = 10;   // intermittent refusals → exit 3
const STANDING = process.argv.includes('--standing');
// --standing only: a streak of network errors (timeouts, resets: no HTTP status at all) is
// not a refusal from USTC. Wait and try again instead of stopping; stop (exit 3) only after
// this many waits in a row with no answer between them. A 403/429/5xx still stops at once.
// Why: on 2026-12-05 three timeouts stopped the standing unit for three days, and a probe
// afterwards got a 200 in 0.4 s (#1779).
const NETWORK_BACKOFF_MS = 30 * 60_000;
const MAX_NETWORK_BACKOFFS = 6;
const TEST_NOTIFY = process.argv.includes('--test-notify');
const NOTIFY_ISSUE = argVal('notify-issue') || null;
const REPO = 'Embassy-of-the-Free-Mind/sourcelibrary-v3';
const HARD_CAP = 2000;                           // #1779: a one-off run asks at most this many
const MAX_REQUESTS = STANDING ? Infinity : Math.min(HARD_CAP, parseInt(argVal('max') || String(HARD_CAP)));
const LOCK_FILE = process.env.USTC_HARVEST_LOCK || '/tmp/harvest-ustc-holdings.lock';   // env override is for tests only

const USTC_BASE = 'https://www.ustc.ac.uk/editions';
const USER_AGENT = 'SourceLibrary-CatalogCoverage/1.1 (Source Library; https://sourcelibrary.org)';
const ANSWERED = ['links', 'no_link', 'not_found'];
const NON_ANSWERS = ['refused', 'error', 'unparsed'];

/** One request. Returns { status, http_status, props? }. Never throws. */
async function fetchEdition(sn) {
  let res;
  try {
    res = await fetch(`${USTC_BASE}/${sn}`, {
      signal: AbortSignal.timeout(30000),
      headers: { 'User-Agent': USER_AGENT },
    });
  } catch (err) {
    return { status: 'error', http_status: null, error: String(err?.message || err).slice(0, 200) };
  }
  const http = res.status;
  if (http === 403 || http === 429 || http >= 500) return { status: 'refused', http_status: http };
  if (http === 404 || http === 410) return { status: 'not_found', http_status: http };
  if (!res.ok) return { status: 'unparsed', http_status: http };

  let html;
  try { html = await res.text(); } catch (err) {
    return { status: 'error', http_status: http, error: String(err?.message || err).slice(0, 200) };
  }
  const match = html.match(/data-page="([^"]*)"/);
  if (!match) return { status: 'unparsed', http_status: http };
  try {
    const decoded = match[1]
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&#039;/g, "'")
      .replace(/&amp;/g, '&');                   // last, so "&amp;quot;" stays "&quot;"
    const data = JSON.parse(decoded);
    // A 2xx Error page or a page with no edition is not an answer: it may be a block page.
    if (data.component === 'Error') return { status: 'unparsed', http_status: http, error: 'Error component with a 2xx status' };
    const props = data.props;
    if (!props?.edition) return { status: 'unparsed', http_status: http, error: 'no edition in the page data' };
    return { status: (props.digitisations || []).length ? 'links' : 'no_link', http_status: http, props };
  } catch {
    return { status: 'unparsed', http_status: http };
  }
}

/** The edition record's scalar fields (printer, place, year, format…), as USTC names them. */
function editionScalars(ed) {
  const out = {};
  for (const [k, v] of Object.entries(ed || {})) {
    if (v == null || v === '') continue;
    if (['string', 'number', 'boolean'].includes(typeof v)) out[k] = typeof v === 'string' ? v.slice(0, 1000) : v;
  }
  return out;
}

async function loadSns(db) {
  let sns = [];
  if (SNS_ARG) {
    sns = SNS_ARG.split(',').map(s => s.trim()).filter(s => /^\d+$/.test(s));
  } else if (SNS_FILE) {
    sns = readFileSync(SNS_FILE, 'utf8').split(/\s+/).filter(s => /^\d+$/.test(s));
    console.log(`  ${sns.length.toLocaleString()} SNs from ${SNS_FILE}`);
  } else if (UNSCANNED_ONLY && db) {
    console.log('Loading unscanned edition SNs from catalog_coverage...');
    const cursor = db.collection('catalog_coverage').find(
      { has_iiif_scan: { $ne: true } },
      { projection: { ustc_id: 1, _id: 0 } }
    ).batchSize(1000);
    for await (const doc of cursor) if (doc.ustc_id) sns.push(String(doc.ustc_id));
    console.log(`  ${sns.length.toLocaleString()} unscanned editions`);
  } else {
    console.log('Loading SNs from USTC CSV...');
    const csvPath = process.env.HOME + '/secondrenaissance/data/ustc/ustc_editions.csv';
    const rl = createInterface({ input: createReadStream(csvPath) });
    let header = true, snIdx = -1;
    for await (const line of rl) {
      const cols = line.split(',');
      if (header) { snIdx = cols.indexOf('sn'); header = false; continue; }
      const sn = cols[snIdx]?.replace(/"/g, '');
      if (sn && /^\d+$/.test(sn)) sns.push(sn);
    }
    console.log(`  ${sns.length.toLocaleString()} SNs loaded from CSV`);
  }
  sns = [...new Set(sns)];

  if (SAMPLE > 0) {
    for (let i = sns.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [sns[i], sns[j]] = [sns[j], sns[i]];
    }
    sns = sns.slice(0, SAMPLE);
  } else if (LIMIT > 0) {
    sns = sns.slice(0, LIMIT);
  }
  return sns;
}

function takeLock(onRefuse) {
  try { closeSync(openSync(LOCK_FILE, 'wx')); } catch {
    // A lock left by a killed run names a dead pid: take it over. Otherwise refuse.
    let pid = NaN;
    try { pid = parseInt(readFileSync(LOCK_FILE, 'utf8')); } catch {}
    let alive = true;
    if (Number.isInteger(pid) && pid > 0) { try { process.kill(pid, 0); } catch (e) { alive = e.code === 'EPERM'; } }
    if (alive) {
      const msg = `${LOCK_FILE} exists (pid ${Number.isNaN(pid) ? '?' : pid}): another harvest is running (two runs would halve the crawl delay). Remove the file only if no harvest is running.`;
      console.error(msg);
      onRefuse?.(msg);
      process.exit(2);
    }
    console.log(`  stale lock from dead pid ${pid}: taking it over`);
  }
  writeFileSync(LOCK_FILE, String(process.pid));
  const release = () => { try { unlinkSync(LOCK_FILE); } catch {} };
  process.on('exit', release);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { release(); process.exit(130); });
}

/** One ntfy page and one issue comment. Never throws: a failed notice must not hide the stop. */
function notifyStop(title, body) {
  const ntfy = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'ntfy.sh');
  const n = spawnSync('bash', [ntfy, '-s', '-m', '20', '-H', `Title: ${title}`, '-H', 'Priority: high', '-H', 'Tags: warning', '-d', body.slice(0, 3500)], { encoding: 'utf8' });
  console.log(`  ntfy: exit ${n.status}${n.stderr ? ` ${n.stderr.trim().slice(0, 200)}` : ''}`);
  if (!NOTIFY_ISSUE) return { ntfy: n.status };
  const g = spawnSync('gh', ['issue', 'comment', NOTIFY_ISSUE, '--repo', REPO, '--body-file', '-'], {
    input: `**${title}**\n\n${body}`, encoding: 'utf8', timeout: 60000,
  });
  console.log(`  gh comment on #${NOTIFY_ISSUE}: exit ${g.status}${g.stderr ? ` ${g.stderr.trim().slice(0, 200)}` : ''}`);
  return { ntfy: n.status, gh: g.status };
}

async function main() {
  console.log('=== Harvest USTC Holdings & Digitisations ===');
  if (TEST_NOTIFY) {
    // The same path a stop takes (page + issue comment), run on purpose to prove it works where the unit runs.
    const r = notifyStop('USTC harvester: TEST of the stop notice (#1779)', 'A test, sent on purpose. Nothing has stopped.');
    process.exit(r.ntfy === 0 && (!NOTIFY_ISSUE || r.gh === 0) ? 0 : 1);
  }
  // The uncapped mode is the systemd unit's alone: the process must sit in that unit's cgroup.
  const inUnit = (() => { try { return /\/ustc-links-1779\.service$/m.test(readFileSync('/proc/self/cgroup', 'utf8')); } catch { return false; } })();
  if (STANDING && (!SNS_FILE || !RUN_TAG || !inUnit)) {
    console.error('--standing runs only under the systemd unit (ustc-links-1779), with --sns-file and --run'); process.exit(2);
  }
  takeLock(STANDING ? msg => notifyStop(`USTC harvester did not start (${RUN_TAG})`, msg) : null);
  console.log(`Dry run: ${DRY_RUN}, delay ${DELAY_MS} ms, refetch ${REFETCH}, run ${RUN_TAG || '-'}\n`);

  const uri = process.env.MONGODB_URI;
  if (!uri && !DRY_RUN) { console.error('MONGODB_URI required'); process.exit(1); }
  let client, db, col;
  if (uri) {
    client = new MongoClient(uri, { socketTimeoutMS: 60000, serverSelectionTimeoutMS: 15000 });
    await client.connect();
    db = client.db('bookstore');
    col = db.collection('ustc_holdings');
  }

  let sns = await loadSns(db);
  if (col && !REFETCH) {
    const done = new Set();
    for (let i = 0; i < sns.length; i += 1000) {
      for (const d of await col.find(
        { ustc_sn: { $in: sns.slice(i, i + 1000) }, $or: [{ status: { $in: ANSWERED } }, { status: { $exists: false } }] },
        { projection: { ustc_sn: 1, _id: 0 } }
      ).toArray()) done.add(d.ustc_sn);
    }
    // Rows from before #1779 have no status: they were written only when the page
    // had copies or links, so they are answers too.
    if (done.size) console.log(`  skipping ${done.size} already answered`);
    sns = sns.filter(s => !done.has(s));
  }
  if (sns.length > MAX_REQUESTS) {
    console.log(`  capped at ${MAX_REQUESTS} of ${sns.length} (one-off runs; --standing is the unit's, #1779)`);
    sns = sns.slice(0, MAX_REQUESTS);
  }
  console.log(`  ${sns.length} to ask; ~${((sns.length * DELAY_MS) / 3.6e6).toFixed(1)} h at ${DELAY_MS / 1000} s each\n`);

  const counts = {};
  let consecutiveRefusals = 0, consecutiveNonAnswers = 0, consecutiveNotFound = 0, consecutiveNoLink = 0;
  let consecutiveNetworkErrors = 0, networkBackoffs = 0;
  let stopCode = 0, stopReason = '';
  const refusalWindow = [];                             // 1 = refusal, over the last REFUSAL_WINDOW answers
  const recent = [];                               // the last answers, for the stop notice
  const digitisationProviders = {};

  for (let i = 0; i < sns.length; i++) {
    const sn = sns[i];
    const r = await fetchEdition(sn);
    counts[r.status] = (counts[r.status] || 0) + 1;
    const now = new Date();

    // A network error carries no HTTP status; in --standing it feeds the backoff below,
    // not the refusal counters.
    const networkError = r.status === 'error' && r.http_status == null;
    const countsAsRefusal = r.status === 'refused' || (r.status === 'error' && !(STANDING && networkError));
    consecutiveNetworkErrors = networkError ? consecutiveNetworkErrors + 1 : 0;
    if (ANSWERED.includes(r.status)) networkBackoffs = 0;
    consecutiveRefusals = countsAsRefusal ? consecutiveRefusals + 1 : 0;
    consecutiveNonAnswers = NON_ANSWERS.includes(r.status) && !(STANDING && networkError) ? consecutiveNonAnswers + 1 : 0;
    consecutiveNotFound = r.status === 'not_found' ? consecutiveNotFound + 1 : 0;
    consecutiveNoLink = r.status === 'no_link' ? consecutiveNoLink + 1 : 0;
    refusalWindow.push(countsAsRefusal ? 1 : 0);
    if (refusalWindow.length > REFUSAL_WINDOW) refusalWindow.shift();
    const refusalsInWindow = refusalWindow.reduce((a, b) => a + b, 0);
    recent.push(`${now.toISOString()} sn ${sn}: ${r.status}, HTTP ${r.http_status ?? '-'}${r.error ? `, ${r.error}` : ''}`);
    if (recent.length > 12) recent.shift();

    const copies = r.props?.copies || [];
    const digitisations = r.props?.digitisations || [];
    for (const d of digitisations) {
      const p = d.provider || 'Unknown';
      digitisationProviders[p] = (digitisationProviders[p] || 0) + 1;
    }

    if (DRY_RUN) {
      console.log(JSON.stringify({ sn, status: r.status, http: r.http_status, edition_keys: Object.keys(r.props?.edition || {}), digitisations }));
    } else {
      const base = { ustc_sn: sn, status: r.status, http_status: r.http_status, asked_at: now, ...(RUN_TAG ? { run: RUN_TAG } : {}) };
      if (r.props) {
        const ed = r.props.edition;
        await col.updateOne({ ustc_sn: sn }, {
          $set: {
            ...base,
            title: ed.std_title || '',
            author: ed.author_name_1 || '',
            year: ed.year ?? null,
            place: ed.place || '',
            edition: editionScalars(ed),
            copies_count: copies.length,
            copies: copies.map(c => ({
              library: c.name || '', city: c.city || '', country: c.country || '', shelfmark: c.shelfmark || '',
            })),
            digitisations: digitisations.map(d => ({ provider: d.provider || '', url: d.url || '' })),
            fetched_at: now,
          },
          $unset: { error: '' },
        }, { upsert: true });
      } else if (NON_ANSWERS.includes(r.status)) {
        // Never overwrite an answer with a refusal. The filter matches only a row with no
        // answer (no status in ANSWERED, no harvested title); when an answered row exists
        // the upsert collides on the unique ustc_sn index and the answer is kept.
        await col.updateOne(
          { ustc_sn: sn, status: { $nin: ANSWERED }, title: { $exists: false } },
          { $set: { ...base, ...(r.error ? { error: r.error } : {}) } },
          { upsert: true }
        ).catch(e => { if (e?.code !== 11000) throw e; });
      } else {
        // not_found: an answer with no edition data. Clear stale data fields.
        await col.updateOne({ ustc_sn: sn }, {
          $set: { ...base, copies_count: 0, copies: [], digitisations: [] },
          $unset: { error: '' },
        }, { upsert: true });
      }
    }

    const line = `  ${i + 1}/${sns.length} ` + Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ');
    if ((i + 1) % 10 === 0 || i === sns.length - 1 || NON_ANSWERS.includes(r.status)) {
      console.log(`${now.toISOString()} ${line}${NON_ANSWERS.includes(r.status) ? ` (last: ${r.status}, HTTP ${r.http_status ?? '-'})` : ''}`);
    }

    if (STANDING && consecutiveNetworkErrors >= MAX_CONSECUTIVE_REFUSALS) {
      if (networkBackoffs >= MAX_NETWORK_BACKOFFS) {
        stopCode = 3;
        stopReason = `${MAX_NETWORK_BACKOFFS} waits of ${NETWORK_BACKOFF_MS / 60_000} min in a row with only network errors between them (no HTTP status). Probe one page by hand before restarting.`;
      } else {
        networkBackoffs++;
        consecutiveNetworkErrors = 0;
        console.log(`${now.toISOString()} network errors in a row: waiting ${NETWORK_BACKOFF_MS / 60_000} min (wait ${networkBackoffs} of ${MAX_NETWORK_BACKOFFS}); the numbers missed are asked on a later start`);
        await new Promise(res => setTimeout(res, NETWORK_BACKOFF_MS));
        continue;
      }
    } else if (consecutiveRefusals >= MAX_CONSECUTIVE_REFUSALS) {
      stopCode = 3;
      stopReason = `${MAX_CONSECUTIVE_REFUSALS} refusals in a row (403/429/5xx or network error). Do not retry with another agent string or address.`;
    } else if (refusalsInWindow >= MAX_REFUSALS_IN_WINDOW) {
      stopCode = 3;
      stopReason = `${refusalsInWindow} refusals among the last ${refusalWindow.length} answers. Do not retry with another agent string or address.`;
    } else if (consecutiveNonAnswers >= MAX_CONSECUTIVE_NON_ANSWERS) {
      stopCode = 4;
      stopReason = `${MAX_CONSECUTIVE_NON_ANSWERS} non-answers in a row: USTC's page shape may have changed. Check the parser before restarting.`;
    } else if (consecutiveNotFound >= MAX_CONSECUTIVE_NOT_FOUND || consecutiveNoLink >= MAX_CONSECUTIVE_NO_LINK) {
      stopCode = 4;
      stopReason = `${Math.max(consecutiveNotFound, consecutiveNoLink)} ${consecutiveNotFound ? 'not_found' : 'no_link'} answers in a row for numbers our catalogue holds: probably wrong answers (a block page, or the page's keys renamed). Check a page by hand before restarting; rows of this streak may need asking again (--refetch).`;
    }
    if (stopCode) {
      console.error(`\nSTOP: ${stopReason}\n${recent.join('\n')}`);
      if (!DRY_RUN) notifyStop(`USTC harvester stopped (${RUN_TAG || 'run'}, exit ${stopCode})`,
        `${stopReason}\n\nAsked ${i + 1} of ${sns.length} this start. It will not restart itself.\n\nLast answers:\n\`\`\`\n${recent.join('\n')}\n\`\`\``);
      break;
    }
    if (i < sns.length - 1) await new Promise(res => setTimeout(res, DELAY_MS));
  }

  if (!DRY_RUN && col) {
    try { await col.createIndex({ ustc_sn: 1 }, { unique: true }); } catch {}
  }

  console.log(`\n=== Results ===`);
  console.log(JSON.stringify({ asked: Object.values(counts).reduce((a, b) => a + b, 0), ...counts, stopCode }));
  console.log(`\n--- Digitisation providers ---`);
  Object.entries(digitisationProviders).sort((a, b) => b[1] - a[1]).forEach(([k, v]) => console.log(`  ${k}: ${v}`));

  if (client) await client.close();
  if (DRY_RUN) console.log('\n(DRY RUN — nothing written)');
  if (!stopCode && STANDING && !DRY_RUN) notifyStop(`USTC harvester finished its list (${RUN_TAG})`,
    `Asked ${Object.values(counts).reduce((a, b) => a + b, 0)} this start: ${JSON.stringify(counts)}. The unit stays stopped.`);
  if (stopCode) process.exit(stopCode);
}

main().catch(err => { console.error(err); process.exit(1); });
