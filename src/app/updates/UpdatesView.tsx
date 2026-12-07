import Link from 'next/link';
import ContentPageLayout, { ContentHeader } from '@/components/layout/ContentPageLayout';
import {
  KIND_LABEL, UPDATE_TOPICS, formatUpdateDay, formatUpdateShort, groupUpdatesByDay, groupUpdatesByWeek,
  loadSiteUpdates, type SiteUpdate, type UpdateKind, type UpdateTopic,
} from '@/lib/site-updates';

/**
 * The update log (#568), shared by its pages:
 *   /updates                 highlights, by week: the few things worth opening
 *   /updates/all             every entry, by day
 *   /updates/topic/<topic>   every entry on one of four topics, by day
 * Who it is for: someone who has used the library before and asks "what is new, and where is it?". Each row is a
 * title, what changed in a sentence or two, and a link straight to the thing. The first view stays short so that
 * the answer fits on a screen; the rest is one press away.
 * Entries are files in src/content/updates/ (src/lib/site-updates.ts), read at build time.
 */

const KIND_STYLE: Record<UpdateKind, string> = {
  new: 'text-primary border-accent-rust',
  improved: 'text-secondary border-light',
  fixed: 'text-secondary border-light border-dashed',
};

const LINK = 'text-accent-rust hover:underline';

function Tabs({ view, counts }: { view: 'highlights' | 'all'; counts: { highlights: number; all: number } }) {
  const tab = (active: boolean) =>
    `inline-flex items-baseline gap-1.5 pb-2 -mb-px border-b-2 text-sm font-semibold ${
      active ? 'border-accent-rust text-primary' : 'border-transparent text-secondary hover:text-accent-rust'}`;
  return (
    <nav aria-label="Which updates to show" className="flex gap-6 border-b border-light">
      <Link href="/updates" aria-current={view === 'highlights' ? 'page' : undefined} className={tab(view === 'highlights')}>
        Highlights <span className="font-normal text-muted tabular-nums">{counts.highlights}</span>
      </Link>
      <Link href="/updates/all" aria-current={view === 'all' ? 'page' : undefined} className={tab(view === 'all')}>
        All updates <span className="font-normal text-muted tabular-nums">{counts.all}</span>
      </Link>
    </nav>
  );
}

/** The topic filter on All updates: plain links to prerendered pages, so it works without scripts. */
function TopicFilter({ topic, all }: { topic?: UpdateTopic; all: SiteUpdate[] }) {
  const chip = (active: boolean) =>
    `inline-flex items-baseline gap-1.5 border px-2.5 py-1 text-sm ${
      active ? 'border-accent-rust text-primary font-semibold' : 'border-light text-secondary hover:text-accent-rust hover:border-accent-rust'}`;
  return (
    <nav aria-label="Topic" className="flex flex-wrap gap-2 mt-5">
      <Link href="/updates/all" aria-current={!topic ? 'true' : undefined} className={chip(!topic)}>Everything</Link>
      {UPDATE_TOPICS.map((t) => (
        <Link key={t.id} href={`/updates/topic/${t.id}`} aria-current={topic === t.id ? 'true' : undefined} className={chip(topic === t.id)}>
          {t.label} <span className="font-normal text-muted tabular-nums">{all.filter((e) => e.topic === t.id).length}</span>
        </Link>
      ))}
    </nav>
  );
}

function Entry({ e, showDate }: { e: SiteUpdate; showDate: boolean }) {
  return (
    <li id={e.id} className="scroll-mt-24">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className={`shrink-0 border px-1.5 py-px text-xs font-semibold uppercase tracking-wide ${KIND_STYLE[e.kind]}`}>
          {KIND_LABEL[e.kind]}
        </span>
        <h3 className="font-sans text-lg font-semibold leading-snug text-primary m-0">{e.title}</h3>
        {showDate && <time dateTime={e.date} className="text-sm text-muted">{formatUpdateShort(e.date)}</time>}
      </div>
      <p className="text-secondary leading-relaxed mt-1.5 mb-0">{e.text}</p>
      {e.href && (
        <p className="mt-1.5 mb-0 text-sm">
          <Link href={e.href} className={LINK}>
            {e.linkLabel} <span aria-hidden="true">&rarr;</span>
          </Link>
        </p>
      )}
    </li>
  );
}

export default function UpdatesView({ view, topic }: { view: 'highlights' | 'all'; topic?: UpdateTopic }) {
  const all = loadSiteUpdates();
  const highlights = all.filter((e) => e.highlight);
  const byWeek = view === 'highlights';
  const shown = byWeek ? highlights : topic ? all.filter((e) => e.topic === topic) : all;
  const groups = byWeek ? groupUpdatesByWeek(shown) : groupUpdatesByDay(shown);

  return (
    <ContentPageLayout
      maxWidth="narrow"
      header={
        <ContentHeader
          maxWidth="narrow"
          title="What’s new"
          subtitle="New pages, collections and tools, and what we changed or fixed. Each entry links to where you can see it."
        />
      }
    >
      <Tabs view={view} counts={{ highlights: highlights.length, all: all.length }} />
      {view === 'all' && <TopicFilter topic={topic} all={all} />}

      <div className="mt-10">
        {groups.map((g) => (
          <section key={g.date} className="mb-10">
            <h2 className="font-sans text-sm font-semibold uppercase tracking-wide text-muted mb-4">
              {byWeek
                ? <>Week of <time dateTime={g.date}>{formatUpdateShort(g.date)}</time></>
                : <time dateTime={g.date}>{formatUpdateDay(g.date)}</time>}
            </h2>
            <ul className="list-none p-0 m-0 space-y-6">
              {g.entries.map((e) => <Entry key={e.id} e={e} showDate={byWeek} />)}
            </ul>
          </section>
        ))}
        {shown.length === 0 && <p className="text-secondary">Nothing on this topic yet.</p>}
      </div>

      <p className="border-t border-light pt-6 text-sm text-secondary leading-relaxed">
        {byWeek ? (
          <>These are the larger additions. <Link href="/updates/all" className={LINK}>All updates</Link> also lists smaller changes and fixes, and can be filtered by topic. </>
        ) : (
          <>This lists changes to the site since 13 November 2026. </>
        )}
        New books are not listed here: see{' '}
        <Link href="/new-in-english" className={LINK}>new in English, week by week</Link>.
        Something missing or broken? Use “Give feedback” at the foot of this page.
      </p>
    </ContentPageLayout>
  );
}
