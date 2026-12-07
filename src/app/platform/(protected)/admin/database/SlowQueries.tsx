/**
 * Slow queries on the database page (v3 #833 item 2): what Atlas's Query Insights and Performance Advisor showed.
 *
 * Who it is for: whoever asks "what is slow in the database, who sends it, and which index is unused?". Rows are
 * `db_slow_queries`, one per UTC day, written on main by infrastructure/mongo-selfhost/ops/slow-digest.mjs from the
 * members' slow-operation logs; this component only draws them. A shape is field names and operators, never values.
 */
import { callersText, fmtMs, type SlowDigest, type SlowShape } from '@/lib/db-slow-queries';

const C = {
  card: { background: '#161b22', border: '1px solid #30363d', borderRadius: 8, padding: '14px 16px' } as const,
  th: { textAlign: 'right' as const, fontSize: 11, color: '#8b949e', textTransform: 'uppercase' as const, letterSpacing: 0.4, padding: '8px 10px', borderBottom: '1px solid #30363d', whiteSpace: 'nowrap' as const },
  td: { fontSize: 13, color: '#c9d1d9', padding: '8px 10px', borderBottom: '1px solid #21262d', textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' as const, whiteSpace: 'nowrap' as const, verticalAlign: 'top' as const },
  sub: { fontSize: 12, color: '#8b949e', lineHeight: 1.5 } as const,
  h3: { fontSize: 14, fontWeight: 600, color: '#e6edf3', margin: '20px 0 6px' } as const,
  code: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12, color: '#c9d1d9', whiteSpace: 'normal' as const, wordBreak: 'break-word' as const },
};
const MUTED = '#8b949e';
const RED = '#f85149';
const n = (x: number | null | undefined) => (x == null ? '–' : Math.round(x).toLocaleString('en-US'));
const coll = (ns: string) => ns.replace(/^bookstore\./, '');
/** Rows drawn per list; the rest is counted under the table (the full list is in the row and the file on main). */
const SHOW_SCANS = 40;
const SHOW_INDEXES = 60;

/** The numbers row: no line under it, so the shape on the next row reads as part of it. */
const TD = { ...C.td, borderBottom: 'none' };

function ShapeTable({ rows, week }: { rows: SlowShape[]; week?: boolean }) {
  if (!rows.length) return <div style={{ ...C.card, ...C.sub }}>None.</div>;
  return (
    <div style={{ ...C.card, padding: 0, overflowX: 'auto' }}>
      <table style={{ borderCollapse: 'collapse', width: '100%' }}>
        <thead>
          <tr>
            <th style={C.th}>Total</th>
            <th style={C.th}>Runs</th>
            <th style={C.th} title="Median of the runs over 100 ms (the newest day it appeared)">Median</th>
            <th style={C.th}>Slowest</th>
            {week ? <th style={C.th}>Days</th> : null}
            <th style={{ ...C.th, textAlign: 'left' }}>Collection / op</th>
            <th style={{ ...C.th, textAlign: 'left' }} title="Database user the connection signed in as, and the app name when the driver sent one">Caller</th>
            <th style={{ ...C.th, textAlign: 'left' }}>Plan</th>
            <th style={C.th} title="Documents examined per document returned">Read / returned</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => [
            <tr key={s.id}>
              <td style={TD}>{fmtMs(s.total_ms)}</td>
              <td style={TD}>{n(s.count)}</td>
              <td style={TD}>{fmtMs(s.p50_ms)}</td>
              <td style={TD}>{fmtMs(s.max_ms)}</td>
              {week ? <td style={TD}>{s.days ?? '–'}</td> : null}
              <td style={{ ...TD, textAlign: 'left' }}>{coll(s.ns)} <span style={{ color: MUTED }}>{s.op}</span></td>
              <td style={{ ...TD, textAlign: 'left', whiteSpace: 'normal', minWidth: 120 }}>
                {callersText(s.callers)}{s.expected ? <span style={{ color: MUTED }}> (backup)</span> : null}
              </td>
              <td style={{ ...TD, textAlign: 'left', whiteSpace: 'normal', minWidth: 120 }}>
                {s.collscan ? <span style={{ color: RED, fontWeight: 600 }}>COLLSCAN </span> : null}
                <span style={{ color: MUTED }}>{(s.plans ?? []).filter((p) => p.plan !== 'COLLSCAN').slice(0, 1).map((p) => p.plan).join('')}</span>
              </td>
              <td style={TD}>{s.examined_per_returned == null ? '–' : n(s.examined_per_returned)}</td>
            </tr>,
            <tr key={`${s.id}-shape`}>
              <td colSpan={week ? 9 : 8} style={{ ...C.td, textAlign: 'left', whiteSpace: 'normal', paddingTop: 0, borderBottom: '1px solid #30363d' }}><span style={C.code}>{s.shape}</span></td>
            </tr>,
          ])}
        </tbody>
      </table>
    </div>
  );
}

export default function SlowQueries({ digest, failed, now }: { digest: SlowDigest | null; failed?: boolean; now: number }) {
  const head = (
    <>
      <h2 style={{ fontSize: 18, fontWeight: 600, color: '#e6edf3', margin: '0 0 6px' }}>Slow queries</h2>
      <p style={{ ...C.sub, margin: '0 0 12px', maxWidth: 860 }}>
        Every operation over 100 ms that a member logged, grouped by query shape: the field names and operators of the
        filter, sort or pipeline, never the values. The caller is the database user the connection signed in as
        (web, pipeline, laptop, …), with the app name when the driver sent one. One row per UTC day, read from all three
        members at 00:40 UTC (infrastructure/mongo-selfhost/ops/slow-digest.mjs, #833). A new shape over 60 s in a day,
        or a new collection scan over 10 s, that ran ten times or more or came from the site (web), opens one issue;
        the next clean day closes it.
      </p>
    </>
  );
  if (failed) return <section style={{ maxWidth: 1100, marginTop: 32 }}>{head}<div style={{ ...C.card, ...C.sub, color: RED }}>Could not read db_slow_queries; the server log has the error. This is not a reading of zero.</div></section>;
  if (!digest) return <section style={{ maxWidth: 1100, marginTop: 32 }}>{head}<div style={{ ...C.card, ...C.sub }}>No digest yet in db_slow_queries.</div></section>;
  const d = digest;
  const ageH = (now - Date.parse(d.at)) / 3_600_000;
  const missing = d.members.filter((m) => !m.reachable || m.error);
  const since = Object.entries(d.index_since ?? {}).map(([m, t]) => `${m} ${t.slice(0, 16).replace('T', ' ')}`).join(', ');
  const scans = d.collscans.filter((s) => !s.expected);
  const backupScans = d.collscans.length - scans.length;
  return (
    <section style={{ maxWidth: 1100, marginTop: 32 }}>
      {head}
      <div style={{ ...C.card, ...C.sub, marginBottom: 12 }}>
        <span style={{ color: '#c9d1d9' }}>Newest day {d.day}</span>: {n(d.totals.slow)} slow operations ({n(d.totals.joined)} with a known caller),{' '}
        {n(d.totals.shapes)} shapes, {fmtMs(d.totals.total_ms)} in all. Read {d.at.slice(0, 16).replace('T', ' ')} UTC.
        {ageH > 36 ? <span style={{ color: RED }}> The digest is {Math.round(ageH)} h old: the daily run on main has stopped.</span> : null}
        {missing.length ? <span style={{ color: RED }}> Incomplete: {missing.map((m) => `${m.member} ${m.error || 'did not answer'}`).join('; ')}.</span> : null}
        {d.privacy_faults ? <span style={{ color: RED }}> {d.privacy_faults} shape(s) withheld because they looked like they held a value.</span> : null}
      </div>

      <h3 style={C.h3}>Top shapes by total time, {d.day}</h3>
      <ShapeTable rows={d.top_day} />

      <h3 style={C.h3}>Top shapes by total time, last {d.week_days.length} day{d.week_days.length === 1 ? '' : 's'} ({d.week_days[d.week_days.length - 1]} to {d.day})</h3>
      <ShapeTable rows={d.top_week} week />

      <h3 style={C.h3}>Collection scans, last {d.week_days.length} day{d.week_days.length === 1 ? '' : 's'}: {scans.length} shape{scans.length === 1 ? '' : 's'}</h3>
      <p style={{ ...C.sub, margin: '0 0 8px' }}>
        A collection scan reads every document. Not listed: {backupScans} shape{backupScans === 1 ? '' : 's'} from the backups (pbm, mongodump), which read every collection whole by design.
      </p>
      <ShapeTable rows={scans.slice(0, SHOW_SCANS)} week />
      {scans.length > SHOW_SCANS ? <p style={{ ...C.sub, margin: '6px 0 0' }}>And {scans.length - SHOW_SCANS} smaller collection-scan shapes, not drawn.</p> : null}

      <h3 style={C.h3}>Indexes no member has used: {d.unused_indexes.length}</h3>
      <p style={{ ...C.sub, margin: '0 0 8px' }}>
        Zero uses on every member that answered, counted since each member last restarted ({since || 'restart time not read'}).
        A short count window misses indexes used weekly or monthly; a TTL index expires rows and a unique one enforces a rule
        without being used by a query. Check the code before dropping anything (#704).
      </p>
      {d.unused_indexes.length ? (
        <div style={{ ...C.card, padding: 0, overflowX: 'auto', maxHeight: 420, overflowY: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...C.th, textAlign: 'left' }}>Collection</th>
                <th style={{ ...C.th, textAlign: 'left' }}>Index</th>
                <th style={C.th}>Size</th>
                <th style={{ ...C.th, textAlign: 'left' }}>Note</th>
              </tr>
            </thead>
            <tbody>
              {d.unused_indexes.slice(0, SHOW_INDEXES).map((i) => (
                <tr key={`${i.coll}.${i.name}`}>
                  <td style={{ ...C.td, textAlign: 'left' }}>{i.coll}</td>
                  <td style={{ ...C.td, textAlign: 'left' }}><span style={C.code}>{i.name}</span></td>
                  <td style={C.td}>{i.mb == null ? '–' : `${i.mb} MB`}</td>
                  <td style={{ ...C.td, textAlign: 'left', color: MUTED }}>{[i.note, i.hidden ? 'hidden' : null].filter(Boolean).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <div style={{ ...C.card, ...C.sub }}>None.</div>}
      {d.unused_indexes.length > SHOW_INDEXES ? <p style={{ ...C.sub, margin: '6px 0 0' }}>And {d.unused_indexes.length - SHOW_INDEXES} smaller unused indexes, not drawn.</p> : null}
    </section>
  );
}
