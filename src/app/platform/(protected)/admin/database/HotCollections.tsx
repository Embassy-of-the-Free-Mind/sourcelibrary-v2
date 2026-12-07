/**
 * The busiest collections over the chosen range (v3 #1469), ranked by time spent in operations on them, from the
 * `top` counters ops/metrics.sh records every five minutes. Atlas's Real-Time tab showed the same as "hottest
 * collections". One row per collection: a sparkline of how busy it was through the range, then the numbers.
 * Server-rendered; no hover is needed because every number is printed.
 */
import { formatValue } from '@/lib/db-metrics';
import { fmtMs } from '@/lib/db-slow-queries';
import type { CollectionActivity } from '@/lib/db-activity';

const C = {
  card: { background: '#161b22', border: '1px solid #30363d', borderRadius: 8, padding: '14px 16px' } as const,
  th: { textAlign: 'right' as const, fontSize: 11, color: '#8b949e', textTransform: 'uppercase' as const, letterSpacing: 0.4, padding: '8px 10px', borderBottom: '1px solid #30363d', whiteSpace: 'nowrap' as const },
  td: { fontSize: 13, color: '#c9d1d9', padding: '8px 10px', borderBottom: '1px solid #21262d', textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' as const, whiteSpace: 'nowrap' as const, verticalAlign: 'middle' as const },
};
const SPARK = '#3987e5';
/** Per-operation time is often under a millisecond, which fmtMs rounds to "0 ms". */
const perOp = (v: number) => (v < 1 ? `${v.toFixed(2)} ms` : v < 10 ? `${v.toFixed(1)} ms` : fmtMs(v));
const SW = 140;
const SH = 26;

function Spark({ points, max }: { points: CollectionActivity['spark']; max: number }) {
  if (points.length < 2 || !(max > 0)) return null;
  const t0 = points[0][0];
  const span = Math.max(1, points[points.length - 1][0] - t0);
  const xy = points.map(([t, v]) => `${(((t - t0) / span) * (SW - 2) + 1).toFixed(1)},${(SH - 1 - ((v ?? 0) / max) * (SH - 3)).toFixed(1)}`);
  return (
    <svg viewBox={`0 0 ${SW} ${SH}`} width={SW} height={SH} aria-hidden style={{ display: 'block' }}>
      <path d={`M1,${SH - 1}L${xy.join('L')}L${SW - 1},${SH - 1}Z`} fill={SPARK} fillOpacity={0.25} />
      <path d={`M${xy.join('L')}`} fill="none" stroke={SPARK} strokeWidth={1.5} strokeLinejoin="round" />
    </svg>
  );
}

export default function HotCollections({ rows, failed, topSamples }: { rows: CollectionActivity[]; failed: boolean; topSamples: number }) {
  // One scale for every sparkline, so a tall one is a busy collection, not a quiet one drawn large.
  const max = Math.max(0, ...rows.flatMap((r) => r.spark.map((p) => p[1] ?? 0)));
  return (
    <section style={{ marginTop: 20 }}>
      <h2 style={{ fontSize: 16, fontWeight: 600, color: '#e6edf3', margin: '0 0 4px' }}>Busiest collections</h2>
      <p style={{ fontSize: 12, color: '#8b949e', margin: '0 0 10px', lineHeight: 1.5, maxWidth: 820 }}>
        Time the members spent in operations on each collection over the range, all members added. The line is how
        busy it was through the range, on one scale for every row; a second of operation time per second of clock
        means one operation running on it at all times.
      </p>
      {failed ? (
        <div style={{ ...C.card, fontSize: 13, color: '#f85149' }}>The per-collection counters could not be read.</div>
      ) : !rows.length ? (
        <div style={{ ...C.card, fontSize: 13, color: '#8b949e' }}>
          {topSamples >= 2 ? 'No collection was busy in this range.' : 'Not enough per-collection counters in this range yet: the collector began recording them with v3 #1469, and a row needs two samples a bucket apart.'}
        </div>
      ) : (
        <div style={{ ...C.card, padding: 0, overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...C.th, textAlign: 'left' }}>Collection</th>
                <th style={{ ...C.th, textAlign: 'left' }}>Through the range</th>
                <th style={C.th}>Share of time</th>
                <th style={C.th}>Operation time</th>
                <th style={C.th}>Operations</th>
                <th style={C.th} title="Average time per operation">Per op</th>
                <th style={C.th} title="Share of the time that was writes">Writes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.coll}>
                  <td style={{ ...C.td, textAlign: 'left', color: '#e6edf3', fontWeight: 600 }}>{r.coll}</td>
                  <td style={{ ...C.td, textAlign: 'left', padding: '4px 10px' }}><Spark points={r.spark} max={max} /></td>
                  <td style={C.td}>
                    <span aria-hidden style={{ display: 'inline-block', width: 48, height: 6, background: '#21262d', borderRadius: 3, marginRight: 8, verticalAlign: 'middle' }}>
                      <span style={{ display: 'block', width: `${Math.round(r.share * 100)}%`, height: 6, background: SPARK, borderRadius: 3 }} />
                    </span>
                    {Math.round(r.share * 100)}%
                  </td>
                  <td style={C.td}>{fmtMs(r.time_ms)}</td>
                  <td style={C.td}>{formatValue(r.ops)}</td>
                  <td style={C.td}>{r.ops ? perOp(r.time_ms / r.ops) : '–'}</td>
                  <td style={C.td}>{Math.round(r.write_share * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
