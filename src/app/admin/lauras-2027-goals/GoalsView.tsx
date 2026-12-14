import type { Goal, GoalsDoc, GoalsList } from '@/lib/goals-doc';

const HEADING = 'font-sans !font-semibold tracking-tight text-stone-950';
const LABEL = 'font-sans !text-sm !font-semibold text-stone-500 mb-3';

function Arrow({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 28 14" aria-hidden className={`w-7 h-3.5 stroke-stone-900 fill-none ${className}`} strokeWidth={2}>
      <path d="M0 7h26M20 1l6 6-6 6" />
    </svg>
  );
}

function Bullets({ items }: { items: string[] }) {
  return (
    <ul className="mt-3 grid gap-1 list-disc pl-5 text-base text-stone-900 marker:text-stone-900">
      {items.map((i) => <li key={i}>{i}</li>)}
    </ul>
  );
}

function Column({ list }: { list: GoalsList }) {
  return (
    <div className="border-t-2 border-stone-900 pt-4 min-w-0">
      <h4 className={`${HEADING} text-xl`}>{list.title}</h4>
      {list.line ? <p className="mt-1.5 text-base text-stone-600 leading-relaxed">{list.line}</p> : null}
      <Bullets items={list.items} />
    </div>
  );
}

function GoalSection({ goal, n }: { goal: Goal; n: number }) {
  return (
    <section id={`goal-${n}`} className="grid md:grid-cols-[7rem_minmax(0,1fr)] gap-x-8 gap-y-3 scroll-mt-6">
      <div className={`${HEADING} text-7xl md:text-8xl leading-none`}>{n}</div>
      <div className="min-w-0 grid gap-10">
        <div>
          <h2 className={`${HEADING} text-3xl md:text-4xl`}>{goal.title}</h2>
          <p className="mt-3 text-xl text-stone-900 max-w-3xl leading-relaxed">{goal.aim}</p>
          {goal.outcomes?.length ? (
            <div className="mt-5 flex flex-wrap gap-2">
              {goal.outcomes.map((o) => (
                <span key={o} className="border border-stone-900 px-3 py-1.5 text-sm font-medium text-stone-900">{o}</span>
              ))}
            </div>
          ) : null}
        </div>

        {goal.steps?.length ? (
          <div>
            <h3 className={LABEL}>How we get there</h3>
            <ol className="grid md:grid-flow-col md:auto-cols-fr gap-3">
              {goal.steps.map((s, i) => (
                <li key={s.title} className="relative bg-stone-100 p-5">
                  <div className="text-sm text-stone-500">{['First', 'Then', 'Finally'][i] ?? `Step ${i + 1}`}</div>
                  <div className={`${HEADING} text-lg mt-1`}>{s.title}</div>
                  <p className="mt-1.5 text-base text-stone-600 leading-relaxed">{s.line}</p>
                </li>
              ))}
            </ol>
          </div>
        ) : null}

        {goal.special ? (
          <div>
            <h3 className={LABEL}>{goal.special.heading}</h3>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-px p-px">
              {goal.special.pages.map((p) => (
                <div key={p} className={`px-4 py-4 shadow-[0_0_0_1px_#d6d3d1] ${HEADING} text-base`}>{p}</div>
              ))}
            </div>
            {goal.special.note ? <p className="mt-4 text-base text-stone-600 max-w-3xl leading-relaxed">{goal.special.note}</p> : null}
          </div>
        ) : null}

        {goal.allPages?.length ? (
          <details className="border-y border-stone-300 group">
            <summary className={`flex justify-between cursor-pointer list-none py-3.5 ${HEADING} text-base`}>
              All pages not revamped yet ({goal.allPages.length})
              <span className="font-normal text-xl leading-none group-open:hidden">+</span>
              <span className="font-normal text-xl leading-none hidden group-open:inline">&minus;</span>
            </summary>
            <ul className="columns-1 sm:columns-2 lg:columns-3 gap-8 list-disc pl-5 pb-4 text-base text-stone-900">
              {goal.allPages.map((p) => <li key={p} className="mb-1.5 break-inside-avoid">{p}</li>)}
            </ul>
          </details>
        ) : null}

        {goal.strands?.length ? (
          <div>
            <h3 className={LABEL}>Three ways in</h3>
            <div className="grid lg:grid-cols-3 gap-6">{goal.strands.map((s) => <Column key={s.title} list={s} />)}</div>
          </div>
        ) : null}

        {goal.flow ? (
          <div>
            <h3 className={LABEL}>From the library to the world</h3>
            <div className="grid md:grid-cols-[1fr_auto_1fr_auto_1fr] items-stretch gap-3">
              <div className="border border-stone-300 p-5">
                <div className="text-sm text-stone-500">What we tell</div>
                <div className={`${HEADING} text-lg mt-1`}>News and stories</div>
                <Bullets items={goal.flow.tell} />
              </div>
              <div className="flex items-center justify-center"><Arrow className="rotate-90 md:rotate-0" /></div>
              <div className="bg-stone-900 text-white p-5">
                <div className="text-sm text-stone-300">How</div>
                <div className="font-sans font-semibold tracking-tight text-lg mt-1">Semi-automated</div>
                <p className="mt-2 text-base text-stone-300 leading-relaxed">{goal.flow.how}</p>
              </div>
              <div className="flex items-center justify-center"><Arrow className="rotate-90 md:rotate-0" /></div>
              <div className="border border-stone-300 p-5">
                <div className="text-sm text-stone-500">Where</div>
                <div className={`${HEADING} text-lg mt-1`}>Out in the world</div>
                <Bullets items={goal.flow.where} />
              </div>
            </div>
          </div>
        ) : null}

        {goal.tools?.length ? (
          <div>
            <h3 className={LABEL}>Two tools to make it easy</h3>
            <div className="grid md:grid-cols-2 gap-6">{goal.tools.map((t) => <Column key={t.title} list={t} />)}</div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function GoalsView({ doc }: { doc: GoalsDoc }) {
  return (
    <main className="bg-white min-h-screen">
      <div className="max-w-6xl mx-auto px-4 py-12 grid gap-24">
        <header>
          <h1 className={`${HEADING} text-5xl md:text-6xl`}>{doc.title}</h1>
          <p className="mt-3 text-xl text-stone-600">{doc.lede}</p>
          <nav aria-label="The goals" className="mt-10 grid md:grid-cols-3 border-t-2 border-stone-900">
            {doc.goals.map((g, i) => (
              <a key={g.title} href={`#goal-${i + 1}`} className="group block py-5 md:pr-5 md:[&:not(:first-child)]:pl-5 md:[&:not(:first-child)]:border-l border-stone-300 max-md:[&:not(:first-child)]:border-t">
                <div className={`${HEADING} text-5xl leading-none`}>{i + 1}</div>
                <div className={`${HEADING} text-xl mt-3 group-hover:underline underline-offset-4`}>{g.title}</div>
                <div className="mt-1 text-base text-stone-600">{g.short}</div>
              </a>
            ))}
          </nav>
        </header>
        {doc.goals.map((g, i) => <GoalSection key={g.title} goal={g} n={i + 1} />)}
        {doc.footer ? <footer className="border-t border-stone-300 pt-5 text-sm text-stone-500">{doc.footer}</footer> : null}
      </div>
    </main>
  );
}
