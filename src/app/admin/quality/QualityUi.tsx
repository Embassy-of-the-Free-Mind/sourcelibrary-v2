import type { ReactNode } from 'react';

/**
 * The /admin/quality theme and its three layout pieces, shared by /admin/quality and /admin/quality/sample (v3#550)
 * so the sample page adds no design primitive. Moved here unchanged from page.tsx.
 */
/** Palette: dataviz reference slots 1–3 (blue, orange, aqua) and neutrals, stepped separately for dark. */
export const THEME = `
.q-root{color-scheme:light;--q-bg:#f7f6f3;--q-surface:#fcfcfb;--q-text:#1c1b19;--q-muted:#6b6a65;--q-border:#e4e2dc;--q-grid:#ecebe6;--q-link:#a4472a;--q-s1:#2a78d6;--q-s2:#eb6834;--q-s3:#1baf7a;--q-warn:#9a6700;--q-bad:#b42318;--q-good:#1a7f37}
@media (prefers-color-scheme:dark){:root:where(:not([data-theme="light"])) .q-root{color-scheme:dark;--q-bg:#141413;--q-surface:#1a1a19;--q-text:#f2f1ec;--q-muted:#a9a89f;--q-border:#34332f;--q-grid:#2a2926;--q-link:#f0a07f;--q-s1:#3987e5;--q-s2:#d95926;--q-s3:#199e70;--q-warn:#e3b341;--q-bad:#f47067;--q-good:#57ab5a}}
:root[data-theme="dark"] .q-root{color-scheme:dark;--q-bg:#141413;--q-surface:#1a1a19;--q-text:#f2f1ec;--q-muted:#a9a89f;--q-border:#34332f;--q-grid:#2a2926;--q-link:#f0a07f;--q-s1:#3987e5;--q-s2:#d95926;--q-s3:#199e70;--q-warn:#e3b341;--q-bad:#f47067;--q-good:#57ab5a}
.q-root a{color:var(--q-link)} .q-root a:hover{text-decoration:underline}
.q-card{background:var(--q-surface);border:1px solid var(--q-border);border-radius:6px}
.q-muted{color:var(--q-muted)}
.q-table{font-size:13px;min-width:100%} .q-table th{font-weight:500;text-align:left;padding:4px 8px;color:var(--q-muted);font-size:12px;border-bottom:1px solid var(--q-border);white-space:nowrap}
.q-table td{padding:4px 8px;border-bottom:1px solid var(--q-grid);font-variant-numeric:tabular-nums;vertical-align:top}
`;

export function Section({ n, title, sub, children }: { n: number; title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <section className="grid gap-3 content-start min-w-0">
      <div className="grid gap-0.5">
        <h2 className="text-base font-semibold">{n}. {title}</h2>
        {sub && <p className="text-xs q-muted max-w-3xl leading-snug">{sub}</p>}
      </div>
      {children}
    </section>
  );
}

export function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto q-card">
      <table className="q-table">
        <thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

export function NoMeasurement({ what, last }: { what: string; last?: ReactNode }) {
  return (
    <div className="q-card px-4 py-3 text-sm">
      <b>No measurement:</b> <span className="q-muted">{what}{last ? <> · {last}</> : null}</span>
    </div>
  );
}

