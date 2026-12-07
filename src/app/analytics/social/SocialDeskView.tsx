import type { ReactNode } from 'react';
import Link from 'next/link';
import { changePct, QUOTE_RULES, type SocialDeskReport, type BurstEpisode, type DayCount } from '@/lib/social-desk';
import { roundedCountLabel, type LibraryStats } from '@/lib/library-stats';
import LinkBuilder from './LinkBuilder';

/** The social desk's body (#1225), rendered from the stored snapshot. Server component; computes nothing. */
const n = (v: number) => Math.round(v).toLocaleString('en-US');
const muted = { color: 'var(--text-muted)' } as const;
const primary = { color: 'var(--text-primary)' } as const;
const accent = { color: 'var(--accent-rust)' } as const;
const border = { borderColor: 'var(--border-color, #30363d)' } as const;

function day(d: string): string {
  return new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
function span(from: string, toExclusive: string): string {
  const last = new Date(Date.parse(`${toExclusive}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  return `${day(from)} to ${day(last)}`;
}
function change(p: number | null): string {
  if (p === null) return 'new';
  return `${p > 0 ? '+' : ''}${p}%`;
}

function Card({ title, children, id }: { title: string; children: ReactNode; id?: string }) {
  return (
    <section id={id} className="rounded-lg border p-4 mb-4" style={border}>
      <h2 className="text-base font-medium mb-2" style={primary}>{title}</h2>
      {children}
    </section>
  );
}

/** 35 bars, one per day; the last 7 (the week shown) in the accent colour. */
function Spark({ days, label }: { days: DayCount[]; label: string }) {
  const max = Math.max(1, ...days.map((d) => d.n));
  const w = 3;
  return (
    <svg viewBox={`0 0 ${days.length * w} 20`} width="100%" height="20" preserveAspectRatio="none" role="img" aria-label={label}>
      {days.map((d, i) => (
        <rect key={d.date} x={i * w + 0.4} y={20 - (d.n / max) * 20} width={w - 0.8} height={(d.n / max) * 20}
          fill={i >= days.length - 7 ? 'var(--accent-rust)' : 'var(--text-muted)'} opacity={i >= days.length - 7 ? 0.95 : 0.45} />
      ))}
    </svg>
  );
}

function Episode({ e }: { e: BurstEpisode }) {
  const b = e.peak;
  return (
    <div className="border-t pt-3 mt-3 first:border-t-0 first:pt-0 first:mt-0" style={border}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="font-medium" style={primary}>{e.network}</span>
        <span className="text-sm" style={muted}>{e.from === e.to ? day(e.from) : `${day(e.from)} to ${day(e.to)}`}</span>
      </div>
      <p className="text-sm mt-1" style={primary}>
        {n(b.visitor_days)} visitor-days on {day(b.date)}, {b.usual < 1 ? 'where none is usual' : <>where {n(b.usual)} is usual ({b.ratio}×)</>}.
        {e.days > 1 && <> {n(e.visitor_days)} over {e.days} flagged days.</>}
      </p>
      <p className="text-sm mt-1" style={muted}>
        Landed on {b.landing.slice(0, 3).map((l) => `${l.key} (${n(l.n)})`).join(', ')}. From {b.countries.slice(0, 5).map((c) => c.key).join(', ')}.
      </p>
      <p className="text-sm mt-1" style={muted}>
        {n(b.signup_starts_from_network)} of them began a sign-up; the site had {n(b.signups_that_day)} sign-ups and {n(b.volunteers_that_day)} volunteer sign-ups that day.
      </p>
    </div>
  );
}

export default function SocialDeskView({ r, lib }: { r: SocialDeskReport; lib: LibraryStats | null }) {
  const week = r.weeks[0];
  const t = r.social_total;
  const active = r.networks.filter((x) => x.weeks.some(Boolean));
  const quiet = r.networks.filter((x) => !x.weeks.some(Boolean)).map((x) => x.network);
  const recent = r.episodes.filter((e) => e.to >= week.from);
  const earlier = r.episodes.filter((e) => e.to < week.from);
  const biggest = earlier.reduce<BurstEpisode | null>((m, e) => (!m || e.peak.visitor_days > m.peak.visitor_days ? e : m), null);

  return (
    <>
      <Card title={`What social sent us, ${span(week.from, week.to)}`}>
        <div className="text-3xl font-medium" style={primary}>
          {n(t.weeks[0])} <span className="text-sm font-normal" style={muted}>visitor-days · four-week average {n(t.prior_avg)} · {change(changePct(t))}</span>
        </div>
        <p className="text-sm mt-2" style={muted}>
          {n(t.signup_starts[0])} of them began a sign-up. All sign-ups: {n(r.signups.weeks[0])} (average {n(r.signups.prior_avg)}). Volunteer sign-ups: {n(r.volunteers.weeks[0])} (average {n(r.volunteers.prior_avg)}).
        </p>
        <ul className="mt-3">
          {active.map((x) => (
            <li key={x.network} className="grid grid-cols-[6.5rem_1fr_4.5rem] items-center gap-2 py-1 border-t first:border-t-0" style={border}>
              <span className="text-sm" style={primary}>{x.network}</span>
              <Spark days={x.by_day} label={`${x.network}, visitor-days per day for five weeks`} />
              <span className="text-sm text-right tabular-nums" style={primary}>
                {n(x.weeks[0])} <span className="block text-xs" style={muted}>avg {n(x.prior_avg)}</span>
              </span>
            </li>
          ))}
        </ul>
        {quiet.length > 0 && <p className="text-xs mt-2" style={muted}>Nothing in five weeks from {quiet.join(', ')}.</p>}
      </Card>

      <Card title="Worth answering">
        {recent.length === 0
          ? <p className="text-sm" style={muted}>No network sent several times its usual this week.</p>
          : <>
              <p className="text-sm mb-3" style={muted}>Someone posted about us. Search the network for posts linking to sourcelibrary.org on these days, and reply.</p>
              {recent.map((e) => <Episode key={`${e.network}-${e.from}`} e={e} />)}
            </>}
        {earlier.length > 0 && (
          <details className="mt-3">
            <summary className="text-sm cursor-pointer" style={accent}>
              Earlier in the five weeks ({earlier.length}), largest {biggest!.network} on {day(biggest!.peak.date)}: {n(biggest!.peak.visitor_days)} visitor-days
            </summary>
            <div className="mt-3">{earlier.map((e) => <Episode key={`${e.network}-${e.from}`} e={e} />)}</div>
          </details>
        )}
        <p className="text-xs mt-3" style={muted}>{r.burst_rule.text}</p>
      </Card>

      <Card title="Numbers you may quote" id="quote">
        {lib ? (
          <>
            <ul className="text-sm space-y-1" style={primary}>
              <li><strong>{roundedCountLabel(lib.books)}</strong> {QUOTE_RULES.books}</li>
              <li><strong>{roundedCountLabel(lib.readableInEnglish)}</strong> {QUOTE_RULES.readableInEnglish}</li>
              <li><strong>{roundedCountLabel(lib.firstTranslations)}</strong> {QUOTE_RULES.firstTranslations}</li>
              <li><strong>{roundedCountLabel(lib.languages, 10)}</strong> {QUOTE_RULES.languages}</li>
            </ul>
            <p className="text-xs mt-2" style={muted}>The same counts the home page shows, rounded down. Exact: {n(lib.books)} · {n(lib.readableInEnglish)} · {n(lib.firstTranslations)} · {n(lib.languages)}.</p>
          </>
        ) : (
          <p className="text-sm" style={accent}>No numbers today: the library counts are more than a week old. Quote none until they refresh.</p>
        )}
        <p className="text-sm mt-3" style={primary}>Do not say:</p>
        <ul className="text-sm list-disc pl-5" style={muted}>
          {QUOTE_RULES.doNotSay.map((s) => <li key={s}>{s}</li>)}
        </ul>
      </Card>

      <Card title="Campaign tags" id="campaigns">
        {r.campaigns.length === 0
          ? <p className="text-sm mb-3" style={muted}>No link we posted carries a campaign tag yet, so no post can be tied to its visits. Make one below for the next post.</p>
          : (
            <ul className="mb-4">
              {r.campaigns.map((c) => (
                <li key={`${c.campaign}-${c.source}-${c.medium}`} className="py-1 border-t first:border-t-0 text-sm" style={border}>
                  <span style={primary}>{c.campaign}</span> <span style={muted}>({c.source}{c.medium ? ` / ${c.medium}` : ''})</span>
                  <span className="block" style={muted}>{n(c.visitor_days)} visitor-days · {n(c.signup_starts)} began a sign-up · {day(c.first_seen)} to {day(c.last_seen)}</span>
                </li>
              ))}
            </ul>
          )}
        <LinkBuilder />
      </Card>

      <Card title="From inside the accounts">
        <p className="text-sm" style={muted}>
          Not connected. Followers, reach and views per post live inside Instagram, Threads, LinkedIn and X and need access to the accounts, which is being arranged. Until then this page shows only what reached the site.
        </p>
      </Card>

      <details className="text-xs mb-8" style={muted}>
        <summary className="cursor-pointer">How these are counted</summary>
        <p className="mt-2">{r.unit}</p>
        <p className="mt-2">{r.utm_note}</p>
        <p className="mt-2">
          &ldquo;Began a sign-up&rdquo; is a visitor-day that opened the sign-up form the same day (the <code>signup_start</code> event); sign-ups and volunteer sign-ups are new accounts and new volunteer forms, from every source.
          {' '}Left out: {n(r.excluded.pool_fingerprints)} proxy-pool browser strings and {n(r.excluded.non_public_host_rows)} page views on local or preview hosts.
        </p>
        <p className="mt-2">
          Snapshot <code>ops_reports/{r._id}</code>, written {new Date(r.generated_at).toUTCString()} by <code>{r.generated_by}</code>. The same facts as text: <code>node_modules/.bin/tsx scripts/analytics/social-desk.ts --stored</code>.
          {' '}All traffic: <Link href="/admin/traffic" style={accent}>Traffic</Link>.
        </p>
      </details>
    </>
  );
}

