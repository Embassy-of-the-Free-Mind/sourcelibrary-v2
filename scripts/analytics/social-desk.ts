/**
 * The social desk snapshot (#1225): what each social network sent the site, week by week,
 * the days one sent several times its usual, campaign tags, sign-ups, and the numbers a
 * caption may quote. One command for sessions; /analytics/social renders the stored copy.
 *
 * PRIOR ART: scripts/analytics/snapshot-metrics.mjs (daily metrics snapshot: sources over
 * 30 days, no per-network weeks, no bursts, no campaigns) and scripts/audit/visitor-cast.mjs
 * (the ops_reports writer pattern). The source rule and the network grouping are imported
 * from scripts/lib/pageview-source.mjs; the burst rule and week windows from
 * src/lib/social-desk.ts; the quotable numbers through libraryStatsFromCache(), the function
 * every public page's getLibraryStats() uses.
 *
 *   node_modules/.bin/tsx scripts/analytics/social-desk.ts            # compute and print (read-only)
 *   node_modules/.bin/tsx scripts/analytics/social-desk.ts --json     # the same as JSON
 *   node_modules/.bin/tsx scripts/analytics/social-desk.ts --stored   # print the stored snapshot, no aggregation
 *   node_modules/.bin/tsx scripts/analytics/social-desk.ts --apply    # compute, print, write ops_reports/social-desk
 *
 * Needs MONGODB_URI (node --env-file is not available through tsx: `set -a; source
 * .env.production.local; set +a` first). Reads analytics_pageviews, analytics_events,
 * users, volunteers, suspected_pool_fingerprints and system_config; writes one
 * ops_reports document, only with --apply. About 30 s over 63 days of pageviews.
 */
import { MongoClient } from 'mongodb';
import { sourceExpr, networkOfSource, socialNetwork, UTM_NOTE, SOCIAL_NETWORKS } from '../lib/pageview-source.mjs';
import { NON_PUBLIC_HOST } from '../lib/standard-metrics.mjs';
import { libraryStatsFromCache, roundedCountLabel } from '../../src/lib/library-stats';
import {
  SOCIAL_DESK_REPORT_ID, BURST_RATIO, BURST_FLOOR, BASELINE_DAYS, QUOTE_RULES,
  weekWindows, weekSeries, weekSums, findBurstDays, burstEpisodes, changePct, utcDate, dateRange,
  type SocialDeskReport, type NetworkWeek, type Burst, type CampaignRow, type Ranked, type QuotableNumbers,
} from '../../src/lib/social-desk';

const DAY_MS = 86_400_000;
const args = new Set(process.argv.slice(2));
const APPLY = args.has('--apply');
const JSON_OUT = args.has('--json');
const STORED = args.has('--stored');

const UNIT =
  'A visitor-day is one address and browser on one UTC day (Plausible\'s visitor; .claude/docs/metric-definitions.md). ' +
  'A visitor-day is counted under a network when at least one of its page views came from it: a utm tag first, otherwise the referrer, ' +
  'otherwise a social app\'s in-app browser (stored from 2026-11-24). Proxy-pool fingerprints and local or preview hosts are left out.';

type Via = 'referrer' | 'utm' | 'in_app';
interface VisitorDay {
  networks: Map<string, { via: Via; first: { t: Date; p: string; c: string | null } }>;
}

function top(counts: Map<string, number>, n = 6): Ranked[] {
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([key, v]) => ({ key, n: v }));
}
const inc = (m: Map<string, number>, k: string, by = 1) => m.set(k, (m.get(k) || 0) + by);

async function build(client: MongoClient): Promise<SocialDeskReport> {
  const db = client.db(process.env.MONGODB_DB || 'bookstore');
  const now = new Date();
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())); // today 00:00 UTC, exclusive
  const weeks = weekWindows(end);
  const windowFrom = weeks[weeks.length - 1].from;
  const scanFrom = new Date(Date.parse(`${windowFrom}T00:00:00Z`) - BASELINE_DAYS * DAY_MS);

  // Same exclusion as /admin/traffic (src/lib/analytics-traffic.ts poolFingerprints).
  const pool = (await db.collection('suspected_pool_fingerprints')
    .find({ last_seen: { $gte: scanFrom } }).project({ _id: 1 }).toArray()).map((r) => r._id as unknown as string);

  // One row per (day, address, browser, source, in-app, host, campaign): small enough to finish in JS.
  const groups = await db.collection('analytics_pageviews').aggregate([
    { $match: { timestamp: { $gte: scanFrom, $lt: end }, path: { $ne: null }, ...(pool.length ? { userAgent: { $nin: pool } } : {}) } },
    { $addFields: { _s: sourceExpr() } },
    { $match: { $or: [{ _s: { $ne: 'direct' } }, { in_app: { $exists: true } }, { 'utm.campaign': { $nin: [null, ''] } }] } },
    {
      $group: {
        _id: {
          d: { $dateToString: { format: '%Y-%m-%d', date: '$timestamp' } },
          ip: '$ip', ua: '$userAgent', s: '$_s', app: '$in_app', host: '$host',
          tagged: { $cond: [{ $eq: [{ $type: '$utm.source' }, 'string'] }, { $ne: [{ $trim: { input: '$utm.source' } }, ''] }, false] },
          camp: '$utm.campaign', med: '$utm.medium',
        },
        pv: { $sum: 1 },
        first: { $min: { t: '$timestamp', p: '$path', c: '$country' } },
      },
    },
  ], { allowDiskUse: true }).toArray();

  const vdays = new Map<string, VisitorDay>(); // `${day}|${ip}|${ua}`
  const campaigns = new Map<string, { campaign: string; source: string; medium: string | null; vd: Set<string>; pv: number; first: string; last: string }>();
  let nonPublicRows = 0;

  for (const g of groups) {
    const id = g._id as { d: string; ip: string | null; ua: string | null; s: string; app?: string; host?: string; tagged: boolean; camp?: string; med?: string };
    if (id.host && NON_PUBLIC_HOST.test(id.host)) { nonPublicRows += g.pv; continue; }
    if (!id.ip) continue; // no address, no visitor
    const vkey = `${id.d}|${id.ip}|${id.ua || ''}`;

    // The network: by source name when there is a source, else by the in-app browser (pageview-source.mjs).
    const hit = id.s !== 'direct'
      ? (() => { const network = networkOfSource(id.s); return network ? { network, via: (id.tagged ? 'utm' : 'referrer') as Via } : null; })()
      : socialNetwork({ referrer: 'direct', in_app: id.app ?? null });
    if (hit) {
      if (!vdays.has(vkey)) vdays.set(vkey, { networks: new Map() });
      const vd = vdays.get(vkey)!;
      const prev = vd.networks.get(hit.network);
      if (!prev || g.first.t < prev.first.t) vd.networks.set(hit.network, { via: hit.via as Via, first: g.first });
    }

    if (id.camp) {
      const ckey = `${id.camp}|${id.s}|${id.med || ''}`;
      if (!campaigns.has(ckey)) campaigns.set(ckey, { campaign: id.camp, source: id.s, medium: id.med || null, vd: new Set(), pv: 0, first: id.d, last: id.d });
      const c = campaigns.get(ckey)!;
      c.vd.add(vkey); c.pv += g.pv;
      if (id.d < c.first) c.first = id.d;
      if (id.d > c.last) c.last = id.d;
    }
  }

  // Sign-up starts, joined to visitor-days on address + browser + day (both collections store
  // the same anonymised address and user agent; metric-definitions.md "join on address and browser").
  const starts = new Set<string>();
  for (const e of await db.collection('analytics_events')
    .find({ event: 'signup_start', timestamp: { $gte: scanFrom, $lt: end } })
    .project({ ip: 1, user_agent: 1, timestamp: 1 }).toArray()) {
    if (e.ip) starts.add(`${utcDate(e.timestamp)}|${e.ip}|${e.user_agent || ''}`);
  }

  const perDayCount = async (coll: string, field: string) => {
    const rows = await db.collection(coll).aggregate([
      { $match: { [field]: { $gte: scanFrom, $lt: end } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: `$${field}` } }, n: { $sum: 1 } } },
    ]).toArray();
    return new Map(rows.map((r) => [r._id as string, r.n as number]));
  };
  const signupsByDay = await perDayCount('users', 'createdAt');
  const volunteersByDay = await perDayCount('volunteers', 'created_at');

  // Per network: visitor-days per day, sign-up starts per day, via counts, first landings.
  const latest = new Set(dateRange(weeks[0].from, weeks[0].to));
  const perNet = new Map<string, { perDay: Map<string, number>; starts: Map<string, number>; via: Record<Via, number>; landing: Map<string, Map<string, number>>; countries: Map<string, Map<string, number>> }>();
  const totalPerDay = new Map<string, number>();
  const totalStarts = new Map<string, number>();
  for (const [vkey, vd] of vdays) {
    const day = vkey.slice(0, 10);
    inc(totalPerDay, day);
    if (starts.has(vkey)) inc(totalStarts, day);
    for (const [network, info] of vd.networks) {
      if (!perNet.has(network)) perNet.set(network, { perDay: new Map(), starts: new Map(), via: { referrer: 0, utm: 0, in_app: 0 }, landing: new Map(), countries: new Map() });
      const n = perNet.get(network)!;
      inc(n.perDay, day);
      if (starts.has(vkey)) inc(n.starts, day);
      if (latest.has(day)) n.via[info.via]++;
      if (!n.landing.has(day)) { n.landing.set(day, new Map()); n.countries.set(day, new Map()); }
      inc(n.landing.get(day)!, (info.first.p || '?').split('?')[0]);
      inc(n.countries.get(day)!, info.first.c || 'unknown');
    }
  }

  const order = SOCIAL_NETWORKS.map((s) => s.label);
  const networks: NetworkWeek[] = order.map((network) => {
    const n = perNet.get(network);
    const perDay = n?.perDay || new Map();
    return {
      network,
      ...weekSeries(perDay, weeks),
      signup_starts: weekSums(n?.starts || new Map(), weeks),
      via: n?.via || { referrer: 0, utm: 0, in_app: 0 },
    };
  }).sort((a, b) => b.weeks[0] - a.weeks[0] || b.prior_avg - a.prior_avg);

  const bursts: Burst[] = [];
  for (const [network, n] of perNet) {
    for (const b of findBurstDays(n.perDay, windowFrom, weeks[0].to)) {
      bursts.push({
        date: b.date, network, visitor_days: b.n, usual: b.usual, ratio: b.ratio,
        landing: top(n.landing.get(b.date) || new Map()),
        countries: top(n.countries.get(b.date) || new Map(), 8),
        signups_that_day: signupsByDay.get(b.date) || 0,
        volunteers_that_day: volunteersByDay.get(b.date) || 0,
        signup_starts_from_network: n.starts.get(b.date) || 0,
      });
    }
  }
  bursts.sort((a, b) => b.date.localeCompare(a.date) || b.visitor_days - a.visitor_days);

  const campaignRows: CampaignRow[] = [...campaigns.values()].map((c) => ({
    campaign: c.campaign, source: c.source, medium: c.medium,
    visitor_days: c.vd.size, pageviews: c.pv,
    signup_starts: [...c.vd].filter((k) => starts.has(k)).length,
    first_seen: c.first, last_seen: c.last,
  })).filter((c) => c.last_seen >= windowFrom).sort((a, b) => b.visitor_days - a.visitor_days).slice(0, 40);

  const hs = await db.collection('system_config').findOne({ _id: 'homepage_stats' as never });
  const lib = libraryStatsFromCache(hs as Record<string, unknown> | null);
  const quotable: QuotableNumbers | null = lib ? {
    books: lib.books, readableInEnglish: lib.readableInEnglish, firstTranslations: lib.firstTranslations, languages: lib.languages,
    as_of: hs?.updatedAt ? new Date(hs.updatedAt).toISOString() : null,
  } : null;

  return {
    _id: SOCIAL_DESK_REPORT_ID,
    type: 'social_desk',
    generated_at: new Date().toISOString(),
    generated_by: 'scripts/analytics/social-desk.ts',
    weeks,
    window: { from: windowFrom, to: weeks[0].to },
    unit: UNIT,
    utm_note: UTM_NOTE,
    networks,
    social_total: { ...weekSeries(totalPerDay, weeks), signup_starts: weekSums(totalStarts, weeks) },
    signups: weekSeries(signupsByDay, weeks),
    volunteers: weekSeries(volunteersByDay, weeks),
    bursts,
    episodes: burstEpisodes(bursts),
    burst_rule: {
      ratio: BURST_RATIO, floor: BURST_FLOOR, baseline_days: BASELINE_DAYS,
      text: `A day is flagged when a network sent at least ${BURST_RATIO} times its usual and at least ${BURST_FLOOR} visitor-days; usual is the median of the ${BASELINE_DAYS} days before.`,
    },
    campaigns: campaignRows,
    platform_numbers: null,
    quotable,
    excluded: { pool_fingerprints: pool.length, non_public_host_rows: nonPublicRows },
  };
}

const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const pct = (p: number | null) => (p === null ? 'new' : `${p > 0 ? '+' : ''}${p}%`);

function toText(r: SocialDeskReport): string {
  const w = r.weeks[0];
  const lines: string[] = [];
  lines.push(`SOCIAL DESK — week ${w.from} to ${r.weeks[0].to} (exclusive), against the four weeks before. Generated ${r.generated_at}.`);
  lines.push('');
  lines.push(`From social: ${fmt(r.social_total.weeks[0])} visitor-days (4-week average ${fmt(r.social_total.prior_avg)}, ${pct(changePct(r.social_total))}); ${fmt(r.social_total.signup_starts[0])} of them began a sign-up.`);
  lines.push(`Sign-ups (all sources): ${fmt(r.signups.weeks[0])} (average ${fmt(r.signups.prior_avg)}). Volunteer sign-ups: ${fmt(r.volunteers.weeks[0])} (average ${fmt(r.volunteers.prior_avg)}).`);
  lines.push('');
  lines.push('network      this week  4-wk avg  change  began sign-up  weeks (latest first)');
  for (const n of r.networks) {
    if (!n.weeks.some(Boolean)) continue;
    lines.push(`${n.network.padEnd(12)} ${fmt(n.weeks[0]).padStart(9)} ${fmt(n.prior_avg).padStart(9)} ${pct(changePct(n)).padStart(7)} ${fmt(n.signup_starts[0]).padStart(14)}  ${n.weeks.map(fmt).join(' / ')}`);
  }
  const quiet = r.networks.filter((n) => !n.weeks.some(Boolean)).map((n) => n.network);
  if (quiet.length) lines.push(`No visitor-days in five weeks: ${quiet.join(', ')}.`);
  lines.push('');
  lines.push(`BURSTS (${r.burst_rule.text} Days of one network that run together are one episode.)`);
  if (!r.episodes.length) lines.push('  none in the five weeks.');
  for (const e of r.episodes) {
    const b = e.peak;
    const span = e.from === e.to ? e.from : `${e.from} to ${e.to} (${e.days} flagged days, ${fmt(e.visitor_days)} visitor-days)`;
    lines.push(`  ${e.network} ${span}. Peak ${b.date}: ${fmt(b.visitor_days)} visitor-days, ${b.usual < 1 ? "usual none" : `usual ${fmt(b.usual)} (${b.ratio}x)`}; sign-ups that day ${fmt(b.signups_that_day)}, volunteers ${fmt(b.volunteers_that_day)}, ${fmt(b.signup_starts_from_network)} of the ${b.network} visitor-days began a sign-up.`);
    lines.push(`     landed on: ${b.landing.map((l) => `${l.key} ${fmt(l.n)}`).join(', ')}`);
    lines.push(`     countries: ${b.countries.map((c) => `${c.key} ${fmt(c.n)}`).join(', ')}`);
  }
  lines.push('');
  lines.push('CAMPAIGN TAGS (utm_campaign, five weeks)');
  if (!r.campaigns.length) lines.push('  none yet: no link we posted carries a campaign tag.');
  for (const c of r.campaigns) lines.push(`  ${c.campaign} (${c.source}${c.medium ? ` / ${c.medium}` : ''}): ${fmt(c.visitor_days)} visitor-days, ${fmt(c.pageviews)} page views, ${fmt(c.signup_starts)} began sign-up, ${c.first_seen} to ${c.last_seen}`);
  lines.push('');
  lines.push('NUMBERS WE MAY QUOTE (system_config.homepage_stats via libraryStatsFromCache, as the public pages read them)');
  if (!r.quotable) lines.push('  withheld: the cached counts are missing or older than 7 days. Quote no number until the 05:15 prewarm job runs.');
  else {
    const q = r.quotable;
    lines.push(`  ${roundedCountLabel(q.books)} ${QUOTE_RULES.books} (${fmt(q.books)})`);
    lines.push(`  ${roundedCountLabel(q.readableInEnglish)} ${QUOTE_RULES.readableInEnglish} (${fmt(q.readableInEnglish)})`);
    lines.push(`  ${roundedCountLabel(q.firstTranslations)} ${QUOTE_RULES.firstTranslations} (${fmt(q.firstTranslations)})`);
    lines.push(`  ${roundedCountLabel(q.languages, 10)} ${QUOTE_RULES.languages} (${fmt(q.languages)})`);
    lines.push(`  as of ${q.as_of ?? 'unknown'}. Do not say: ${QUOTE_RULES.doNotSay.join('; ')}.`);
  }
  lines.push('');
  lines.push('Not here: followers, reach and per-post views from inside Instagram, Threads, LinkedIn or X (need account access; platform_numbers is null).');
  lines.push(`Unit: ${r.unit}`);
  lines.push(r.utm_note);
  return lines.join('\n');
}

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set: `set -a; source .env.production.local; set +a` first');
  const client = new MongoClient(process.env.MONGODB_URI);
  await client.connect();
  try {
    let report: SocialDeskReport | null;
    if (STORED) {
      report = (await client.db(process.env.MONGODB_DB || 'bookstore').collection('ops_reports').findOne({ _id: SOCIAL_DESK_REPORT_ID as never })) as unknown as SocialDeskReport | null;
      if (!report) throw new Error('no stored ops_reports/social-desk yet: run with --apply');
    } else {
      report = await build(client);
    }
    console.log(JSON_OUT ? JSON.stringify(report, null, 2) : toText(report));
    if (APPLY && !STORED) {
      await client.db(process.env.MONGODB_DB || 'bookstore').collection('ops_reports')
        .replaceOne({ _id: SOCIAL_DESK_REPORT_ID as never }, report as never, { upsert: true });
      console.error(`wrote ops_reports/${SOCIAL_DESK_REPORT_ID}`);
    }
  } finally {
    await client.close();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
