import { Metadata } from 'next';
import { headers } from 'next/headers';
import { clientCountry } from '@/lib/client-ip';
import Link from 'next/link';
import SiteHeader from '@/components/layout/SiteHeader';
import PledgeForm from '@/components/donate/PledgeForm';
import { defaultRouteForCountry } from '@/lib/give-routes';
import { GIVE_CORPUS_STATS, GIVE_MONEY } from '@/lib/public-stats';

const usd = (n: number) => `$${n.toLocaleString('en-US')}`;

/**
 * Where the year-end banner sends a reader (Derek, 2026-11-20): a pledge, not a payment.
 * The reader names an amount and leaves a name and an email; Derek writes to them. /give
 * stays the give-now page and is linked from the form for anyone who would rather not wait.
 *
 * Layout and tokens are /give's, on purpose: the same two columns, the form beside the case
 * on a wide screen and straight after the headline on a phone.
 *
 * The case is the patron's one. Its history, checked 2026-11-20: Cosimo de' Medici gave
 * Ficino a house at Careggi and Greek manuscripts in 1462-63 and asked him to translate
 * them; Ficino put the Corpus Hermeticum into Latin first (1463) and then all of Plato,
 * printed in 1484 as the first complete Plato in Latin. Every cost is one /give states
 * (src/app/give/page.tsx); the book counts come from GIVE_CORPUS_STATS. The bar of what
 * has been spent and given (Derek, 2026-11-21) reads GIVE_MONEY, where each figure's
 * source is written down. The paragraph says the gap is what we are raising for and does
 * not say who covered it (Derek, same day); do not credit it to the Embassy or to any
 * organisation. The photograph is the vision letter's (public/vision/ficino.jpg), at his suggestion.
 *
 * NO DATA FETCHING, like /give: the only server work is reading the request country to
 * pick the currency the form opens in.
 *
 * No `openGraph` block, for the reason given in /give's file comment.
 */

export const metadata: Metadata = {
  title: 'Make a pledge | Source Library',
  description:
    'Pledge to the largest historical translation project in history. Name an amount; no payment is taken, and the director of Source Library writes to you about how to give it and what it will do.',
  alternates: { canonical: '/pledge' },
};

const link = 'text-accent-rust hover:text-accent-gold-dark underline underline-offset-2';

const DOES = [
  {
    title: 'About $5 translates a book',
    text: 'It pays for the book to be read by machine, re-read as better models arrive, and checked.',
  },
  {
    title: 'From $275 you adopt a book',
    text: 'One of the Embassy of the Free Mind’s unscanned books is scanned, translated and named for you.',
  },
  {
    title: '$30,000 a year starts the scholars’ fund',
    text: 'A specialist who reads the original language takes a field, checks the translations and corrects them.',
  },
];

export default async function PledgePage() {
  // Through the one helper so a web box (cf-ipcountry only) gets it too (#1445).
  const country = clientCountry(await headers());

  return (
    <div className="min-h-screen bg-[#f6f3ee] flex flex-col">
      <SiteHeader variant="light" />

      <main className="flex-1 px-6 py-10 md:py-16">
        <div className="max-w-5xl mx-auto grid grid-cols-1 lg:grid-cols-[1fr_26rem] gap-10 lg:gap-14 items-start">
          <div className="lg:col-start-1 lg:row-start-1">
            <h1 className="text-3xl md:text-4xl font-serif text-stone-900 mb-4 leading-tight">
              Become a patron of Source Library
            </h1>
            <p className="text-lg text-stone-700 leading-relaxed mb-4">
              In the 1460s Cosimo de’ Medici gave Marsilio Ficino a house outside Florence
              and the Greek manuscripts of Plato and Hermes Trismegistus, and asked him to
              put them into Latin. The result was the first complete Plato in Latin, and it
              shaped the Renaissance.
            </p>
            <p className="text-lg text-stone-700 leading-relaxed">
              Source Library is translating what is still unread: {GIVE_CORPUS_STATS.held} books
              in over fifty languages, {GIVE_CORPUS_STATS.readable} of them already readable,
              free for everyone. A pledge is a promise, not a payment. Tell us what you intend
              to give, and Derek Lomas, cofounder and director of Source Library, will write
              to you about how to give it and what it will do.
            </p>
          </div>

          <div className="lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:sticky lg:top-6">
            <PledgeForm defaultRoute={defaultRouteForCountry(country)} />
            <p className="mt-4 text-xs text-stone-500 leading-relaxed">
              Source Library is a project of the{' '}
              <a href="https://embassyofthefreemind.com" target="_blank" rel="noopener noreferrer" className={link}>
                Embassy of the Free Mind
              </a>{' '}
              in Amsterdam, home of the Bibliotheca Philosophica Hermetica. Gifts are
              tax-deductible in the United States and the Netherlands.
            </p>
          </div>

          <div className="lg:col-start-1 lg:row-start-2 space-y-8">
            <figure>
              {/* The vision letter's photograph. The file is stored on its side with a rotation
                  mark, so the browser shows it upright: 600 wide by 800 tall. The crop keeps
                  the head and the carved name. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src="/vision/ficino.jpg"
                alt="A bronze bust of Marsilio Ficino on a stone pedestal carved with his name"
                width={600}
                height={800}
                loading="lazy"
                className="w-full aspect-[5/4] object-cover object-[50%_14%]"
              />
              <figcaption className="mt-2 text-sm text-stone-500">
                Marsilio Ficino at the Embassy of the Free Mind in Amsterdam, where Source Library is based.
              </figcaption>
            </figure>
            <section>
              <h2 className="text-xl font-serif text-stone-900 mb-4">What it has cost, and what has been given</h2>
              <div
                role="img"
                aria-label={`Donors have given about ${usd(GIVE_MONEY.givenUsd)} of the more than ${usd(GIVE_MONEY.spentUsd)} the library has cost so far.`}
                className="h-4 bg-stone-200"
              >
                <div
                  className="h-full bg-accent-rust"
                  style={{ width: `${Math.round((GIVE_MONEY.givenUsd / GIVE_MONEY.spentUsd) * 100)}%` }}
                />
              </div>
              <div className="mt-2 flex justify-between gap-4 text-sm text-stone-600">
                <p>
                  <span className="font-semibold text-stone-900">{usd(GIVE_MONEY.givenUsd)}</span> given by donors
                </p>
                <p className="text-right">
                  over <span className="font-semibold text-stone-900">{usd(GIVE_MONEY.spentUsd)}</span> spent so far
                </p>
              </div>
              <p className="mt-4 text-stone-600 leading-relaxed">
                Building and running the library has cost over {usd(GIVE_MONEY.spentUsd)} so far, and
                that has made {GIVE_CORPUS_STATS.readable} books readable in English. Donors have given
                €{GIVE_MONEY.givenEur.toLocaleString('en-US')} of it, about {usd(GIVE_MONEY.givenUsd)}.
                We are asking for help to close that gap and keep the library free for everyone.
                Keeping it open costs about $50,000 a year before a single page is translated: the
                servers, the database, and storage for the scans.
              </p>
            </section>
            <section>
              <h2 className="text-xl font-serif text-stone-900 mb-4">What a pledge does</h2>
              <ul className="space-y-4">
                {DOES.map((d) => (
                  <li key={d.title} className="border-l-2 border-accent-rust pl-4">
                    <p className="font-semibold text-stone-900">{d.title}</p>
                    <p className="text-stone-600 leading-relaxed">{d.text}</p>
                  </li>
                ))}
              </ul>
            </section>
            <p className="text-stone-600 leading-relaxed">
              The full case, and where the money goes, is on the{' '}
              <Link href="/give" className={link}>Donate page</Link>.
            </p>
          </div>
        </div>
      </main>
    </div>
  );
}
