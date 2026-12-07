import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { getDb } from '@/lib/mongodb';

/**
 * /admin/pipeline/completeness — which live books are only partly done, and what each lacks.
 *
 * The "next step" panel on /admin/pipeline gives each book ONE answer, first missing part wins, and a held book
 * answers only "held". This page judges every part independently (scripts/lib/book-completeness.mjs), so a book
 * with English but no cover and no summary shows both gaps. Reads the one ops_reports row that
 * scripts/audit/book-completeness.mjs writes; never scans `books` on the request (request-path-queries.md).
 * Gate: the admin layout's requireAdmin().
 */
export const metadata: Metadata = {
  title: 'Book completeness',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};
export const dynamic = 'force-dynamic';
export const revalidate = 0;

interface Count { books: number; held: number; free: number; pages: number }
interface PartRow { part: string; label: string; filled_by: string; core: boolean; missing: Count }
interface OnlyRow extends Count { part: string; label: string; sample: { id: string; title: string; held: boolean; reads: number }[] }
interface Report {
  generated_at: string | Date;
  status: string;
  denominator: { rule: string; books: number; held: number };
  complete_core: number;
  cover_external: number;
  parts: PartRow[];
  only_missing: OnlyRow[];
  gap_count: Record<string, number>;
  combos: { key: string; books: number; held: number }[];
  hold_reasons: { reason: string; books: number }[];
}

const fmt = (n: number) => n.toLocaleString('en-US');
const STALE_HOURS = 36;

function Section({ title, children, note }: { title: string; children: ReactNode; note?: ReactNode }) {
  return (
    <section className="grid gap-2 content-start min-w-0">
      <h2 className="text-xs uppercase tracking-wider text-stone-500">{title}</h2>
      {note ? <p className="text-sm text-stone-600 max-w-3xl">{note}</p> : null}
      {children}
    </section>
  );
}

function Bar({ share }: { share: number }) {
  return (
    <span className="inline-block h-2 w-24 rounded bg-stone-100 align-middle overflow-hidden" aria-hidden>
      <span className="block h-2 bg-stone-500" style={{ width: `${Math.min(100, Math.round(share * 100))}%` }} />
    </span>
  );
}

export default async function CompletenessPage() {
  const db = await getDb();
  const doc = (await db.collection('ops_reports').findOne({ _id: 'book-completeness:latest' as never })) as unknown as Report | null;

  if (!doc) {
    return (
      <main className="p-4 sm:p-6 grid gap-4">
        <h1 className="text-xl font-semibold">Book completeness</h1>
        <p className="text-sm text-stone-600">No report yet. Run <code>node --env-file=.env.production.local scripts/audit/book-completeness.mjs</code>.</p>
      </main>
    );
  }

  const total = doc.denominator.books;
  const ageH = (Date.now() - new Date(doc.generated_at).getTime()) / 3_600_000;
  const parts = [...doc.parts].sort((a, b) => b.missing.books - a.missing.books);
  const gapRows = Object.entries(doc.gap_count).sort((a, b) => Number(a[0]) - Number(b[0]));

  return (
    <main className="p-4 sm:p-6 grid gap-8 max-w-6xl">
      <header className="grid gap-1">
        <p className="text-sm"><Link className="text-accent-rust hover:underline" href="/admin/pipeline">Pipeline</Link></p>
        <h1 className="text-xl font-semibold">Book completeness</h1>
        <p className="text-sm text-stone-600 max-w-3xl">
          Every part of every live text book, judged on its own. {fmt(total)} books ({doc.denominator.rule});{' '}
          <strong>{fmt(doc.complete_core)}</strong> ({Math.round((100 * doc.complete_core) / total)}%) have every core part.
          {' '}{fmt(doc.denominator.held)} are held out of every lane, so their gaps will not fill until the hold is released.
        </p>
        <p className={`text-xs tabular-nums ${ageH > STALE_HOURS ? 'text-red-700 font-medium' : 'text-stone-500'}`}>
          Measured {new Date(doc.generated_at).toISOString().slice(0, 16).replace('T', ' ')} UTC ({Math.round(ageH)} h ago)
          {doc.status !== 'ok' ? ' · PROBE BROKEN: numbers not trustworthy' : ''}
        </p>
      </header>

      <Section title="Missing, by part" note="Held books are counted apart: a gap in a held book waits on its hold, not on a lane. 'Only gap' = the part is the book's single missing core part, so filling it finishes the book.">
        <div className="overflow-x-auto rounded border border-stone-200 bg-white">
          <table className="w-full text-sm tabular-nums">
            <thead className="text-xs text-stone-500">
              <tr>
                <th className="text-left font-normal px-2 py-1">part</th>
                <th className="text-right font-normal px-2 py-1">missing</th>
                <th className="px-2 py-1" />
                <th className="text-right font-normal px-2 py-1">held</th>
                <th className="text-right font-normal px-2 py-1">free</th>
                <th className="text-right font-normal px-2 py-1">only gap</th>
                <th className="text-left font-normal px-2 py-1">filled by</th>
              </tr>
            </thead>
            <tbody>
              {parts.map((p) => {
                const only = doc.only_missing.find((o) => o.part === p.part);
                return (
                  <tr key={p.part} className="border-t border-stone-100">
                    <td className="px-2 py-1">{p.label}{p.core ? '' : <span className="text-stone-400"> (not core)</span>}</td>
                    <td className="px-2 py-1 text-right">{fmt(p.missing.books)}</td>
                    <td className="px-2 py-1"><Bar share={p.missing.books / total} /></td>
                    <td className="px-2 py-1 text-right text-stone-500">{fmt(p.missing.held)}</td>
                    <td className="px-2 py-1 text-right">{fmt(p.missing.free)}</td>
                    <td className="px-2 py-1 text-right">{only ? fmt(only.books) : '–'}</td>
                    <td className="px-2 py-1 text-xs text-stone-500">{p.filled_by}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-stone-500">Covers stored on an external host (not our image server): {fmt(doc.cover_external)}.</p>
      </Section>

      <Section title="One part away from done" note="Books whose only missing core part is this one, most-read first. The cheapest finishes in the library.">
        <div className="grid gap-2">
          {doc.only_missing.filter((o) => o.books > 0).sort((a, b) => b.books - a.books).map((o) => (
            <details key={o.part} className="rounded border border-stone-200 bg-white px-3 py-2">
              <summary className="cursor-pointer text-sm">
                <strong>{o.label}</strong>: {fmt(o.books)} books ({fmt(o.free)} free, {fmt(o.held)} held)
              </summary>
              <ol className="mt-2 grid gap-0.5 text-sm">
                {o.sample.slice(0, 60).map((b) => (
                  <li key={b.id} className="flex gap-2 min-w-0">
                    <span className="w-12 shrink-0 text-right text-xs text-stone-400 tabular-nums">{fmt(b.reads)}</span>
                    <Link className="truncate hover:underline" href={`/book/${b.id}`}>{b.title || b.id}</Link>
                    {b.held ? <span className="text-xs text-stone-400 shrink-0">held</span> : null}
                  </li>
                ))}
              </ol>
              {o.books > 60 ? <p className="mt-1 text-xs text-stone-500">Full list: <code>book-completeness.mjs --list={o.part} --only</code></p> : null}
            </details>
          ))}
        </div>
      </Section>

      <div className="grid gap-8 md:grid-cols-2">
        <Section title="Commonest gap combinations">
          <ol className="grid gap-0.5 text-sm tabular-nums">
            {doc.combos.slice(0, 20).map((c) => (
              <li key={c.key} className="flex gap-2">
                <span className="w-16 shrink-0 text-right">{fmt(c.books)}</span>
                <span className="w-20 shrink-0 text-right text-xs text-stone-400">held {fmt(c.held)}</span>
                <span className="min-w-0 break-words">{c.key.replaceAll('+', ' + ')}</span>
              </li>
            ))}
          </ol>
        </Section>
        <div className="grid gap-8 content-start">
          <Section title="Books by number of core gaps">
            <ol className="grid gap-0.5 text-sm tabular-nums">
              {gapRows.map(([n, c]) => (
                <li key={n} className="flex gap-2"><span className="w-16 shrink-0 text-right">{fmt(c)}</span><span>{n === '0' ? 'complete' : `${n} missing`}</span></li>
              ))}
            </ol>
          </Section>
          <Section title="Why books are held">
            <ol className="grid gap-0.5 text-sm tabular-nums">
              {doc.hold_reasons.slice(0, 15).map((h) => (
                <li key={h.reason} className="flex gap-2"><span className="w-16 shrink-0 text-right">{fmt(h.books)}</span><span className="min-w-0 break-words">{h.reason}</span></li>
              ))}
            </ol>
          </Section>
        </div>
      </div>
    </main>
  );
}
