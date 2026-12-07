import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import Link from 'next/link';
import {
  ago, buildBoard, getWorkBoardDocs, DEAD_WINDOW_H, FINISHED_WINDOW_H, STALE_MIN,
  type Board, type PrRef,
} from '@/lib/work-board';
import { getSpendLine, type SpendLine } from '@/lib/spend-check';
import { briefSections, getBriefDoc, waitingNotInQueue, BRIEF_STALE_MIN, type BriefSections } from '@/lib/morning-brief';
import { machinesBoard, getMachineDocs, gpuText, type MachinesBoard } from '@/lib/machines-board';

/**
 * /admin/work — work in flight (#5705). Opened for ~30 seconds, often on a phone, to answer one
 * question: is anything waiting on me, and is anything dead? So, top to bottom: decisions waiting on
 * Derek, dead or stuck jobs, running jobs, finished recently. Nothing else, apart from two things on top:
 * the morning brief's three parts (src/lib/morning-brief.ts, #404) and the daily spend check
 * (src/lib/spend-check.ts, #5743).
 *
 * Renderer only: the boxes push one ops_reports document each (scripts/maintenance/work-board-push.mjs,
 * cron every 10 min) and src/lib/work-board.ts sorts them into the four sections. Each source shows
 * its age and turns red past STALE_MIN — a dead pusher must not look like a quiet board.
 * force-dynamic: a failed read renders an error for this request only, never a cached page.
 * Gate: the admin layout's requireAdmin(); refused on partner hosts (tenant-global-paths);
 * X-Robots-Tag noindex (next.config.ts).
 */
export const metadata: Metadata = {
  title: 'Work in flight',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};
export const dynamic = 'force-dynamic';
export const revalidate = 0;

const LINK = 'text-accent-rust hover:underline';
const FINISHED_SHOWN = 20;

function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="grid gap-2 content-start min-w-0">
      <h2 className="text-xs uppercase tracking-wider text-stone-500">
        {title}{count != null && <> <span className="tabular-nums">({count})</span></>}
      </h2>
      {children}
    </section>
  );
}

function List({ children }: { children: ReactNode }) {
  return <ul className="grid rounded border border-stone-200 bg-white divide-y divide-stone-100">{children}</ul>;
}

/** One item: a meta line (name, box, times) and one linked line of text. */
function Item({ head, meta, text, href, tone }: { head: string; meta: ReactNode; text: string; href: string | null; tone?: 'red' | 'amber' }) {
  const headTone = tone === 'red' ? 'text-red-700' : tone === 'amber' ? 'text-amber-700' : 'text-stone-900';
  return (
    <li className="px-3 py-2 grid gap-0.5 min-w-0">
      <div className="flex items-baseline gap-2 min-w-0 text-sm">
        <span className={`font-medium truncate ${headTone}`}>{head}</span>
        <span className="text-xs text-stone-500 whitespace-nowrap ml-auto shrink-0 tabular-nums">{meta}</span>
      </div>
      {href
        ? <a href={href} className={`text-sm leading-snug line-clamp-2 break-words ${LINK}`}>{text || '–'}</a>
        : <p className="text-sm leading-snug line-clamp-2 break-words text-stone-700">{text || '–'}</p>}
    </li>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-stone-500">{children}</p>;
}

function prWords(p: PrRef): string {
  const state = p.state === 'MERGED' ? 'merged' : p.state === 'CLOSED' ? 'closed' : p.checks ?? 'open';
  return [`PR #${p.number}`, state, p.state === 'OPEN' && p.tier ? p.tier.replace('tier:', '') : null, p.blocked ? 'BLOCKED' : null]
    .filter(Boolean).join(' · ');
}

function Sections({ b, now, waiting, above }: { b: Board; now: Date; waiting: Board['waiting']; above: number }) {
  const hiddenDead = [
    b.hidden.superseded ? `${b.hidden.superseded} replaced by a later job on the same issue` : null,
    b.hidden.closed ? `${b.hidden.closed} on closed issues` : null,
    b.hidden.older ? `${b.hidden.older} older than ${DEAD_WINDOW_H} h` : null,
  ].filter(Boolean);
  const finished = b.finished.slice(0, FINISHED_SHOWN);
  const infraEur = b.dead.reduce((a, d) => a + (d.kind === 'infra' ? d.eur_month ?? 0 : 0), 0);
  return (
    <>
      <Section title="Waiting on you" count={waiting.length}>
        {waiting.length === 0 ? <Empty>{above ? 'Nothing beyond Needs you above.' : 'Nothing. No open issue’s last comment asks for a decision.'}</Empty> : (
          <List>
            {waiting.map((w, i) => (
              <Item key={i} head={`#${w.issue.number} ${w.issue.title ?? ''}`}
                meta={<>{w.default ? <b className="text-stone-700">default: {w.default}</b> : null} {ago(w.at, now)}</>}
                text={w.line} href={w.url} />
            ))}
          </List>
        )}
        {above > 0 && <p className="text-xs text-stone-500">{above} more on an issue the queue already names: shown once, under Needs you.</p>}
      </Section>

      <Section title="Dead or stuck" count={b.dead.length}>
        {infraEur > 0 && <p className="text-xs text-red-700">Flagged servers: ≈ €{Math.round(infraEur)}/month. Nothing is stopped automatically: lease, label role=permanent, or delete.</p>}
        {b.dead.length === 0 ? <Empty>Nothing dead.</Empty> : (
          <List>
            {b.dead.map(d => (
              <Item key={`${d.box}:${d.kind}:${d.name}`} head={d.name} tone={d.state === 'stuck' ? 'amber' : 'red'}
                meta={<>{d.box} · {ago(d.at, now)}</>}
                text={`${d.why}${d.issue ? ` · #${d.issue.number} ${d.issue.title ?? ''}` : ''}`}
                href={d.issue?.url ?? null} />
            ))}
          </List>
        )}
        {hiddenDead.length > 0 && <p className="text-xs text-stone-500">Not listed: {hiddenDead.join(', ')}.</p>}
      </Section>

      <Section title="Running" count={b.running.length}>
        {b.running.length === 0 ? <Empty>No job or chain is running.</Empty> : (
          <List>
            {b.running.map(r => (
              <Item key={`${r.box}:${r.kind}:${r.name}`} head={r.name}
                meta={<>{r.box} · up {ago(r.started, now)} · seen {ago(r.last_activity, now)} ago</>}
                text={r.issue ? `#${r.issue.number} ${r.what}` : r.what} href={r.issue?.url ?? null} />
            ))}
          </List>
        )}
      </Section>

      <Section title={`Finished, last ${FINISHED_WINDOW_H} h`} count={b.finished.length}>
        {b.finished.length === 0 ? <Empty>Nothing finished.</Empty> : (
          <List>
            {finished.map(f => (
              <li key={`${f.box}:${f.name}`} className="px-3 py-2 grid gap-0.5 min-w-0">
                <div className="flex items-baseline gap-2 min-w-0 text-sm">
                  <span className="font-medium truncate text-stone-900">{f.name}</span>
                  <span className="text-xs text-stone-500 whitespace-nowrap ml-auto tabular-nums">{ago(f.at, now)}</span>
                </div>
                {f.verdict_url || f.issue
                  ? <a href={f.verdict_url ?? f.issue!.url} className={`text-sm leading-snug line-clamp-2 break-words ${LINK}`}>{f.verdict || `#${f.issue!.number}`}</a>
                  : <p className="text-sm leading-snug line-clamp-2 break-words text-stone-700">{f.verdict || '–'}</p>}
                {f.pr && (
                  <a href={f.pr.url} className={`text-xs ${f.pr.checks === 'red' && f.pr.state === 'OPEN' ? 'text-red-700 hover:underline' : 'text-stone-500 hover:underline'}`}>
                    {prWords(f.pr)}
                  </a>
                )}
              </li>
            ))}
          </List>
        )}
        {b.finished.length > FINISHED_SHOWN && <p className="text-xs text-stone-500">…and {b.finished.length - FINISHED_SHOWN} earlier.</p>}
      </Section>
    </>
  );
}

/**
 * The morning brief (#404): the phone's three parts, every row of each, from the hourly `brief:latest` document.
 * Needs you = the DECISIONS-PENDING queue; Waiting on you (below) keeps the issue DECISION lines it does not name.
 */
function Brief({ s, now }: { s: BriefSections; now: Date }) {
  if (s.state === 'missing') {
    return (
      <Section title="Morning brief">
        <p className="text-sm text-red-700">{s.why} (situation.mjs --brief --push, hourly on main).</p>
      </Section>
    );
  }
  return (
    <section className="grid gap-4 min-w-0">
      <h2 className="text-xs uppercase tracking-wider text-stone-500">
        Morning brief{' '}
        <span className={`normal-case tracking-normal tabular-nums ${s.stale ? 'text-red-700 font-medium' : ''}`}>
          · {ago(s.generated_at, now)} ago{s.stale ? `: no push in ${BRIEF_STALE_MIN / 60} h, the hourly line on main has stopped` : ''}
        </span>
      </h2>

      <Section title="Needs you" count={s.needs?.length ?? 0}>
        {s.needs === null ? <p className="text-sm text-red-700">Decision queue unread: the ops repo could not be read on main.</p>
          : s.needs.length === 0 ? <Empty>Nothing in the decision queue.</Empty> : (
            <List>
              {s.needs.map((n, i) => (
                <li key={i} className="px-3 py-2 grid gap-0.5 min-w-0">
                  <span className="text-sm font-medium text-stone-900 break-words">{n.title}</span>
                  <span className="text-sm leading-snug break-words text-stone-700">default: {n.default}</span>
                  {n.ref && (n.href
                    ? <a href={n.href} className={`text-xs ${LINK}`}>{n.ref}</a>
                    : <span className="text-xs text-stone-500">{n.ref}</span>)}
                </li>
              ))}
            </List>
          )}
        <p className="text-xs text-stone-500">
          <Link href="/platform/admin/decisions" className={LINK}>Answer in Decisions</Link>
          {s.job_questions > 0 && <> · {s.job_questions.toLocaleString('en-US')} job questions nobody has marked (<a href="https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/issues/8551" className={LINK}>v2#8551</a>)</>}
        </p>
      </Section>

      <Section title="Broke" count={s.broke.length}>
        {s.broke.length === 0 ? <Empty>Nothing broke.</Empty> : (
          <List>
            {s.broke.map((x, i) => (
              <li key={i} className="px-3 py-2 grid gap-0.5 min-w-0">
                <span className="text-sm leading-snug break-words text-stone-900">{x.what}</span>
                {!x.owner ? <span className="text-xs text-red-700 font-medium">NO OWNER</span>
                  : x.href ? <a href={x.href} className={`text-xs ${LINK}`}>owner {x.owner}</a>
                  : <span className="text-xs text-stone-500">owner {x.owner}</span>}
              </li>
            ))}
          </List>
        )}
      </Section>

      <Section title="Fine">
        <ul className="grid gap-0.5 text-sm leading-snug text-stone-700">
          {s.fine.map((l, i) => <li key={i} className="break-words">{l}</li>)}
        </ul>
      </Section>
    </section>
  );
}

const PROJECT_SHORT: Record<string, string> = { sourcelibrary: 'SL', earthlove: 'earthlove', makemode: 'MakeMode' };
const money = (n: number, c: string) => `${c === 'EUR' ? '€' : '$'}${n >= 100 ? Math.round(n) : n.toFixed(2).replace(/\.00$/, '')}`;

/**
 * Every machine we pay for (v3 #630), cost and use side by side: the same rows as `situation`'s machines table
 * (src/lib/machines-board.ts → scripts/lib/machines.mjs). One item a machine so it reads at phone width.
 */
function Machines({ m, now }: { m: MachinesBoard; now: Date }) {
  const t = m.truth;
  return (
    <Section title="Machines" count={m.rows.length}>
      <p className="text-xs text-stone-500">
        ${m.total_usd.toLocaleString('en-US')} a month: {Object.entries(m.cost).map(([p, o]) => `${PROJECT_SHORT[p] ?? p} $${Math.round(o.usd)}`).join(' · ')}
        {' · '}
        {t ? <span className={t.ok ? undefined : 'text-red-700 font-medium'}>registry check {ago(t.at, now)} ago: {t.ok ? 'matches the providers' : `does not match (${t.unregistered} unregistered, ${t.gone} gone)`}{t.unverifiable.length ? `; not checkable: ${t.unverifiable.join(', ')}` : ''}</span>
          : <span className="text-red-700">registry check never run</span>}
      </p>
      <List>
        {m.rows.map(r => {
          const use = [
            r.up,
            r.load_per_core != null ? `load ${r.load_per_core}/core` : null,
            r.mem_pct != null ? `mem ${r.mem_pct}%` : null,
            r.disk_pct != null ? `disk ${r.disk_pct}%` : null,
            r.days_idle != null ? `idle ${r.days_idle}d` : null,
          ].filter(Boolean).join(' · ');
          const gpu = r.gpu ? `GPU 24h: ${gpuText(r.gpu)}` : null;
          const text = [r.role, `${PROJECT_SHORT[r.project] ?? r.project} · ${money(r.monthly, r.currency)}/month · lease ${r.lease}`, gpu, r.flags.length ? r.flags.join(', ') : null, r.up !== 'up' ? r.up_why : null].filter(Boolean).join(' · ');
          const bad = r.flags.some(f => /^(DOWN|GONE|LEASE PASSED|DISK )/.test(f));
          return <Item key={r.name} head={r.name} tone={bad ? 'red' : r.flags.length ? 'amber' : undefined} meta={use} text={text} href={null} />;
        })}
      </List>
    </Section>
  );
}

/** The daily spend check (#5743): one line; the four checks behind it on tap. */
function Spend({ s }: { s: SpendLine }) {
  const tone = s.status === 'PASS' ? 'text-stone-700' : s.status === 'WARN' ? 'text-amber-700' : 'text-red-700 font-medium';
  if (!s.sections.length) return <p className={`text-sm ${tone}`}>{s.line}</p>;
  return (
    <details className="text-sm">
      <summary className={`cursor-pointer ${tone}`}>{s.line}</summary>
      <div className="mt-1 grid gap-1 text-xs text-stone-600">
        {s.sections.map(x => (
          <div key={x.title}>
            <span className="font-medium text-stone-800">{x.title}: {x.status}</span>
            <ul className="pl-3">{x.lines.map((l, i) => <li key={i} className="break-words">{l}</li>)}</ul>
          </div>
        ))}
        <a href="https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/issues/5743" className={LINK}>Weekly cut list: #5743</a>
      </div>
    </details>
  );
}

export default async function WorkPage() {
  const now = new Date();
  let board: Board | null = null;
  let spend: SpendLine | null = null;
  let error: string | null = null;
  let brief: BriefSections;
  try {
    board = buildBoard(await getWorkBoardDocs(), now);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  // Its own try: an unreadable brief says so in its block and leaves the rest of the page working.
  try {
    brief = briefSections(await getBriefDoc(), now);
  } catch (e) {
    brief = { state: 'missing', why: `brief unreadable (${e instanceof Error ? e.message : String(e)})` };
  }
  const waiting = board ? waitingNotInQueue(board.waiting, brief) : { rest: [], above: 0 };
  // Its own try, like the brief: an unreadable machines block says so and leaves the page working.
  let machines: MachinesBoard | null = null;
  let machinesError: string | null = null;
  try {
    machines = machinesBoard(await getMachineDocs(), now);
  } catch (e) {
    machinesError = e instanceof Error ? e.message : String(e);
  }
  try {
    spend = await getSpendLine(now);
  } catch (e) {
    spend = { status: 'MISSING', line: `spend check: could not read (${e instanceof Error ? e.message : String(e)})`, day: null, sections: [] };
  }
  return (
    <main className="px-4 py-5 sm:px-6 max-w-3xl mx-auto grid gap-6">
      <header className="grid gap-1">
        <h1 className="text-xl font-semibold text-stone-900">Work in flight</h1>
        {board && (
          <p className="text-xs text-stone-500 flex flex-wrap gap-x-3 gap-y-0.5">
            {board.freshness.map(f => (
              <span key={f.source} className={f.stale ? 'text-red-700 font-medium' : undefined}>
                {f.source}: {f.age_min == null ? 'no data' : `${ago(f.generated_at, now)} ago`}
              </span>
            ))}
          </p>
        )}
        {board?.freshness.some(f => f.stale) && (
          <p className="text-xs text-red-700">
            Red = no push in {STALE_MIN} min: that box’s pusher is down, so its jobs are missing or out of date below.
          </p>
        )}
      </header>
      <Brief s={brief} now={now} />
      <p className="text-xs text-stone-500">
        <Link href="/admin/pipeline/now" className={LINK}>Pipeline now</Link> · <Link href="/admin/quality" className={LINK}>Quality</Link> · <Link href="/platform/admin/decisions" className={LINK}>Decisions</Link>
      </p>
      {spend && <Spend s={spend} />}
      {machines && <Machines m={machines} now={now} />}
      {machinesError && <p className="text-sm text-red-700">Could not read the machines table: {machinesError}</p>}
      {error &&<p className="text-sm text-red-700">Could not read the work board: {error}</p>}
      {board && <Sections b={board} now={now} waiting={waiting.rest} above={waiting.above} />}
      {board && board.errors.length > 0 && (
        <p className="text-xs text-stone-500">GitHub read errors: {board.errors.join('; ')}</p>
      )}
    </main>
  );
}
