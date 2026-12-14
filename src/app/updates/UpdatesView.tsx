import Image from 'next/image';
import Link from 'next/link';
import ShareButton from '@/components/ui/ShareButton';
import ContentPageLayout from '@/components/layout/ContentPageLayout';
import UpdatesHero from './UpdatesHero';
import { listedPosts } from '@/app/articles/posts';
import {
  FULL_LOG_SINCE, KIND_LABEL, RECENT_WEEKS, UPDATE_TOPICS, formatUpdateDay, formatUpdateLong, formatUpdateMonth, formatUpdateShort,
  formatWeekGrowth, formatWeekStats, groupUpdatesByDay, groupUpdatesByWeek, loadSiteUpdates, loadUpdateStats, updatePath, weeksBetween,
  type SiteUpdate,
  type UpdateKind, type UpdateTopic, type WeekStats, weekStart,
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

function Entry({ e, showDate, large }: { e: SiteUpdate; showDate: boolean; large: boolean }) {
  return (
    <li id={e.id} className="scroll-mt-24">
      {large && e.image && (
        <Link href={e.href ?? updatePath(e)} className="block mb-3 border border-light overflow-hidden group" tabIndex={-1} aria-hidden="true">
          <Image
            src={e.image}
            alt=""
            width={1200}
            height={630}
            sizes="(min-width: 768px) 640px, 100vw"
            className="w-full h-auto transition-opacity group-hover:opacity-90"
          />
        </Link>
      )}
      <div className="flex gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className={`shrink-0 border px-1.5 py-px text-xs font-semibold uppercase tracking-wide ${KIND_STYLE[e.kind]}`}>
              {KIND_LABEL[e.kind]}
            </span>
            <h3 className="font-sans text-lg font-semibold leading-snug text-primary m-0">{e.title}</h3>
            {showDate && <time dateTime={e.date} className="text-sm text-muted">{formatUpdateShort(e.date)}</time>}
          </div>
          <p className="text-secondary leading-relaxed mt-1.5 mb-0">{e.text}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            {e.href && (
              <Link href={e.href} className={LINK}>
                {e.linkLabel} <span aria-hidden="true">&rarr;</span>
              </Link>
            )}
            <ShareButton
              variant="icon"
              label="Share"
              title={e.title}
              url={`https://sourcelibrary.org${updatePath(e)}`}
              surface="updates"
              className="-my-2"
            />
          </div>
        </div>
        {!large && e.image && (
          <Link href={e.href ?? updatePath(e)} className="hidden sm:block shrink-0 w-36 self-start border border-light overflow-hidden" tabIndex={-1} aria-hidden="true">
            <Image src={e.image} alt="" width={1200} height={630} sizes="144px" className="w-full h-auto" />
          </Link>
        )}
      </div>
    </li>
  );
}

/** Articles published each week (their Monday), from the articles list; "17 October 2026" is a calendar day. */
function articlesByWeek(): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of listedPosts) {
    const t = Date.parse(p.date);
    if (Number.isNaN(t)) continue;
    const d = new Date(t);
    const monday = weekStart(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())).toISOString().slice(0, 10));
    out.set(monday, (out.get(monday) ?? 0) + 1);
  }
  return out;
}

/** Two quiet lines under a week: what the library gained, then the work that went into it. */
function WeekNumbers({ growth, work, inline = false }: { growth: string; work: string; inline?: boolean }) {
  if (!growth && !work) return null;
  return (
    <div className={`text-xs text-muted tabular-nums ${inline ? '' : '-mt-2 mb-4'}`}>
      {growth && <p className="m-0">{growth}</p>}
      {work && <p className="m-0">{work}</p>}
    </div>
  );
}

interface EarlierWeek { monday: string; stats?: WeekStats; entries: SiteUpdate[] }

/** Every week older than the recent ones, back to the first week with commits, grouped by the month of its Monday. */
function earlierWeeks(
  allGroups: { date: string; entries: SiteUpdate[] }[], stats: Record<string, WeekStats>, articles: Map<string, number>,
) {
  const older = allGroups.slice(RECENT_WEEKS);
  const recentOldest = allGroups[Math.min(RECENT_WEEKS, allGroups.length) - 1]?.date;
  if (!recentOldest) return [];
  const firsts = [...Object.keys(stats), ...older.map((g) => g.date)].sort();
  if (!firsts.length || firsts[0] >= recentOldest) return [];
  const byMonday = new Map(older.map((g) => [g.date, g.entries]));
  const months: { month: string; weeks: EarlierWeek[] }[] = [];
  // weeksBetween includes the oldest recent week itself; it is shown above, so drop it.
  for (const monday of weeksBetween(firsts[0], recentOldest).slice(1)) {
    const week = { monday, stats: stats[monday], entries: byMonday.get(monday) ?? [] };
    // A week shows when something happened in it: work, a book or collection added, an article, an entry.
    if (!formatWeekStats(week.stats) && !formatWeekGrowth(week.stats, articles.get(monday)) && !week.entries.length) continue;
    const month = monday.slice(0, 7);
    const last = months[months.length - 1];
    if (last && last.month === month) last.weeks.push(week);
    else months.push({ month, weeks: [week] });
  }
  return months;
}

export default function UpdatesView({ view, topic }: { view: 'highlights' | 'all'; topic?: UpdateTopic }) {
  const all = loadSiteUpdates();
  const highlights = all.filter((e) => e.highlight);
  const byWeek = view === 'highlights';
  const shown = byWeek ? highlights : topic ? all.filter((e) => e.topic === topic) : all;
  const allGroups = byWeek ? groupUpdatesByWeek(shown) : groupUpdatesByDay(shown);
  // Highlights: the recent weeks in full; every older week back to the first commit as one heading, its numbers and
  // title links, by month. Weeks with nothing to open still show, so the page is a record of every week's work.
  const groups = byWeek ? allGroups.slice(0, RECENT_WEEKS) : allGroups;
  const stats = byWeek ? loadUpdateStats() : {};
  const articles = byWeek ? articlesByWeek() : new Map<string, number>();
  const earlier = byWeek ? earlierWeeks(allGroups, stats, articles) : [];
  const since = all.length ? formatUpdateLong(all[all.length - 1].date) : '';

  return (
    <ContentPageLayout
      maxWidth="narrow"
      header={<UpdatesHero all={all} />}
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
            {byWeek && <WeekNumbers growth={formatWeekGrowth(stats[g.date], articles.get(g.date))} work={formatWeekStats(stats[g.date])} />}
            <ul className={`list-none p-0 m-0 ${byWeek ? 'space-y-12' : 'space-y-6'}`}>
              {g.entries.map((e) => <Entry key={e.id} e={e} showDate={byWeek} large={byWeek} />)}
            </ul>
          </section>
        ))}
        {earlier.length > 0 && (
          <section aria-labelledby="earlier-weeks" className="mb-10">
            <h2 id="earlier-weeks" className="font-sans text-lg font-semibold text-primary mb-6">Earlier, week by week</h2>
            {earlier.map((m) => (
              <div key={m.month} className="mb-8">
                <h3 className="font-sans text-sm font-semibold uppercase tracking-wide text-muted mb-3">
                  <time dateTime={m.month}>{formatUpdateMonth(m.month)}</time>
                </h3>
                <ul className="list-none p-0 m-0 space-y-4">
                  {m.weeks.map((w) => (
                    <li key={w.monday}>
                      <span className="block text-sm font-semibold text-primary">Week of <time dateTime={w.monday}>{formatUpdateShort(w.monday)}</time></span>
                      <WeekNumbers growth={formatWeekGrowth(w.stats, articles.get(w.monday))} work={formatWeekStats(w.stats)} inline />
                      {w.entries.length > 0 && (
                        <ul className="list-none p-0 mt-1.5 mb-0 space-y-1.5">
                          {w.entries.map((e) => (
                            <li key={e.id} id={e.id} className="flex gap-3 items-baseline scroll-mt-24">
                              <time dateTime={e.date} className="shrink-0 w-24 text-sm text-muted tabular-nums">{formatUpdateShort(e.date)}</time>
                              <Link href={updatePath(e)} className="text-primary hover:text-accent-rust hover:underline">{e.title}</Link>
                            </li>
                          ))}
                        </ul>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </section>
        )}
        {shown.length === 0 && <p className="text-secondary">Nothing on this topic yet.</p>}
      </div>

      <p className="border-t border-light pt-6 text-sm text-secondary leading-relaxed">
        {byWeek ? (
          <>
            These are the larger additions. <Link href="/updates/all" className={LINK}>All updates</Link> also lists smaller changes and fixes, and can be filtered by topic.
            Under each week, the first line is what the library gained: from November 2026, how many more books can be
            read in English at the week&rsquo;s end (this count was not kept before then); books added that are open to
            read today (with the running total); new collections and new articles. The second counts the work: commits to the site&rsquo;s
            code, and the Claude Code sessions, typed prompts and hours that steered them (hours are the time between
            prompts, up to 20 minutes each).
            Sessions, prompts and hours were kept only from May 2026; since autumn 2026 each commit is one finished
            change, where earlier ones were smaller steps.{' '}
          </>
        ) : (
          <>
            This lists every change to the site since {formatUpdateLong(FULL_LOG_SINCE)}
            {since && since !== formatUpdateLong(FULL_LOG_SINCE) && <>, and the larger additions back to {since}</>}.{' '}
          </>
        )}
        New books are not listed here: see{' '}
        <Link href="/new-in-english" className={LINK}>new in English, week by week</Link>.
        Something missing or broken? Use “Give feedback” at the foot of this page.
      </p>
    </ContentPageLayout>
  );
}
