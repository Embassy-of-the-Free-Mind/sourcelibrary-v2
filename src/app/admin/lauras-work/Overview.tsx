import type { WorkItem, WorkOverview, WorkPr } from '@/lib/work-record';
import { workItemId } from './item-id';

const HEADING = 'font-sans !font-semibold tracking-tight text-stone-950';
const LINK = 'text-stone-900 underline underline-offset-2 decoration-stone-400 hover:decoration-stone-900';

/**
 * The top of /admin/lauras-works-work: the big redesigns as cards, then every other finished entry as a link.
 * Each card borrows its screenshot and page link from the entry it names, so the overview holds no
 * content of its own beyond a title and one line.
 */
export function Overview({ overview, items, prs }: { overview: WorkOverview; items: WorkItem[]; prs: WorkPr[] }) {
  const byTitle = new Map(items.map((i) => [i.title, i]));
  const stats = [
    { n: items.filter((i) => i.status === 'live').length, label: 'pieces of work finished and live' },
    { n: prs.filter((p) => p.state === 'merged').length, label: 'pull requests merged' },
    { n: items.filter((i) => i.status === 'waiting').length, label: 'not finished yet' },
  ];
  const smaller = overview.smaller.filter((t) => byTitle.has(t));

  return (
    <div className="grid gap-12 min-w-0">
      <dl className="flex flex-wrap gap-x-12 gap-y-4">
        {stats.map((s) => (
          <div key={s.label} className="grid">
            <dt className="order-2 text-base text-stone-600">{s.label}</dt>
            <dd className={`${HEADING} order-1 text-5xl tabular-nums`}>{s.n}</dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-5 min-w-0">
        <h3 className={`${HEADING} text-2xl`}>The big redesigns</h3>
        <ul className="grid gap-x-6 gap-y-10 sm:grid-cols-2 lg:grid-cols-3 min-w-0">
          {overview.big.map((card) => {
            const item = byTitle.get(card.item);
            if (!item) return null;
            return (
              <li key={card.title} className="grid gap-3 content-start min-w-0">
                <a href={`#${workItemId(item.title)}`} className="block">
                  {item.image ? (
                    // eslint-disable-next-line @next/next/no-img-element -- a data URI from the record, nothing to optimise
                    <img src={item.image} alt="" loading="lazy" className="w-full aspect-[16/10] object-cover object-top rounded border border-stone-300" />
                  ) : (
                    <div className="w-full aspect-[16/10] rounded border border-stone-300 bg-stone-100" />
                  )}
                </a>
                <div className="grid gap-1.5">
                  <h4 className={`${HEADING} text-xl`}>
                    <a href={`#${workItemId(item.title)}`} className="hover:underline underline-offset-2">{card.title}</a>
                  </h4>
                  <p className="text-base text-stone-800 leading-relaxed">{card.line}</p>
                  <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
                    {item.href ? <a href={item.href} className={`${LINK} font-semibold`}>Open page</a> : null}
                    <a href={`#${workItemId(item.title)}`} className={LINK}>Details</a>
                    {card.also?.filter((t) => byTitle.has(t)).map((t) => (
                      <a key={t} href={`#${workItemId(t)}`} className={LINK}>{t}</a>
                    ))}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      </div>

      {smaller.length ? (
        <div className="grid gap-4 min-w-0">
          <h3 className={`${HEADING} text-2xl`}>Plus smaller things across the site</h3>
          <ul className="flex flex-wrap gap-2">
            {smaller.map((t) => (
              <li key={t}>
                <a href={`#${workItemId(t)}`} className="inline-block rounded border border-stone-300 bg-white px-3 py-1.5 text-base text-stone-900 hover:border-stone-900">
                  {t}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
