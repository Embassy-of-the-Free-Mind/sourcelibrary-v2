import type { Metadata } from 'next';
import Link from 'next/link';
import { CELL, JUDGE, LEFT_OUT, ROUTES, RULE, STATS, TABLE, breakEvenUsd, priceUsd, totalUsd } from './example';
import { BORROWED, NOT_VERIFIED, SEARCH, SOURCES } from './sources';
import { CellMap, JudgeInstrument, PairingSchematic, Pipeline, PriceHarmBars, SeverityLadder, WeightLine } from './diagrams';

/**
 * /admin/router/method — how the router trades price against error severity, explained on one real cell, with the
 * prior work checked (#1384). Static prose and inline SVG; every number comes from example.ts, which
 * tests/unit/router-method-example.test.ts pins to the committed router table and rules.json. No data fetch, so no
 * fallback can freeze. Gate: the admin layout's requireAdmin(); noindex. Linked from /admin/router.
 */
export const metadata: Metadata = {
  title: 'How the router decides',
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
};

const REPO = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v3';
const LINK = 'text-accent-rust hover:underline';
const H2 = 'text-lg font-semibold text-primary mt-10 mb-3 scroll-mt-4';
const P = 'text-[15px] leading-relaxed text-secondary mb-3';
const file = (path: string) => `${REPO}/blob/main/${path}`;

function F({ path, label }: { path: string; label?: string }) {
  return <a className={`${LINK} font-mono text-[13px] break-all`} href={file(path)}>{label ?? path.split('/').pop()}</a>;
}

function Cite({ k }: { k: string }) {
  const s = SOURCES[k];
  return <a className={LINK} href={s.href} title={s.title}>{s.cite}</a>;
}

const n2 = (v: number) => v.toFixed(2);
const pero = ROUTES.find((r) => r.id === 'pero>agy-flash-low')!;
const read = ROUTES.find((r) => r.id === 'agy-flash-low-read')!;
const breakEven = (breakEvenUsd(pero, read) ?? 0).toFixed(4);
const gapCents = (Math.abs(totalUsd(pero, RULE.misleadsUsd) - totalUsd(read, RULE.misleadsUsd)) * 100).toFixed(2);
const pages = CELL.pagesWaiting.toLocaleString('en-US');
const sens = Math.round(JUDGE.print.sensitivity * 100);

const ANSWERS: { q: string; a: string }[] = [
  { q: 'What do we minimise?', a: `For each kind of page: the price of reading it plus the harm of its errors, each error counted by how badly it would mislead a reader. Invented text is not priced; a route that produces it is out.` },
  { q: 'How do we measure it?', a: 'An AI judge reads the text against the page image and tags each error with a severity. The judge is itself checked against human transcriptions and planted errors, and where a typed edition exists, measured character error decides instead.' },
  { q: 'How do we decide?', a: 'Candidates are compared on the same pages of the same books wherever we can. Among the routes that clear two gates, the one with the lowest price plus harm wins, but only if it still wins when the price of an error is ten times lower or higher.' },
  { q: 'How do we know it still holds?', a: 'A switch is confirmed on fresh books before it ships, and production keeps judging a sample of what it serves. A random share of pages going to a challenger is planned, not yet built.' },
  { q: 'What is ours?', a: 'None of the parts. Severity weights, zero tolerance for critical defects, expected-cost decisions, judge correction and best-arm testing are all standard. The combination, run per kind of page across a hundred-odd kinds, is what we did not find elsewhere.' },
];

const GLOSSARY: [string, string][] = [
  ['Cell', 'One kind of page: language, the text we already hold, and print or manuscript. The router decides per cell.'],
  ['Route', 'One way to produce the text: an engine, alone or correcting a draft, with its prompt and pages per call.'],
  ['agy', 'Gemini 3.8 Flash on the subscription command line; the default route.'],
  ['Opus', 'Claude Opus, the strongest and scarcest route, and the judge.'],
  ['Draft', 'A first read, by a GPU engine (PERO, Paddle, Yigdzin…) or the text already stored, which another route corrects.'],
  ['Severity', 'How badly an error would mislead a reader who quotes the page: cosmetic, misleads, wrong text.'],
  ['Cosmetic', 'The words a reader would quote are right: spelling, long s, punctuation. Weight 0.'],
  ['Misleads', 'A wrong word or sense a reader can recover from context. Weight 1.'],
  ['Wrong text', 'A name, number or meaning changed, or a line lost. Weight 3.'],
  ['Floor', 'An error class that is never traded for price: invented text, another leaf’s text and their kin.'],
  ['Per 1,000 words', 'Errors counted against the length of the text, so long and short pages compare.'],
  ['Bar', 'The route a candidate must not be worse than: the live route when it is rated, else the best rated route.'],
  ['Rated', 'A route with judged pages from at least 10 books that is not blocked by the floor.'],
  ['Gate', 'A pass-or-fail test before price is compared: wrong text near the bar, acceptance near the live route.'],
  ['Acceptance', 'The judge says the page is a faithful transcription. Used only as a floor here.'],
  ['Re-check', 'A fresh read of a sample of the judge’s own tags, to learn how many hold up; the counts are scaled down by it.'],
  ['Sensitivity', 'Of pages with a real error, the share the judge flags.'],
  ['Specificity', 'Of clean pages, the share the judge passes.'],
  ['Self-preference', 'A judge rating text from its own model family higher than it deserves.'],
  ['Typed edition', 'A human-keyed text of the same work, against which character error can be measured directly.'],
  ['Paired', 'Every route read on the same pages of the same books.'],
  ['ICC', 'The share of variation that sits between books rather than between pages (0.38 here).'],
  ['HOLD', 'The evidence does not settle the cell; nothing switches.'],
  ['Confirmation run', 'The winner read again on books it has not seen, before its row ships (V4).'],
  ['Winner’s curse', 'The best-looking of several close options is usually lucky; its next result is worse.'],
  ['n, date', 'How many books and pages a number rests on, and when it was measured. Every number travels with both.'],
];

const RULES_FILE = 'scripts/eval/estimator/router-table/rules.json';
const JUDGMENTS: { what: string; today: string; key: string }[] = [
  { what: 'The price of one misleading error', today: `$${RULE.misleadsUsd}`, key: 'decision_rule.misleads_usd' },
  { what: 'The range a pick must survive', today: `$${RULE.misleadsUsdRange[0]} to $${RULE.misleadsUsdRange[1]}`, key: 'decision_rule.misleads_usd_sensitivity' },
  { what: 'How much worse wrong text is than a misleading error', today: `${RULE.wrongTextWeight} times`, key: 'decision_rule.wrong_text_weight' },
  { what: 'Which errors are floors, never priced', today: `invented text, wrong-script invention, another leaf’s text, a duplicate scan, reversed pages, panes from different reads (${RULE.hardFloor.classes.filter((c) => c !== 'invented').join(', ')})`, key: 'hard_floor.classes' },
  { what: 'How much floor error blocks a route', today: `probably above ${RULE.hardFloor.rate * 100}% of pages (${RULE.hardFloor.p * 100}% sure)`, key: 'hard_floor.rate, hard_floor.p' },
  { what: 'How much more wrong text than the bar is allowed', today: `${RULE.wrongTextDeltaPer1k} per 1,000 words`, key: 'decision_rule.wrong_text_delta_per_1k' },
  { what: 'Opus on print is a bar, not a candidate; an untested cell gets agy', today: 'in force', key: 'decision_rule, menu' },
];

export default function RouterMethodPage() {
  return (
    <main className="px-4 py-5 sm:px-6 max-w-3xl mx-auto">
      <nav className="text-xs mb-3"><Link href="/admin/router" className={LINK}>← Router</Link></nav>
      <h1 className="text-2xl font-semibold text-primary mb-2">How the router decides</h1>
      <p className="text-[17px] leading-relaxed text-secondary mb-4">
        For each kind of page we choose the cheapest way to read and translate it whose errors we can live with, weighing
        each error by how badly it would mislead a reader. This page explains how, on one real case. It takes about
        twelve minutes.
      </p>

      <section className="rounded border border-stone-300 bg-white/60 p-4 mb-6">
        <h2 className="text-sm font-semibold text-primary mb-2">The method in five answers</h2>
        <dl className="grid gap-2">
          {ANSWERS.map((x) => (
            <div key={x.q}>
              <dt className="text-[15px] font-medium text-primary">{x.q}</dt>
              <dd className="text-[15px] leading-snug text-secondary">{x.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <nav className="text-sm text-secondary mb-2" aria-label="On this page">
        <a className={LINK} href="#case">One case</a> · <a className={LINK} href="#step1">1 One quantity</a> · <a className={LINK} href="#step2">2 A checked judge</a> ·{' '}
        <a className={LINK} href="#step3">3 Fair comparison</a> · <a className={LINK} href="#step4">4 Decide, confirm</a> · <a className={LINK} href="#step5">5 Keep testing</a> ·{' '}
        <a className={LINK} href="#step6">6 Report</a> · <a className={LINK} href="#map">The map</a> · <a className={LINK} href="#judgments">Derek’s settings</a> ·{' '}
        <a className={LINK} href="#borrowed">Borrowed and ours</a> · <a className={LINK} href="#weak">Weak points</a> · <a className={LINK} href="#glossary">Words</a>
      </nav>

      {/* ---- The case ---- */}
      <h2 id="case" className={H2}>One case: Latin print</h2>
      <p className={P}>
        The biggest single queue is {CELL.plain}: {pages} pages waiting
        in the newest committed router build (<F path={`scripts/eval/estimator/router-table/${TABLE}.json`} label={TABLE} />).
        Flash-Lite was our cheapest early reader, and its text has too many errors to keep. The question is what to replace it with.
      </p>
      <p className={P}>Three routes have judged pages from at least ten books, so the rule can compare them:</p>
      <div className="overflow-x-auto mb-3">
        <table className="w-full text-sm">
          <thead className="text-left text-muted">
            <tr>
              <th className="py-1 pr-3 font-medium">route</th>
              <th className="py-1 pr-3 font-medium text-right">price a page</th>
              <th className="py-1 pr-3 font-medium text-right">misleads / wrong text per 1,000 words</th>
              <th className="py-1 font-medium text-right">books, pages</th>
            </tr>
          </thead>
          <tbody className="align-top text-secondary">
            {ROUTES.map((r) => (
              <tr key={r.id} className="border-t border-stone-200">
                <td className="py-1.5 pr-3">{r.plain}<div className="text-xs text-muted">{r.note}</div></td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{r.calls === 0 ? '$0' : `${(priceUsd(r) * 100).toFixed(2)}¢`}<div className="text-xs text-muted">{r.calls ? `${r.calls} agy calls` : 'already stored'}</div></td>
                <td className="py-1.5 pr-3 text-right tabular-nums">{n2(r.misleadsPer1k)} / {n2(r.wrongTextPer1k)}</td>
                <td className="py-1.5 text-right tabular-nums">{r.books}, {r.pages}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={P}>
        Keeping the stored text costs nothing, but its wrong-text rate is far above the bar, so it fails a gate before price
        is looked at. The two others are close on everything. Priced at today&apos;s ${RULE.misleadsUsd} for a misleading error,
        they come out {gapCents}¢ a page apart, and most of each total is the harm of the errors, not the price of the route:
      </p>
      <PriceHarmBars />
      <p className={P}>
        Which of the two wins depends on the price we put on an error. Below ${breakEven} for a misleading error the cheaper route
        wins; above it the cleaner one does. The rule checks the pick at ${RULE.misleadsUsdRange[0]} and ${RULE.misleadsUsdRange[1]} as well,
        and because the answer changes inside that range, the rule on its own says HOLD: the evidence does not settle the cell.
      </p>
      <WeightLine />
      <p className={P}><strong className="text-primary">What would change the pick, besides the price of an error:</strong></p>
      <ul className="list-disc pl-5 text-[15px] leading-relaxed text-secondary mb-3 grid gap-1">
        <li>
          A GPU draft corrected by agy has the lowest agy error rates in the cell ({n2(LEFT_OUT.gpuAgy.misleadsPer1k)} misleading and {n2(LEFT_OUT.gpuAgy.wrongTextPer1k)} wrong-text
          errors per 1,000 words), but on {LEFT_OUT.gpuAgy.books} books, one short of the ten the rule requires. One more book of evidence brings it into the comparison.
        </li>
        <li>
          An Opus correction scored no misleading or wrong-text errors on {LEFT_OUT.opus.books} books. On print, Opus is the bar, not a candidate,
          while any agy route clears the floor: it is the scarcest route we have.
        </li>
        <li>
          The re-read&apos;s rate is carried from an earlier inventory (2026-10-30, one page from each of {read.books} books), not read on the same
          pages as the PERO route. A paired run on the same pages could move either number.
        </li>
      </ul>
      <p className={P}>
        <strong className="text-primary">What happened.</strong> On 2026-11-03 Derek took a fourth option on a confirmation run: agy re-reading four
        pages per call ({LEFT_OUT.read4.calls} agy calls a page), which had {LEFT_OUT.read4.k} of {LEFT_OUT.read4.n} pages accepted against 9 of 30 for the
        stored text (PR #8000). That route is not yet rated in errors per 1,000 words. The decision and its reasons are in <F path="scripts/eval/estimator/router-table/current.json" />.
        This is the method working as intended: the rule said the evidence was not enough, and a person decided with that in view.
      </p>

      {/* ---- Step 1 ---- */}
      <h2 id="step1" className={H2}>1. One quantity per kind of page</h2>
      <p className={P}>
        Each route gets one number for each kind of page: <strong className="text-primary">price per page + ${RULE.misleadsUsd} × (misleading errors + {RULE.wrongTextWeight} × wrong-text errors) per page</strong>.
        Cosmetic errors count zero, because a reader quoting the page gets the right words. The lowest number wins.
      </p>
      <SeverityLadder />
      <p className={P}>
        Two kinds of error are never priced: text that is not on the leaf (invented, recited from memory) and text from another
        leaf. If such pages are probably above {RULE.hardFloor.rate * 100}% for a route (90% sure), the route is out, however cheap.
        This is what quality control calls a critical defect: one is enough to reject.
      </p>
      <p className={P}>
        Before price is compared, a route must pass two gates. Its wrong-text rate may be no more than {RULE.wrongTextDeltaPer1k} per 1,000 words
        above the bar. And its share of accepted pages may not fall more than {RULE.acceptFloorPoints} points below the live route&apos;s.
      </p>

      {/* ---- Step 2 ---- */}
      <h2 id="step2" className={H2}>2. Measure with an instrument that has itself been checked</h2>
      <p className={P}>
        The errors are counted by Opus reading each text against the page image. A judge is an instrument, and an instrument has
        its own error, so it is measured too.
      </p>
      <JudgeInstrument />
      <ul className="list-disc pl-5 text-[15px] leading-relaxed text-secondary mb-3 grid gap-1">
        <li>
          <strong className="text-primary">Its tags are re-checked.</strong> A fresh call re-read 80 tagged errors with only the quote and the leaf:{' '}
          {JUDGE.recheckWrongText[0]} of {JUDGE.recheckWrongText[1]} wrong-text tags and {JUDGE.recheckMisleads[0]} of {JUDGE.recheckMisleads[1]} misleading
          tags held up, so the counts are scaled by {RULE.recheck.wrongText} and {RULE.recheck.misleads}. Severity is not exact either: {JUDGE.recheckMisleadsCalledWrong[0]} of
          the {JUDGE.recheckMisleadsCalledWrong[1]} misleading tags were called wrong text on the re-read.
        </li>
        <li>
          <strong className="text-primary">Planted errors must come back.</strong> In Latin, German and French the judge quoted {JUDGE.plantedLatinGermanFrench[0]} of {JUDGE.plantedLatinGermanFrench[1]} planted
          errors; in Tibetan {JUDGE.plantedTibetan[0]} of {JUDGE.plantedTibetan[1]}, half of them only as cosmetic.
        </li>
        <li>
          <strong className="text-primary">Where a typed edition exists, the judge steps aside.</strong> Character error against the edition decides the cell. A route
          passes when it is within {RULE.typedEdition.margin * 100} points of character error of the best reading of the same pages, on at least {RULE.typedEdition.minPages} matched pages, and invents no line.
        </li>
        <li>
          <strong className="text-primary">Its self-preference limits what Opus can win.</strong> On manuscripts the judge favours Opus-written text, so an Opus route there
          cannot win on this judge alone; a second, non-Claude judge is recorded beside it.
        </li>
        <li>
          <strong className="text-primary">Next:</strong> test sets built from errors already found, scored mostly without a judge (#1382), and correcting rates
          with the judge&apos;s measured error (prediction-powered inference, planned).
        </li>
      </ul>

      {/* ---- Step 3 ---- */}
      <h2 id="step3" className={H2}>3. Compare fairly: the same pages, and the book as the unit</h2>
      <p className={P}>
        Books differ far more than engines do: a clean nineteenth-century octavo and a worn incunable are different tasks. If two routes
        read different books, the comparison mostly measures the books. So every candidate reads the same pages of the same books.
      </p>
      <PairingSchematic />
      <p className={P}>
        For the same reason the count that matters is books, not pages. Twenty-five pages of one book are one book&apos;s worth of
        evidence, and a route needs judged pages from at least {RULE.minBooks} books before it is rated.
      </p>

      {/* ---- Step 4 ---- */}
      <h2 id="step4" className={H2}>4. Decide with a rule whose error rate is known, then confirm</h2>
      <p className={P}>
        When several routes are close, the one that looks best is often the luckiest. We checked how often the rule would switch
        to a route that is not really better, by simulating it at each cell&apos;s real number of pages ({STATS.v3.date}). In {STATS.v3.over} of
        the {STATS.v3.of} cells it could be tested on, that chance was {STATS.v3.low}–{STATS.v3.high}%, above the 5% we set.
      </p>
      <p className={P}>
        So a rule pick does not ship on its own there. A switch is first confirmed: the winner reads fresh books it has not seen, and must
        stay within the margin. The plan is to replace hand-chosen tests with best-arm testing, which spends each new judged page
        on the likely winner and its closest rival, and stops when the pick is probably right.
      </p>

      {/* ---- Step 5 ---- */}
      <h2 id="step5" className={H2}>5. Screen new engines small, then let production keep testing</h2>
      <p className={P}>
        A new engine or prompt is screened on a few dozen shared pages (#1380 is doing this for Haiku and Sonnet). One that
        survives enters a paired test, then the confirmation run. After it ships, the nightly judge keeps sampling what is served.
        The planned last step (#1381) sends a small random share of each new book&apos;s pages to a challenger as well, so a model update
        is caught without anyone writing a brief.
      </p>
      <Pipeline />
      <p className={P}>
        We decide per kind of page rather than per page, as commercial model routers do, because a single page carries too weak a
        signal of its own quality to route on (AUC {STATS.perPageAuc}, where 0.5 is a coin toss).
      </p>

      {/* ---- Step 6 ---- */}
      <h2 id="step6" className={H2}>6. Report the whole distribution, with n and date</h2>
      <p className={P}>
        To readers and partners we never publish one pass-or-fail share. A share is one point on a curve whose position depends on
        where the line is drawn: the same 800 verdicts gave 57% of books passing, 93% bad at a letter-perfect bar, and about half the
        pages clean at a &ldquo;would a reader be misled&rdquo; bar. We give the errors by severity, per 1,000 words, with the number of
        books, the date, and what the judge both misses and over-flags (<F path=".claude/docs/quality-statements.md" />).
      </p>

      {/* ---- Map ---- */}
      <h2 id="map" className={H2}>Where it stands: the map of cells</h2>
      <CellMap />
      <p className={P}>
        Most pages sit in cells decided by evidence or by a person on evidence, and a third sit in cells on hold. Most cells are
        small and untested; they get agy by default, never the old route, until someone measures them.
      </p>

      {/* ---- Judgments ---- */}
      <h2 id="judgments" className={H2}>The judgments only Derek sets</h2>
      <p className={P}>
        Statistics can measure error rates. It cannot say what an error is worth. These are choices, and each lives in one file.
      </p>
      <dl className="grid gap-2 mb-3">
        {JUDGMENTS.map((j) => (
          <div key={j.what} className="border-t border-stone-200 pt-2">
            <dt className="text-[15px] font-medium text-primary">{j.what}</dt>
            <dd className="text-[15px] text-secondary">{j.today}</dd>
            <dd className="text-xs text-muted break-all"><F path={RULES_FILE} /> <code>{j.key}</code></dd>
          </div>
        ))}
      </dl>
      <p className={P}>
        A useful way to think about the first number: at ${RULE.misleadsUsd}, one misleading error costs about {Math.round(RULE.misleadsUsd / priceUsd(read))} times what agy charges to read a
        whole page ({(priceUsd(read) * 100).toFixed(2)}¢ at the default plan fee). Raising it favours cleaner, dearer routes; lowering it favours
        cheaper ones. In the Latin case the pick turns at ${breakEven}.
      </p>

      {/* ---- Borrowed ---- */}
      <h2 id="borrowed" className={H2}>Borrowed and ours</h2>
      <p className={P}>For each step, the field that already studies it, what we take, and where our problem differs. Every source was opened before it was listed.</p>
      <div className="grid gap-3 mb-4">
        {BORROWED.map((r) => (
          <div key={r.step} className="rounded border border-stone-200 p-3">
            <div className="text-[15px] font-medium text-primary">{r.step}</div>
            <div className="text-xs text-muted mb-1">{r.field}</div>
            <p className="text-sm text-secondary mb-1"><span className="font-medium text-primary">Borrowed:</span> {r.take}</p>
            <p className="text-sm text-secondary mb-1"><span className="font-medium text-primary">Ours, or different:</span> {r.ours}</p>
            <p className="text-xs text-muted leading-relaxed">
              {r.refs.map((k, i) => <span key={k}>{i > 0 ? '; ' : ''}<Cite k={k} /></span>)}
            </p>
          </div>
        ))}
      </div>

      <h3 className="text-[15px] font-semibold text-primary mt-6 mb-2">Is this new, or is there good prior work?</h3>
      <p className={P}>
        There is good prior work for every part, and we use it. Weighting errors by severity per 1,000 words is how professional
        translation is scored (<Cite k="lommel2013" />; <Cite k="freitag2021" />). Rejecting on a single critical defect is ordinary
        acceptance sampling (<Cite k="minitabC0" />). Choosing by expected cost, with a dollar price on each mistake, is standard
        decision theory and has been applied to choosing language models (<Cite k="elkan2001" />; <Cite k="zellinger2025" />). Correcting a
        judge with its measured miss and false-alarm rates goes back to screening tests in epidemiology (<Cite k="rogan1978" />) and now
        has versions for model judges (<Cite k="lee2025" />; <Cite k="ppi2023" />). Model judges preferring their own text is documented
        (<Cite k="wataoka2024" />; <Cite k="panickssery2024" />). Testing the likely winner against its rival, pruning with cheap rounds and
        routing between cheap and dear models are active fields (<Cite k="russo2016" />; <Cite k="karnin2013" />; <Cite k="frugal2023" />).
      </p>
      <p className={P}>
        What is a recombination: all of these in one loop, decided per kind of page across a hundred-odd kinds, with subscription
        quota priced as dollars and harm defined as what a reader of the English would get wrong. What we did not find elsewhere: a
        library or digitisation programme that chooses its reading and translation engines per kind of page by an explicit price-plus-severity
        rule with floors; and a rule that lets a judge&apos;s measured self-preference decide whether its own model family may win. Model
        routers decide per query; MQM scores one translation, not a choice among routes; library OCR guidance measures accuracy but does
        not price it.
      </p>
      <p className={P}>
        How hard we looked: {SEARCH.queries} recorded searches and look-ups, {SEARCH.sourcesOpened} sources opened, {SEARCH.dates}. That is a
        careful check, not a systematic review. Library digitisation standards are the thinnest part: the ISO, Metamorfoze and
        IMPACT documents could not be opened, so something closer to our method may exist there.
      </p>
      <details className="mb-3">
        <summary className="text-sm text-secondary cursor-pointer">Looked for but not opened, so not cited ({NOT_VERIFIED.length})</summary>
        <ul className="list-disc pl-5 text-sm text-secondary mt-2 grid gap-1">{NOT_VERIFIED.map((x) => <li key={x}>{x}</li>)}</ul>
      </details>
      <details className="mb-3">
        <summary className="text-sm text-secondary cursor-pointer">Every source, with what it shows ({Object.keys(SOURCES).length})</summary>
        <ul className="text-sm text-secondary mt-2 grid gap-2">
          {Object.values(SOURCES).map((s) => (
            <li key={s.id}>
              <a className={LINK} href={s.href}>{s.title}</a>. <span className="text-muted">{s.cite}.</span> {s.shows}
            </li>
          ))}
        </ul>
      </details>

      {/* ---- Weak points ---- */}
      <h2 id="weak" className={H2}>What is still weak</h2>
      <ul className="list-disc pl-5 text-[15px] leading-relaxed text-secondary mb-3 grid gap-1">
        <li>The price of a misleading error is a choice nobody has measured, and in the largest cell the pick turns on it.</li>
        <li>Our weights (0, 1, 3) are lighter than the translation industry&apos;s (0, 1, 5, 25). Neither has been tested against what readers lose.</li>
        <li>Not every rate is paired yet: some are carried from earlier inventories on other pages.</li>
        <li>The rule&apos;s chance of a wrong switch is known, and in most cells it is too high; confirmation runs are what make a switch safe.</li>
        <li>In one calibration the judge turned down only 38% (18–61%) of real machine reads that had errors. The {sens}% above comes from a different set; the two are not yet reconciled.</li>
        <li>Prices use the default plan fee in <F path="scripts/eval/estimator/router-table/rules.json" />; real fees are kept out of the repository.</li>
        <li>Correcting rates with the judge&apos;s error, best-arm testing and production challengers are planned, not running.</li>
      </ul>

      {/* ---- Glossary ---- */}
      <h2 id="glossary" className={H2}>Words used here</h2>
      <dl className="grid gap-1.5 text-[15px] mb-6">
        {GLOSSARY.map(([t, d]) => (
          <div key={t}><dt className="inline font-medium text-primary">{t}. </dt><dd className="inline text-secondary">{d}</dd></div>
        ))}
      </dl>

      <p className="text-xs text-muted border-t border-stone-200 pt-3">
        Sources of the numbers: the router build <F path={`scripts/eval/estimator/router-table/${TABLE}.json`} label={TABLE} />, <F path="scripts/eval/estimator/router-table/rules.json" />,{' '}
        <F path="scripts/eval/estimator/router-table/current.json" />, <F path=".claude/docs/router-optimization-paper.md" /> and <F path=".claude/docs/eval-design.md" /> §10.3.
        Written for #1384, 2026-11-30.
      </p>
    </main>
  );
}
