import type { QaStream, QaStreamsReport } from '@/lib/qa-streams-report';
import { Table, NoMeasurement } from '../QualityUi';

/**
 * Opus QA by stream, last 7 days (v3#604): which checks ran, how many judge calls each took, what its verdicts feed,
 * and what came of its findings. Renderer only: every figure and every sentence comes from ops_reports/qa-streams
 * (scripts/lib/qa-streams.mjs), written daily with the sample's snapshot.
 */
const n0 = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString('en-US'));
const day = (iso: string | Date) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

function what(s: QaStream) {
  if (s.by_kind) {
    return `${n0(s.by_kind.evidence ?? 0)} router evidence · ${n0(s.by_kind.flagged ?? 0)} check-flagged, not evidence · ${n0((s.by_kind.control ?? 0) + (s.by_kind.draft ?? 0))} controls and drafts`;
  }
  return `${n0(s.books)} books · show ${n0(s.verdicts?.show)}, caveat ${n0(s.verdicts?.caveat)}, fix ${n0(s.verdicts?.fix)}`;
}

export default function QaStreamsPanel({ doc }: { doc: QaStreamsReport | null }) {
  const title = <h2 className="text-base font-semibold">Opus checks by stream, last 7 days</h2>;
  if (!Array.isArray(doc?.streams)) {
    return <section className="grid gap-3">{title}<NoMeasurement what="no report yet: written daily by scripts/audit/quality-sample-snapshot.mjs --apply" /></section>;
  }
  const total = doc.streams.reduce((a, s) => a + s.calls, 0);
  const estimated = doc.streams.reduce((a, s) => a + s.calls_estimated, 0);
  const flagged = doc.streams.reduce((a, s) => a + s.flagged_pages, 0);
  const changed = doc.streams.reduce((a, s) => a + s.changed_after, 0);
  return (
    <section className="grid gap-3 min-w-0">
      <div className="grid gap-0.5">
        {title}
        <p className="text-xs q-muted max-w-3xl leading-snug">
          {day(doc.since)} to {day(doc.until)}: {n0(total)} judge calls{estimated > 0 && <> ({n0(estimated)} estimated from pairs judged, on rows written before the call count was recorded)</>}.
          {' '}{n0(flagged)} pages were flagged and {n0(changed)} of them have been written again since, by any lane, so that is the most that were repaired.
        </p>
      </div>
      <Table head={['Stream', 'Calls', 'What ran', 'Pages flagged', 'Written again since', 'Feeds', 'Reads nothing']}>
        {doc.streams.map((s) => (
          <tr key={s.id}>
            <td>
              <b>{s.name}</b>
              <div className="q-muted text-xs">{s.id} · {s.shape === 'pair' ? 'two facing pages a call' : 'one page a call'}</div>
              {s.retired_pattern && <div className="text-xs" style={{ color: 'var(--q-bad)' }}>Retired shape ({s.retired_pattern.id}): {s.retired_pattern.why}</div>}
            </td>
            <td>{n0(s.calls)}{s.calls_estimated > 0 && <span className="q-muted"> est.</span>}</td>
            <td>{what(s)}<div className="q-muted text-xs">{s.draw}</div></td>
            <td>{n0(s.flagged_pages)}{!s.by_kind && s.flagged_pages > 0 && <div className="q-muted text-xs">{n0(s.flagged_ocr)} transcription · {n0(s.flagged_english)} English</div>}</td>
            <td>{n0(s.changed_after)}</td>
            <td><ul className="grid gap-0.5 text-xs">{s.feeds.map((f) => <li key={f}>{f}</li>)}</ul></td>
            <td className="text-xs">{s.reads_nothing ?? '–'}</td>
          </tr>
        ))}
      </Table>
      {doc.unregistered.length > 0 && (
        <p className="text-xs q-muted max-w-3xl leading-snug">
          Other model reads in the window that are not a standing stream (one-off tests and repairs):{' '}
          {doc.unregistered.slice(0, 8).map((u) => `${u.key} ${n0(u.rows)} rows`).join(' · ')}{doc.unregistered.length > 8 && ` · ${doc.unregistered.length - 8} more`}.
        </p>
      )}
    </section>
  );
}
