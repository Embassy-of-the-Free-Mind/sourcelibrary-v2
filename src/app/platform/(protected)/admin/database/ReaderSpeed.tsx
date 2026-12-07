/**
 * Reader speed by origin and the edge-cache share, one line per UTC day (v3 #1093).
 *
 * Who it is for: whoever decides how many readers the web boxes get (the Worker's PERCENT, v3 #834).
 * The fair comparison is anonymous readers the Worker's random bucket kept on Vercel against those it sent
 * to a box. Rows are ops_reports `edge-cache-<day>`, written at 05:35 UTC on main by
 * scripts/workers/edge-cache-daily.mjs; this component only draws them.
 */

const C = {
  card: { background: '#161b22', border: '1px solid #30363d', borderRadius: 8, padding: '14px 16px' } as const,
  th: { textAlign: 'right' as const, fontSize: 11, color: '#8b949e', textTransform: 'uppercase' as const, letterSpacing: 0.4, padding: '8px 10px', borderBottom: '1px solid #30363d', whiteSpace: 'nowrap' as const },
  td: { fontSize: 13, color: '#c9d1d9', padding: '8px 10px', borderBottom: '1px solid #21262d', textAlign: 'right' as const, fontVariantNumeric: 'tabular-nums' as const, whiteSpace: 'nowrap' as const },
  sub: { fontSize: 12, color: '#8b949e', lineHeight: 1.5 } as const,
};
const MUTED = '#8b949e';
/** Under this many Worker points, a figure is an estimate (the job's MIN_LOGGED). */
const MIN_POINTS = 30;

export interface SpeedCell { requests: number; points: number; p50: number; p95: number; p99: number; slow_share: number | null }
export interface EdgeCacheRow {
  day: string;
  complete?: boolean;
  book?: { share: number | null; requests: number } | null;
  box?: { requests: number; share: number | null } | null;
  speed?: { slow_ms: number; paths: Partial<Record<'vercel_reader' | 'box_reader' | 'box_edge_hit' | 'fallback' | 'vercel_other' | 'box_staff', SpeedCell>> } | null;
  errors?: Record<string, string>;
}

const pct = (x: number | null | undefined) => (x == null ? '–' : `${(x * 100).toFixed(1)}%`);
const n = (x: number) => Math.round(x).toLocaleString('en-US');

function Speed({ c }: { c?: SpeedCell }) {
  if (!c || !c.requests) return <span style={{ color: MUTED }}>none</span>;
  const est = c.points < MIN_POINTS;
  return (
    <span title={`${n(c.points)} Worker points behind ${n(c.requests)} requests; slowest 1% ${Math.round(c.p99)} ms`} style={est ? { color: MUTED } : undefined}>
      {est ? '~' : ''}{Math.round(c.p50)} / {Math.round(c.p95)}
    </span>
  );
}

export default function ReaderSpeed({ rows: given }: { rows: EdgeCacheRow[] | null }) {
  const rows = given ?? [];
  const slowMs = rows.find((r) => r.speed)?.speed?.slow_ms ?? 1500;
  return (
    <section style={{ maxWidth: 1100, marginTop: 32 }}>
      <h2 style={{ fontSize: 18, fontWeight: 600, color: '#e6edf3', margin: '0 0 6px' }}>Readers: book-page speed by origin, and the edge cache</h2>
      <p style={{ ...C.sub, margin: '0 0 12px', maxWidth: 820 }}>
        Milliseconds from the reader&apos;s request to the origin&apos;s first answer, as the Cloudflare Worker timed it: median / slowest 5%.
        &ldquo;Bucket readers&rdquo; are anonymous readers the Worker assigned at random, some kept on Vercel and some sent to a web box,
        so the two columns compare like with like. The Vercel figure includes pages Cloudflare answered from its own cache for Vercel,
        so its median is flattered; the box figure is a box render or the box&apos;s saved copy. Grey with ~ means under {MIN_POINTS} timed requests.
        One row per UTC day, written at 05:35 UTC (scripts/workers/edge-cache-daily.mjs, #1093).
      </p>
      {given === null ? (
        <div style={{ ...C.card, ...C.sub, color: '#f85149' }}>Could not read the rows (ops_reports, type edge_cache_daily); the server log has the error. This is not a reading of zero.</div>
      ) : rows.length === 0 ? (
        <div style={{ ...C.card, ...C.sub }}>No rows yet in ops_reports (type edge_cache_daily).</div>
      ) : (
        <div style={{ ...C.card, padding: 0, overflowX: 'auto' }}>
          <table style={{ borderCollapse: 'collapse', width: '100%' }}>
            <thead>
              <tr>
                <th style={{ ...C.th, textAlign: 'left' }}>Day (UTC)</th>
                <th style={C.th}>Vercel, bucket readers ms</th>
                <th style={C.th}>Box, bucket readers ms</th>
                <th style={C.th}>Over {slowMs / 1000} s: Vercel / box</th>
                <th style={C.th}>Box readers</th>
                <th style={C.th}>Passed back to Vercel</th>
                <th style={C.th}>Book pages from edge cache</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const p = r.speed?.paths ?? {};
                return (
                  <tr key={r.day}>
                    <td style={{ ...C.td, textAlign: 'left' }}>
                      {r.day}{r.complete === false ? <span style={{ color: MUTED }}> (part day)</span> : null}
                    </td>
                    <td style={C.td}>{r.speed ? <Speed c={p.vercel_reader} /> : <span style={{ color: MUTED }}>{r.errors?.speed ? 'unreadable' : 'not measured'}</span>}</td>
                    <td style={C.td}>{r.speed ? <Speed c={p.box_reader} /> : <span style={{ color: MUTED }}>–</span>}</td>
                    <td style={C.td}>{r.speed ? `${pct(p.vercel_reader?.slow_share)} / ${pct(p.box_reader?.slow_share)}` : '–'}</td>
                    <td style={C.td}>{p.box_reader ? n(p.box_reader.requests) : '–'}</td>
                    <td style={C.td}>{r.speed ? n(p.fallback?.requests ?? 0) : '–'}</td>
                    <td style={C.td}>{pct(r.book?.share)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
