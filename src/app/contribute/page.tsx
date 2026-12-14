import { Metadata } from 'next';
import Link from 'next/link';
import SiteHeader from '@/components/layout/SiteHeader';
import { GIVE_CORPUS_STATS } from '@/lib/public-stats';
import { meteredReaderEnabled } from '@/lib/free-preview';

/**
 * Ways to help that are not money. The year-end letter (December 2026, #658) ends
 * "There are many ways to help the Source Library besides donations. Learn more", and
 * the link lands here, so the page has one job: a reader who already uses the library
 * picks one thing to do and can start it from this screen.
 *
 * The three figures are the giving page's (GIVE_CORPUS_STATS), so the letter, /give and
 * this page say the same thing. The page used to count books itself and showed the
 * public-catalogue figure (about 71,000) beside a letter that says 161,000 held.
 *
 * The picture is the one the letter opens with (Stradanus's printing shop, also the
 * header of /updates), so the click from the letter lands on the same image.
 *
 * Every way listed has to be something a reader can do today. The review shift is the
 * MCP tool `start_review_shift` (src/app/api/mcp/route.ts); /review, /connect,
 * /contribute/wikipedia, /contribute/volunteer, /for-researchers and /developers are
 * live pages. Do not add a card for a thing that is planned.
 */

export const metadata: Metadata = {
  title: 'Ways to help - Source Library',
  description:
    `${GIVE_CORPUS_STATS.held} old books, ${GIVE_CORPUS_STATS.readable} readable in English, ${GIVE_CORPUS_STATS.waiting} waiting. ` +
    'Ways to help besides giving: lend your Claude for a review shift, report what looks wrong, write about a book, cite one, check pages, suggest a text.',
  alternates: {
    canonical: '/contribute',
  },
};

const PICTURE = '/images/updates-hero-impressio-librorum.jpg';
// Ferdinando Ongania, Early Venetian Printing Illustrated (1889), the page with the plate.
const PICTURE_SOURCE = '/book/699200cd7c226bdd25f9805f?page=30';

const link = 'text-accent-rust hover:underline underline-offset-2';

type Way = {
  /** Who it suits or how long it takes; the small line above the title. */
  kicker: string;
  title: string;
  body: React.ReactNode;
  action: { label: string; href: string };
};

const WAYS: Way[] = [
  {
    kicker: 'One minute · no account',
    title: 'Report what looks wrong',
    body: (
      <>
        Every page has a &ldquo;Notice a translation issue?&rdquo; link under the text. Say what you saw and it
        comes straight to us. If your assistant is connected to Source Library, you can also ask it to send us
        feedback.
      </>
    ),
    action: { label: 'Open the library', href: '/' },
  },
  {
    kicker: 'Bloggers, journalists, teachers',
    title: 'Write about a book',
    body: (
      <>
        Every book and every page has its own link. The old books are in the public domain and our translations
        are free to quote and share with credit, so you can show your readers the page itself. Want a story, a
        source or a picture? Write to{' '}
        <a href="mailto:derek@sourcelibrary.org?subject=Writing%20about%20Source%20Library" className={link}>
          derek@sourcelibrary.org
        </a>
        .
      </>
    ),
    action: { label: 'See what others have written', href: '/articles' },
  },
  {
    kicker: 'Scholars and students',
    title: 'Cite it',
    body: (
      <>
        The Cite button on every book gives a reference to the exact page, with the original printing named,
        and a BibTeX or RIS file for your reference manager. A citation tells the next reader the source
        exists.
      </>
    ),
    action: { label: 'For researchers', href: '/for-researchers' },
  },
  {
    kicker: 'Wikipedia editors',
    title: 'Add the source to Wikipedia',
    body: (
      <>
        Many articles describe a book and cannot link to an English translation, because there was none.
        Where we now have one, the article should say so. Our guide gives the steps and ready wording for
        an article&apos;s Talk page.
      </>
    ),
    action: { label: 'The Wikipedia guide', href: '/contribute/wikipedia' },
  },
  {
    kicker: 'A few seconds each',
    title: 'Check pages by eye',
    body: (
      <>
        Short queues anyone can work through: does this page read correctly, does this picture belong in the
        gallery, is this scan usable. No sign-up, and you can stop whenever you like.
      </>
    ),
    action: { label: 'Open the review queues', href: '/review' },
  },
  {
    kicker: 'If you read Latin, German, Arabic, Hebrew or Greek',
    title: 'Correct the text yourself',
    body: (
      <>
        Most of these translations have not yet been read by someone who knows the language. Write to{' '}
        <a href="mailto:team@sourcelibrary.org?subject=Editing%20access" className={link}>
          team@sourcelibrary.org
        </a>{' '}
        and we will give your account editing access, or tell us what you read in the volunteer survey.
      </>
    ),
    action: { label: 'The volunteer survey', href: '/contribute/volunteer' },
  },
  {
    kicker: 'Librarians, collectors, specialists',
    title: 'Suggest a book',
    body: (
      <>
        We bring in scans from 13 digital archives, among them the Internet Archive, Gallica, the Bodleian and
        the Vatican. If a text belongs here and is missing, tell us which one and where its scan is.
      </>
    ),
    action: { label: 'Write to us', href: 'mailto:team@sourcelibrary.org?subject=A%20book%20for%20Source%20Library' },
  },
  {
    kicker: 'Developers',
    title: 'Build with it',
    body: (
      <>
        The library is open through an API and a connector for AI assistants: search it, fetch a page with
        its translation, and build something on top of it.
      </>
    ),
    action: { label: 'Developer documentation', href: '/developers' },
  },
];

function Arrow() {
  return (
    <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
    </svg>
  );
}

function ActionLink({ href, label, className }: { href: string; label: string; className: string }) {
  const inner = (
    <>
      {label}
      <Arrow />
    </>
  );
  return href.startsWith('mailto:') ? (
    <a href={href} className={className}>{inner}</a>
  ) : (
    <Link href={href} className={className}>{inner}</Link>
  );
}

export default function ParticipatePage() {
  return (
    <div className="min-h-screen bg-cream">
      <SiteHeader />

      {/* Hero: the letter's picture behind the title, the band /updates uses. */}
      <div className="relative overflow-hidden text-white min-h-[340px] md:min-h-[420px] flex flex-col justify-end">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={PICTURE}
          alt="A sixteenth-century printing shop: compositors setting type, a pressman at the press, printed sheets hung to dry"
          className="absolute inset-0 w-full h-full object-cover object-[center_45%]"
        />
        <div className="absolute inset-0" style={{ background: 'rgba(26,22,18,0.45)' }} />
        <div className="absolute inset-0" style={{ background: 'linear-gradient(to top, rgba(26,22,18,0.95) 0%, rgba(26,22,18,0.8) 35%, rgba(26,22,18,0.35) 70%, rgba(26,22,18,0.2) 100%)' }} />

        <div className="relative w-full max-w-5xl mx-auto px-6 pt-24 pb-10 md:pb-12">
          <p className="m-0 mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-accent-gold drop-shadow-[0_1px_4px_rgba(0,0,0,0.6)]">
            Ways to help
          </p>
          <h1 className="font-serif text-4xl md:text-5xl tracking-tight mb-4 max-w-3xl leading-tight drop-shadow-[0_2px_12px_rgba(0,0,0,0.4)]">
            Help build the largest translation project in history
          </h1>
          <p className="m-0 text-lg md:text-xl text-stone-300 max-w-2xl leading-relaxed drop-shadow-[0_1px_6px_rgba(0,0,0,0.3)]">
            Money is one way to help. It is not the only one, and for some of this work it is not the best one.
            Pick whichever fits the time and the skills you have.
          </p>
        </div>

        <p className="absolute right-3 bottom-2 m-0 text-[11px] text-stone-400">
          <Link href={PICTURE_SOURCE} className="hover:text-white hover:underline">
            The printing shop, after Stradanus, <i>Nova Reperta</i>
          </Link>
        </p>
      </div>

      {/* The three figures: the same ones the letter and /give carry. */}
      <section className="border-b border-border-light bg-white">
        <div className="max-w-5xl mx-auto px-6 py-6">
          <div className="grid grid-cols-3 gap-4 md:gap-8">
            <div>
              <div className="font-serif text-2xl md:text-3xl text-primary">{GIVE_CORPUS_STATS.held}</div>
              <div className="text-sm text-muted mt-0.5">old books held</div>
            </div>
            <div>
              <div className="font-serif text-2xl md:text-3xl text-primary">{GIVE_CORPUS_STATS.readable}</div>
              <div className="text-sm text-muted mt-0.5">readable in English</div>
            </div>
            <div>
              <div className="font-serif text-2xl md:text-3xl text-accent-rust">{GIVE_CORPUS_STATS.waiting}</div>
              <div className="text-sm text-muted mt-0.5">waiting for translation</div>
            </div>
          </div>
        </div>
      </section>

      {/* The featured way: a review shift */}
      <section className="max-w-5xl mx-auto px-6 pt-14 pb-12 md:pt-16">
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_22rem] gap-10 lg:gap-14 items-start">
          <div>
            <p className="m-0 mb-3 text-xs font-semibold uppercase tracking-[0.14em] text-accent-rust">
              Ten pages · no Latin needed
            </p>
            <h2 className="font-serif text-3xl md:text-4xl text-primary mb-4 leading-tight">
              Lend your Claude for a review shift
            </h2>
            <p className="text-lg text-secondary leading-relaxed mb-4">
              If you use Claude, you can put it to work for the library. It opens one book and checks ten of its
              pages: first our transcription against the scan, then our English against the transcription. As
              it goes it tells you in plain words what each page says, so a shift is also a guided reading of a
              book you might never have opened.
            </p>
            <p className="text-secondary leading-relaxed mb-8">
              You do not need to read the language. You start the shift, watch, and ask it anything you like. It
              asks you once, at the start, whether it may send us what it finds. Nothing changes on a page until
              a second reader agrees, so you cannot break anything.
            </p>

            <ol className="m-0 p-0 list-none space-y-5 mb-8">
              {[
                {
                  n: '1',
                  title: 'Connect Source Library to Claude',
                  text: 'Free, about a minute, and there is a two-minute video if you have never added a connector.',
                },
                {
                  n: '2',
                  title: 'Say “start a review shift”',
                  text: 'In any chat with the connector switched on. Claude picks a book that needs checking, or you can name one you care about. It asks once whether it may send us its findings.',
                },
                {
                  n: '3',
                  title: 'Read along',
                  text: 'It reports page by page. Stop whenever you like; to do more, ask it to continue or to start another book.',
                },
              ].map((step) => (
                <li key={step.n} className="flex gap-4">
                  <span className="flex-shrink-0 w-9 h-9 rounded-full border border-accent-rust/40 text-accent-rust font-serif text-lg flex items-center justify-center">
                    {step.n}
                  </span>
                  <span>
                    <span className="block font-semibold text-primary">{step.title}</span>
                    <span className="block text-sm text-secondary leading-relaxed mt-0.5">{step.text}</span>
                  </span>
                </li>
              ))}
            </ol>

            <Link
              href="/connect"
              className="inline-flex items-center gap-2 bg-accent-rust text-white px-7 py-3.5 rounded-full font-medium hover:opacity-90 transition-opacity"
            >
              Connect Claude
              <Arrow />
            </Link>
          </div>

          <aside className="p-6 rounded-xl bg-white border border-border-light">
            <p className="m-0 mb-4 text-xs font-semibold uppercase tracking-[0.14em] text-muted">
              What a shift checks
            </p>
            <ul className="m-0 p-0 list-none space-y-4 text-sm text-secondary leading-relaxed">
              <li>
                <span className="block font-semibold text-primary">Is this the right page?</span>
                The text beside a scan has to be the text of that scan, not of its neighbour.
              </li>
              <li>
                <span className="block font-semibold text-primary">Was it read correctly?</span>
                Dropped lines, misread words, anything in the transcription that is not on the page.
              </li>
              <li>
                <span className="block font-semibold text-primary">Does the English say what the original says?</span>
                Missing sentences, wrong names and numbers, a meaning turned around.
              </li>
              <li>
                <span className="block font-semibold text-primary">Ten pages, spread through the book</span>
                Two facing pages from each fifth, so one shift tells us about the whole volume.
              </li>
            </ul>
          </aside>
        </div>
      </section>

      {/* The other ways */}
      <section className="bg-white border-y border-border-light">
        <div className="max-w-5xl mx-auto px-6 py-14 md:py-16">
          <h2 className="font-serif text-2xl md:text-3xl text-primary mb-2">Eight more ways</h2>
          <p className="text-secondary leading-relaxed max-w-3xl mb-8">
            From one minute to an afternoon. Each of them puts a book in front of someone who would not have
            found it, or makes a page more trustworthy than it was.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {WAYS.map((way) => (
              <div key={way.title} className="p-6 rounded-xl border border-border-light flex flex-col">
                <p className="m-0 mb-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted">{way.kicker}</p>
                <h3 className="font-serif text-xl text-primary mb-2">{way.title}</h3>
                <p className="text-sm text-secondary leading-relaxed mb-4 flex-1">{way.body}</p>
                <ActionLink
                  href={way.action.href}
                  label={way.action.label}
                  className="inline-flex items-center gap-2 text-sm font-medium text-accent-rust hover:underline underline-offset-2"
                />
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Give */}
      <section className="max-w-5xl mx-auto px-6 py-14 md:py-16">
        <div className="max-w-2xl">
          <h2 className="font-serif text-2xl md:text-3xl text-primary mb-3">And if you can, give</h2>
          <p className="text-secondary leading-relaxed mb-6">
            It costs about $5 to translate a book, so $25 covers five. {GIVE_CORPUS_STATS.waiting} books are
            scanned and waiting. The library has no ads and no paywall, and gifts are what keep it that way.
          </p>
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <Link
              href="/give"
              className="inline-flex items-center gap-2 bg-accent-rust text-white px-7 py-3.5 rounded-full font-medium hover:opacity-90 transition-opacity"
            >
              Donate
              <Arrow />
            </Link>
            <a
              href="mailto:team@sourcelibrary.org"
              className="inline-flex items-center gap-2 text-secondary hover:text-primary transition-colors"
            >
              Something else in mind? team@sourcelibrary.org
            </a>
          </div>
        </div>
      </section>

      {/* Principles */}
      <footer className="border-t border-border-light">
        <div className="max-w-5xl mx-auto px-6 py-8">
          {/* Metered reader (#4357): flips with the METERED_READER flag in
              the same deploy — see the FAQ page's twin comment. */}
          <p className="text-muted text-sm leading-relaxed">
            {meteredReaderEnabled()
              ? <>Every book is freely browsable, and a free account unlocks full reading. The originals are always preserved alongside the translations. Published editions carry DOIs via Zenodo, so your contributions become citable scholarship.</>
              : <>No paywalls, no login walls. The originals are always preserved alongside the translations. Published editions carry DOIs via Zenodo, so your contributions become citable scholarship.</>}
          </p>
        </div>
      </footer>
    </div>
  );
}
