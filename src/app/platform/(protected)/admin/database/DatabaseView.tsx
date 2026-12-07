/**
 * The rendering half of /platform/admin/database (v3 #833): takes the newest
 * `db_metrics` row and the rows of the chosen range and draws the page. It
 * reads nothing itself, so it can be rendered from fixed rows to check a state
 * the live set is not in (a member down, a stale collector, a restart).
 */
import Link from 'next/link';
import {
  METRICS, RANGES, backupAgeH, breakGaps, bucketSize, buildSeries, downsample, formatValue, memberNames, summarize,
  type DbMemberRow, type DbMetricsSample, type RangeKey,
} from '@/lib/db-metrics';
import MetricChart from './MetricChart';
import HotCollections from './HotCollections';
import SlowScatter from './SlowScatter';
import {
  cacheActivity, docsChanged, hottestCollections, latency, network, opsByType, targeting, type SlowScatter as ScatterData, type TopRow,
} from '@/lib/db-activity';

const SAMPLE_MS = 5 * 60 * 1000;
const STALE_AFTER_MIN = 15;
const MAX_POINTS = 240;

// One colour per member, by name order, so a member keeps its colour whatever the range shows.
// Dark-surface steps of a validated categorical palette (checked on #161b22 for colour-blind separation and contrast).
const SERIES_COLORS = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'];

const C = {
  card: { background: '#161b22', border: '1px solid #30363d', borderRadius: 8, padding: '14px 16px' } as const,
  big: { fontSize: 22, fontWeight: 600, color: '#e6edf3', lineHeight: 1.15 } as const,
  label: { fontSize: 12, color: '#8b949e', marginTop: 4 } as const,
  sub: { fontSize: 12, color: '#8b949e', marginTop: 4, lineHeight: 1.4 } as const,
  th: { textAlign: 'left' as const, fontSize: 11, color: '#8b949e', textTransform: 'uppercase' as const, letterSpacing: 0.4, padding: '8px 10px', borderBottom: '1px solid #30363d', whiteSpace: 'nowrap' as const },
  td: { fontSize: 13, color: '#c9d1d9', padding: '8px 10px', borderBottom: '1px solid #21262d', verticalAlign: 'top' as const, fontVariantNumeric: 'tabular-nums' as const },
};
const WARN = '#d29922';
/** The primary's dashed line over the stacked operations. */
const OVERLAY = '#e6edf3';
const h2 = { fontSize: 16, fontWeight: 600, color: '#e6edf3', margin: '24px 0 4px' } as const;
const h2note = { fontSize: 12, color: '#8b949e', margin: '0 0 10px', lineHeight: 1.5, maxWidth: 820 } as const;
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(420px, 100%), 1fr))', gap: 12 } as const;
const BAD = '#f85149';

const utc = (t: number) => new Date(t).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
const hoursAgo = (h: number | null | undefined) => (h == null ? 'never' : h < 1 ? 'under 1 h ago' : `${formatValue(h)} h ago`);
function duration(s: number | undefined): string {
  if (s == null) return '–';
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 172800) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}

function Tile({ value, label, sub, color }: { value: string; label: string; sub?: string; color?: string }) {
  return (
    <div style={C.card}>
      <div style={C.label}>{label}</div>
      <div style={{ ...C.big, marginTop: 4, color: color ?? C.big.color }}>{value}</div>
      {sub && <div style={C.sub}>{sub}</div>}
    </div>
  );
}

/** What is wrong with a member, in words; empty when nothing is. */
function memberNotes(m: DbMemberRow): string[] {
  if (!m.reachable) return ['did not answer the collector'];
  const notes: string[] = [];
  if (m.mongo?.error) notes.push(m.mongo.error);
  for (const [unit, state] of Object.entries(m.box?.units ?? {})) if (state !== 'active') notes.push(`${unit} is ${state}`);
  if (m.box?.mongot_serving === false) notes.push('search is not serving');
  if ((m.box?.failed_units ?? 0) > 0) notes.push(`${m.box?.failed_units} failed unit(s)`);
  for (const a of m.box?.alarms_firing ?? []) notes.push(`alarm: ${a}`);
  if (m.box?.reboot_required) notes.push('reboot required');
  if ((m.box?.alarm_run_age_s ?? 0) > 900) notes.push(`alarm check last ran ${duration(m.box?.alarm_run_age_s ?? 0)} ago`);
  return notes;
}

export default function DatabaseView({
  latest, samples, range, now, basePath = '/platform/admin/database', top, scatter,
}: {
  /** One `top` sample per bucket of the range for the busiest collections (null: the read failed). */
  top?: Array<{ at: Date | string; members: Array<{ member: string; reachable: boolean; mongo?: { top?: TopRow[] } }> }> | null;
  /** The slow-operation scatter (null: the read failed; undefined: not asked for). */
  scatter?: ScatterData | null;
  latest: DbMetricsSample | null;
  /** Rows of the chosen range, oldest first; only the charted fields are needed. */
  samples: DbMetricsSample[];
  range: RangeKey;
  now: number;
  /** Where the range links point; the page's own path unless the view is rendered elsewhere. */
  basePath?: string;
}) {
  if (!latest) {
    return (
      <div style={{ maxWidth: 1100 }}>
        <h1 style={{ fontSize: 22, fontWeight: 600 }}>Database</h1>
        <p style={{ color: '#8b949e', marginTop: 12, lineHeight: 1.5, maxWidth: 680 }}>
          No sample yet. The collector on the main box writes one row to <code style={{ color: '#c9d1d9' }}>db_metrics</code> every
          five minutes (<code style={{ color: '#c9d1d9' }}>infrastructure/mongo-selfhost/ops/collect.mjs</code>). If this stays
          empty, read <code style={{ color: '#c9d1d9' }}>/var/log/sourcelibrary/db-metrics.log</code> there.
        </p>
      </div>
    );
  }

  const s = summarize(latest, now);
  const stale = s.ageMin > STALE_AFTER_MIN;
  const names = memberNames([latest, ...samples]);
  const colorOf = (member: string) => SERIES_COLORS[names.indexOf(member) % SERIES_COLORS.length];
  const size = bucketSize(samples.length, MAX_POINTS);
  const round = (v: number | null) => (v == null ? null : Math.round(v * 1000) / 1000);

  const charts = METRICS.map((metric) => ({
    metric,
    series: buildSeries(samples, metric).map((sr) => ({
      member: sr.member,
      color: colorOf(sr.member),
      // Thin first, then break the line wherever samples are missing (2.5 sample-widths apart).
      points: breakGaps(downsample(sr.points, MAX_POINTS), 2.5 * size * SAMPLE_MS).map(([t, v]) => [t, round(v)] as [number, number | null]),
    })),
  }));

  // Activity (v3 #1469): set totals and ratios, thinned the same way as the member lines.
  const thin = (points: Array<[number, number | null]>) =>
    breakGaps(downsample(points, MAX_POINTS), 2.5 * size * SAMPLE_MS).map(([t, v]) => [t, round(v)] as [number, number | null]);
  const ops = opsByType(samples);
  const cache = cacheActivity(samples).sort((a, b) => a.member.localeCompare(b.member, 'en', { numeric: true }));
  // The hit ratio lives in the high 90s: start the scale at the lowest reading's ten below, never above 90, so a
  // drop from 99% to 95% is visible and nothing falls off the bottom.
  const hits = cache.flatMap((c) => c.hit.map((p) => p[1])).filter((v): v is number => v != null);
  const hitFloor = Math.min(90, Math.floor(Math.min(100, ...hits) / 10) * 10);
  const activity = [
    {
      key: 'ops', title: 'Operations per second, by type', unit: '/s', stacked: true,
      note: 'The whole set, stacked by kind; the dashed line is what the primary alone served. Cursor fetches are the later batches of a read.',
      series: [
        ...ops.types.map((t, i) => ({ member: t.label, color: SERIES_COLORS[i], points: thin(t.points) })),
        { member: 'primary', color: OVERLAY, overlay: true, points: thin(ops.primary) },
      ],
    },
    {
      key: 'latency', title: 'Operation latency', unit: ' ms',
      note: 'Average milliseconds per operation, all members, from the server’s own timing of every operation.',
      series: latency(samples).map((l, i) => ({ member: l.label, color: SERIES_COLORS[i], points: thin(l.points) })),
    },
    {
      key: 'targeting', title: 'Query targeting', unit: '', log: true, threshold: { value: 1000, label: '1,000 : 1, Atlas warns' },
      note: 'Documents and index keys a query read for each document it returned (log scale). 1 is perfect; a collection scan for one result reads the whole collection.',
      series: targeting(samples).map((l, i) => ({ member: l.label, color: SERIES_COLORS[i], points: thin(l.points) })),
    },
    {
      key: 'hit', title: 'Cache hit ratio', unit: '%', fixedMax: 100, fixedMin: hitFloor,
      note: 'Share of the pages a member asked its cache for that were already there, per interval. A point below 100% is the rest read from disk; at the volumes scans request, even 98% is a lot of disk.',
      series: cache.map((c) => ({ member: c.member, color: colorOf(c.member), points: thin(c.hit) })),
    },
    {
      key: 'diskread', title: 'Read from disk into the cache', unit: ' MB/s',
      note: 'Megabytes per second each member loaded into its cache from disk. The cache is far smaller than the database, so whole-collection scans read the same data from disk again and again.',
      series: cache.map((c) => ({ member: c.member, color: colorOf(c.member), points: thin(c.readMBs) })),
    },
    {
      key: 'docs', title: 'Documents changed per second', unit: '/s', stacked: true,
      note: 'Inserted, updated and deleted on the primary. One update operation can change many documents.',
      series: docsChanged(samples).map((l, i) => ({ member: l.label, color: SERIES_COLORS[[4, 3, 1][i]], points: thin(l.points) })),
    },
    {
      key: 'net', title: 'Network', unit: ' MB/s',
      note: 'Megabytes per second sent and received by all members, replication and backups included.',
      series: network(samples).map((l, i) => ({ member: l.label, color: SERIES_COLORS[i], points: thin(l.points) })),
    },
  ];
  const hasActivity = samples.some((x) => x.members?.some((m) => m.mongo?.lat));
  const hasCache = samples.some((x) => x.members?.some((m) => m.mongo?.cache?.pages_req != null));
  const hot = top ? hottestCollections(top) : [];

  const members = [...latest.members].sort((a, b) => a.member.localeCompare(b.member, 'en', { numeric: true }));
  const backupAge = backupAgeH(s.backup);
  const listener = s.listener;

  return (
    <div style={{ maxWidth: 1100 }}>
      <h1 style={{ fontSize: 22, fontWeight: 600 }}>Database</h1>
      <p style={{ fontSize: 13, color: '#8b949e', margin: '4px 0 16px', lineHeight: 1.5 }}>
        The self-hosted replica set, sampled every five minutes from the main box. Newest sample: {utc(s.at)} ({s.ageMin} min ago)
        {s.version ? ` · MongoDB ${s.version}` : ''}
      </p>

      {stale && (
        <div role="alert" style={{ ...C.card, borderColor: BAD, marginBottom: 16, fontSize: 13, color: '#e6edf3', lineHeight: 1.5 }}>
          <strong style={{ color: BAD }}>These readings are {s.ageMin} minutes old.</strong> The collector has stopped, or the main box
          cannot reach the database. Nothing below describes the database as it is now. Log on the main box:{' '}
          <code>/var/log/sourcelibrary/db-metrics.log</code>.
        </div>
      )}

      {/* Old readings are dimmed: a stale page must not look like a healthy one. */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(190px, 1fr))', gap: 12, marginBottom: 20, opacity: stale ? 0.55 : 1 }}>
        <Tile
          label="Members answering"
          value={`${s.answered} of ${s.total}`}
          color={s.answered < s.total ? BAD : undefined}
          sub={s.primary ? `Primary: ${s.primary}` : 'No member reports itself primary'}
        />
        <Tile
          label="Furthest behind"
          value={s.maxLagS == null ? '–' : `${formatValue(s.maxLagS)} s`}
          color={(s.maxLagS ?? 0) > 300 ? BAD : undefined}
          sub="Replication lag; the alarm fires above 5 minutes"
        />
        <Tile
          label="Alarms firing"
          value={String(s.alarmsFiring.length)}
          color={s.alarmsFiring.length ? BAD : undefined}
          sub={s.alarmsFiring.length ? s.alarmsFiring.map((a) => `${a.member}: ${a.alarm}`).join(' · ') : 'From each member’s own alarm check'}
        />
        <Tile
          label="Older of the two backups"
          value={s.backup ? hoursAgo(backupAge) : 'unknown'}
          color={backupAge == null || backupAge > 26 ? WARN : undefined}
          sub={
            s.backup
              ? `Full dump ${hoursAgo(s.backup.last_fallback_age_h)} · Percona ${hoursAgo(s.backup.last_backup_age_h)} · restore test ${hoursAgo(s.backup.restore_test_age_h)}. Alarm when either backup is over 26 h`
              : 'The member that takes the backups did not answer this sample'
          }
        />
        <Tile
          label="Public listener"
          value={listener?.conns == null ? '–' : formatValue(listener.conns)}
          color={listener?.conns != null && listener.maxconn && listener.conns > 0.8 * listener.maxconn ? WARN : undefined}
          sub={
            listener
              ? `connections of ${formatValue(listener.maxconn)} allowed · certificate ${listener.cert_ok ? `good for ${listener.cert_days} d` : 'NOT valid'}`
              : 'No member reported the listener'
          }
        />
        <Tile
          label="Search"
          value={`${s.searchServing} of ${s.searchTotal}`}
          color={s.searchServing < s.searchTotal ? BAD : undefined}
          sub="Members whose search process is serving"
        />
        <Tile
          label="Data"
          value={s.data?.gb == null ? '–' : `${formatValue(s.data.gb)} GB`}
          sub={
            s.data
              ? `${formatValue(s.data.storage_gb)} GB on disk · ${formatValue(s.data.index_gb)} GB of indexes · ${((s.data.objects ?? 0) / 1e6).toFixed(1)}M documents`
              : undefined
          }
        />
        <Tile
          label="Oplog window"
          value={s.oplogH == null ? '–' : `${formatValue(s.oplogH)} h`}
          color={s.oplogH != null && s.oplogH < 24 ? WARN : undefined}
          sub="How long a member can be away and still catch up; alarm under 24 h"
        />
      </div>

      <div style={{ ...C.card, padding: 0, overflowX: 'auto', marginBottom: 24, opacity: stale ? 0.55 : 1 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <caption style={{ captionSide: 'top', textAlign: 'left', fontSize: 12, color: '#8b949e', padding: '10px 10px 2px' }}>
            Each member in the newest sample
          </caption>
          <thead>
            <tr>
              <th style={C.th}>Member</th>
              <th style={C.th}>State</th>
              {['Lag', 'Connections', 'Cache used', 'Disk used', 'Load', 'Free memory', 'Up'].map((h) => (
                <th key={h} style={{ ...C.th, textAlign: 'right' }}>{h}</th>
              ))}
              <th style={C.th}>Needs attention</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => {
              const notes = memberNotes(m);
              const right = { ...C.td, textAlign: 'right' as const };
              return (
                <tr key={m.member}>
                  <td style={{ ...C.td, whiteSpace: 'nowrap' }}>
                    <span aria-hidden style={{ display: 'inline-block', width: 14, height: 2, borderRadius: 1, background: colorOf(m.member), verticalAlign: 'middle', marginRight: 8 }} />
                    <span style={{ color: '#e6edf3', fontWeight: 600 }}>{m.member}</span>
                  </td>
                  <td style={{ ...C.td, color: !m.reachable ? BAD : '#c9d1d9' }}>{m.reachable ? (m.mongo?.state ?? 'no answer from mongod').toLowerCase() : 'unreachable'}</td>
                  <td style={right}>{m.mongo?.lag_s == null ? '–' : `${formatValue(m.mongo.lag_s)} s`}</td>
                  <td style={right}>{formatValue(m.mongo?.conn?.current)}</td>
                  <td style={right}>{m.mongo?.cache?.used_pct == null ? '–' : `${formatValue(m.mongo.cache.used_pct)}%`}</td>
                  <td style={{ ...right, color: (m.box?.disk_pct ?? 0) > 75 ? BAD : '#c9d1d9' }}>
                    {m.box?.disk_pct == null ? '–' : `${m.box.disk_pct}%`}
                    {m.box?.disk_avail_gb != null && <span style={{ color: '#6e7681' }}> · {formatValue(m.box.disk_avail_gb)} GB free</span>}
                  </td>
                  <td style={right}>{formatValue(m.box?.load1)}</td>
                  <td style={right}>{m.box?.mem_avail_mb == null ? '–' : `${formatValue(m.box.mem_avail_mb / 1024)} GB`}</td>
                  <td style={right}>{duration(m.mongo?.uptime_s)}</td>
                  <td style={{ ...C.td, color: notes.length ? WARN : '#6e7681' }}>{notes.length ? notes.join(' · ') : 'nothing'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <nav aria-label="Time range" style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginBottom: 12 }}>
        <span style={{ fontSize: 12, color: '#8b949e', marginRight: 4 }}>History</span>
        {(Object.keys(RANGES) as RangeKey[]).map((r) => (
          <Link
            key={r}
            href={r === '24h' ? basePath : `${basePath}?range=${r}`}
            aria-current={r === range ? 'true' : undefined}
            style={{
              fontSize: 13, padding: '4px 11px', borderRadius: 6, textDecoration: 'none', whiteSpace: 'nowrap',
              color: r === range ? '#f0f6fc' : '#8b949e', background: r === range ? '#30363d' : 'transparent',
              border: '1px solid #30363d', fontWeight: r === range ? 500 : 400,
            }}
          >
            {r === '6h' ? '6 hours' : r === '24h' ? '24 hours' : r === '7d' ? '7 days' : '30 days'}
          </Link>
        ))}
        <span style={{ fontSize: 12, color: '#6e7681', marginLeft: 8 }}>
          {samples.length.toLocaleString('en-US')} {samples.length === 1 ? 'sample' : 'samples'}{size > 1 ? `, averaged ${size} to a point` : ''} · times in UTC
        </span>
      </nav>

      <h2 style={{ ...h2, marginTop: 8 }}>Activity</h2>
      <p style={h2note}>
        What the database is doing: how many operations of each kind, how long they take, how much they read to find
        what they return, how often the cache already holds what they read, and how much leaves over the network.
        {!hasActivity && ' Latency, targeting and documents changed start with the samples taken after v3 #1469 shipped.'}
        {hasActivity && !hasCache && ' The cache hit ratio and disk reads start with the samples taken after this chart shipped.'}
      </p>
      <div style={grid}>
        {activity.map((a) => (
          <MetricChart key={a.key} title={a.title} unit={a.unit} note={a.note} series={a.series} stacked={a.stacked} log={a.log} threshold={a.threshold} fixedMax={a.fixedMax} fixedMin={a.fixedMin} />
        ))}
      </div>

      <HotCollections rows={hot} failed={top === null} topSamples={top?.filter((x) => x.members?.some((m) => m.mongo?.top)).length ?? 0} />

      {scatter !== undefined && (
        <section style={{ marginTop: 20 }}>
          {scatter === null ? (
            <div style={{ ...C.card, fontSize: 13, color: BAD }}>The slow operations could not be read.</div>
          ) : !scatter.points.length ? (
            <div style={{ ...C.card, fontSize: 13, color: '#8b949e' }}>
              No slow operations stored for this range yet. They are read from the members&apos; logs once an hour
              (<code>infrastructure/mongo-selfhost/ops/slow-points.mjs</code>).
            </div>
          ) : (
            <SlowScatter data={scatter} />
          )}
        </section>
      )}

      <h2 style={h2}>Health, by member</h2>
      <p style={h2note}>One line per member, so a member that drifts from the others stands out.</p>
      <div style={grid}>
        {charts.map(({ metric, series }) => (
          <MetricChart
            key={metric.key}
            title={metric.title}
            unit={metric.unit}
            note={metric.note}
            series={series}
            fixedMax={metric.unit === '%' ? 100 : undefined}
          />
        ))}
      </div>

      <p style={{ fontSize: 12, color: '#6e7681', marginTop: 16, lineHeight: 1.5, maxWidth: 820 }}>
        A broken line means no reading: a member that did not answer, a sample the collector missed, or a counter that
        restarted with mongod. Rates are averages between two samples, so a burst shorter than five minutes is flattened.
        This page pages nobody; the members&apos; own alarm checks do. Rows live in <code>db_metrics</code> for 90 days and in
        daily files on the main box.
      </p>
    </div>
  );
}
