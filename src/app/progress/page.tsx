import type { Metadata } from 'next';
import Link from 'next/link';
import ContentPageLayout from '@/components/layout/ContentPageLayout';
import SourceQuote from '@/components/articles/SourceQuote';
import HistoryHero from '@/app/explore/histories/HistoryHero';
import { getPageImageUrl } from '@/lib/page-image-url';
import ArgumentMap from './ArgumentMap';
import { PLATE, INTRO, QUESTIONS, NOT_YET, NOW_READABLE, passagesFor, passageAnchor, type ShownPassage } from './sourcebook';

// The idea of progress, in the original (#2113): the passages the progress literature quotes at second hand, each in
// the library's English beside the page it comes from. The passages live in src/content/progress-sourcebook.json
// (later jobs append there; src/content is in CITING_PATHS, so the pages it links stay open to signed-out readers).
// The page reads as an argument, not a list (Derek, 2026-12-11): an opening, then five questions (the claims the idea
// of progress was put together from, canonical passages first), each with an opening paragraph, and every
// passage headed by what it says (`claim`), with a sentence of narration (`lead`) before
// it where the story turns. Static: no fetch at render.

const TITLE = 'The idea of progress, in the original';
const DESCRIPTION = 'Bacon, Pascal, Smith, Franklin, Kant, Condorcet, Malthus and others on the idea of progress: each passage in English, beside the page it comes from, with a link to cite.';

export const metadata: Metadata = {
  title: `${TITLE} | Source Library`,
  description: DESCRIPTION,
  alternates: { canonical: '/progress' },
  openGraph: { title: TITLE, description: DESCRIPTION, url: 'https://sourcelibrary.org/progress', siteName: 'Source Library', type: 'article', images: [{ url: PLATE.src, alt: PLATE.alt }] },
  twitter: { card: 'summary_large_image', title: TITLE, description: DESCRIPTION, images: [PLATE.src] },
};

const H2 = ({ children, id }: { children: React.ReactNode; id: string }) => (
  <h2 id={id} className="font-serif text-3xl mb-2 scroll-mt-24" style={{ color: 'var(--text-primary)' }}>{children}</h2>
);

function PassageCard({ p }: { p: ShownPassage }) {
  const src = getPageImageUrl(p.img, 'display');
  if (!src) return null; // a passage here always shows its page
  const printed = p.printed ?? `scan ${p.page}`;
  return (
    <div id={passageAnchor(p)} className="scroll-mt-24 pt-8">
      {p.lead && (
        <p className="font-body text-lg leading-relaxed mb-6" style={{ color: 'var(--text-secondary)' }}>{p.lead}</p>
      )}
      <h3 className="font-serif text-2xl leading-snug" style={{ color: 'var(--text-primary)' }}>{p.claim}</h3>
      <p className="font-body mt-1" style={{ color: 'var(--text-muted)' }}>
        {p.against && <span className="uppercase tracking-wide text-xs mr-2">Against</span>}
        {p.author}, <em>{p.work}</em>, {p.year}
      </p>
      <SourceQuote
        book={p.slug}
        page={p.page}
        printedPage={printed}
        href={p.short}
        linkToPage
        src={src}
        source={`${p.author}, ${p.work} (${p.edition})`}
        original={p.original ? <span className={p.verse ? 'whitespace-pre-line' : undefined}>{p.original}</span> : undefined}
        pageAlt={`The page quoted, from ${p.author}, ${p.work} (${p.edition})`}
      >
        <span className={p.verse ? 'whitespace-pre-line' : undefined}>{p.english}</span>
      </SourceQuote>
    </div>
  );
}

export default function ProgressSourcebookPage() {
  return (
    <div className="article-page">
      <ContentPageLayout
        maxWidth="narrow"
        header={
          <HistoryHero
            title={TITLE}
            question="Do later ages know more than earlier ones, and does knowing more make life better? Thirty-five passages, from Hesiod to Malthus, each in English beside the page it comes from."
            pick={{ image: PLATE }}
            crumbs={[{ href: '/explore/histories', label: 'Histories' }, { href: '/explore/histories/invention', label: 'Invention' }]}
          />
        }
      >
        <div className="space-y-16">
          <div className="space-y-5 font-body text-lg leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
            {INTRO.map((para) => <p key={para.slice(0, 32)}>{para}</p>)}
            <nav aria-label="Questions" className="pt-2">
              <ArgumentMap />
            </nav>
            <p className="text-base" style={{ color: 'var(--text-muted)' }}>
              The page number under each quote is a permanent link to that page in the reader, where the whole page can be
              read in the original and in English. Where lines stand above the English, they are the original of the same passage.
              Passages from books printed in English keep the printed spelling, and most keep the long s (ſ).
            </p>
          </div>

          {QUESTIONS.map((q) => (
            <section key={q.id}>
              <p className="font-body uppercase tracking-wide text-xs mb-2" style={{ color: 'var(--text-muted)' }}>Question {q.q} of {QUESTIONS.length}</p>
              <H2 id={q.id}>{q.title}</H2>
              <p className="font-body text-lg leading-relaxed mt-4" style={{ color: 'var(--text-secondary)' }}>{q.intro}</p>
              {passagesFor(q.q).map((p) => <PassageCard key={passageAnchor(p)} p={p} />)}
            </section>
          ))}

          {NOW_READABLE.length > 0 && (
            <section>
              <H2 id="now-readable">Readable here, not yet quoted on this page</H2>
              <ul className="space-y-4 font-body leading-relaxed mt-6">
                {NOW_READABLE.map((n) => (
                  <li key={`${n.author}-${n.work}`}>
                    <a href={n.readable}>{n.author}, <em>{n.work}</em>, {n.year}.</a>{' '}
                    <span style={{ color: 'var(--text-secondary)' }}>{n.line}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section>
            <H2 id="not-yet-in-english">Not yet readable here</H2>
            <p className="font-body leading-relaxed mb-6" style={{ color: 'var(--text-secondary)' }}>
              Works on the same questions that cannot be quoted here yet: some are in the library and not yet transcribed or
              translated, some are not in the library.
            </p>
            <ul className="space-y-4 font-body leading-relaxed">
              {NOT_YET.map((n) => (
                <li key={`${n.author}-${n.work}`}>
                  <span style={{ color: 'var(--text-primary)' }}>{n.author}, <em>{n.work}</em>, {n.year}.</span>{' '}
                  <span style={{ color: 'var(--text-secondary)' }}>{n.line}</span>{' '}
                  <span style={{ color: 'var(--text-muted)' }}>{n.held ? 'In the library, not yet transcribed or translated.' : 'Not in the library.'}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="pt-10" style={{ borderTop: '1px solid var(--border-medium)' }}>
            <H2 id="about-these-passages">About these passages</H2>
            <div className="space-y-3 font-body leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              <p>
                Each English quote is the library&rsquo;s translation as it stands on the linked page, or the printed English
                where the book is in English, with line-end hyphens joined and line breaks run together. Before a passage went in, the page image was opened
                and the transcription compared with the print and the English with the original, by an AI reader (Claude
                Opus), on {PLATE.checked}. Where that reading found a wrong word in the transcription or the English, the page
                was corrected before the passage was quoted.
              </p>
              <p>
                The engraving at the top is the title plate of Stradanus&rsquo;s{' '}
                <Link href={`/book/${PLATE.book}?page=${PLATE.page}`}>Nova reperta</Link>, designed by Stradanus and
                published by Philips Galle (Antwerp, c. 1590). Its numbered finds are America, the compass, gunpowder, printing, the clock, guaiac wood,
                distilling, silk and the stirrup. For the wider map of works on invention, see{' '}
                <Link href="/explore/histories/invention/sources">the sources on invention</Link>.
              </p>
              <p style={{ color: 'var(--text-muted)' }}>
                Found a quote that its page does not support? Tell us with the feedback link at the foot of this page.
              </p>
            </div>
          </section>
        </div>
      </ContentPageLayout>
    </div>
  );
}
