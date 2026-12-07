import Link from 'next/link';
import type { BookPassage } from '@/lib/book-opening-passage';
import { READER_UI_STRINGS } from '@/lib/reader-strings';
import { datedProvenanceLabel, isUnreviewedMachineTranslation, textProducedAt, translationCorpus } from '@/lib/text-provenance';
import { languageToBcp47 } from '@/lib/language-code';
import { isRTLLanguage } from '@/lib/types';

/**
 * The book's own words on its front page: up to three passages of the English, each with the
 * original under it (when the picker could pair it) and a link to the page it stands on (#103, #96).
 *
 * Server-rendered and open (no <details>): the point is that a first-time reader, and a crawler that
 * does not run JavaScript, meet the source and not only our description of it. The passages are
 * chosen by src/lib/book-opening-passage.ts, which holds the rules for what may be shown. English
 * page of the main site only; the caller gates that.
 *
 * Styling: the card heading of the neighbouring sections, the quote rule of articles' SourceQuote,
 * the Contents card's row text, rule and link colours, and the reader's provenance words
 * (text-provenance.ts). No new tokens. `data-book-words` is what scripts measuring server HTML count
 * (the #103 / #96 before-and-after tables).
 */

const t = READER_UI_STRINGS.en.info;

/**
 * Why an evidenced passage comes first (#1187), in a reader's words, with a link to the evidence when
 * it is public. Measured evidence only (book-highlights.ts); a positional passage carries none.
 */
function evidenceNote(passage: BookPassage): { text: string; href?: string; linkText?: string } | null {
  const e = passage.evidence;
  if (!e) return null;
  switch (e.type) {
    case 'search_landing': return { text: 'Readers come to this page from search.' };
    case 'article': {
      const path = e.source.replace(/^https:\/\/sourcelibrary\.org/, '');
      return path.startsWith('/articles/') ? { text: 'Quoted in', href: path, linkText: 'an article' } : { text: 'Quoted in an article.' };
    }
    case 'shortlink': return { text: 'Readers share this page.' };
    case 'get_quote': return { text: 'Readers’ AI assistants quote this page.' };
    case 'wikiquote': return /^https:\/\/en\.wikiquote\.org\//.test(e.source)
      ? { text: 'Quoted on', href: e.source, linkText: 'Wikiquote' } : null;
    default: return null;
  }
}

/** What the English of this passage is, in the reader's own words for it; null when nothing says. */
function englishLabel(passage: BookPassage): string | null {
  const corpus = translationCorpus(passage.page);
  if (corpus) return t.corpusTranslation(corpus.name);
  const tr = passage.page.translation;
  if (!tr?.model) return null;
  const label = isUnreviewedMachineTranslation(passage.page) ? t.machineTranslation : t.machineTranslationEdited;
  return datedProvenanceLabel(label, textProducedAt(passage.page, 'translation'), t);
}

export default function BookOpeningPassage({
  passages,
  hrefFor,
  originalLanguage,
  originalLanguageName,
}: {
  passages: BookPassage[];
  /** The reader page a passage links to. */
  hrefFor: (passage: BookPassage) => string;
  /** `books.language`, for the `lang` and `dir` of the original. */
  originalLanguage?: string | null;
  /** The same language as a reader reads it ("Latin"). */
  originalLanguageName?: string;
}) {
  if (passages.length === 0) return null;
  const labels = passages.map(englishLabel);
  // One line for the section when every passage is the same kind of English; else one per passage.
  const shared = labels.every(l => l === labels[0]) ? labels[0] : undefined;
  const originalLang = languageToBcp47(originalLanguage);
  const originalDir = isRTLLanguage(originalLanguage) ? 'rtl' as const : undefined;
  return (
    <section data-book-words="" className="card reveal-in p-4 md:p-6" aria-labelledby="book-words-heading">
      <h3 id="book-words-heading" className="font-display font-medium text-[17px] md:text-[22px] mb-1" style={{ color: '#2b2620' }}>
        From the text
      </h3>
      {shared && (
        <p data-machine-draft="" className="font-sans text-[11.5px] leading-snug mb-3 md:mb-4" style={{ color: 'var(--accent-gold-dark)' }}>
          English: {shared}.
        </p>
      )}
      {passages.map((passage, i) => {
        const href = hrefFor(passage);
        const own = shared === undefined ? labels[i] : null;
        const why = evidenceNote(passage);
        return (
          <div key={passage.pageId} className={i === 0 ? (shared ? '' : 'mt-3') : 'mt-5 pt-5 border-t'} style={i === 0 ? undefined : { borderColor: '#ece6da' }}>
            <blockquote cite={href} lang="en" className="border-l-2 border-accent-gold/60 pl-5 font-body text-lg leading-relaxed text-primary space-y-3">
              {passage.paragraphs.map((p, k) => <p key={k}>{p.en}</p>)}
            </blockquote>
            {passage.paragraphs.every(p => p.original) && (
              <div className="pl-5 mt-3">
                {originalLanguageName && (
                  <div className="text-[12.5px] mb-1" style={{ color: '#948d80' }}>{originalLanguageName}</div>
                )}
                <blockquote cite={href} lang={originalLang} dir={originalDir} className="font-body text-[14.5px] leading-relaxed whitespace-pre-line break-words space-y-2" style={{ color: '#4a443b' }}>
                  {passage.paragraphs.map((p, k) => <p key={k}>{p.original}</p>)}
                </blockquote>
              </div>
            )}
            <p className="mt-3 pl-5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <Link href={href} className="text-[13px] font-medium whitespace-nowrap" style={{ color: '#a5503d' }}>
                {passage.truncated ? `Continue on page ${passage.pageNumber}` : `Read page ${passage.pageNumber}`}
              </Link>
              {why && (
                <span data-passage-evidence={passage.evidence?.type} className="font-sans text-[11.5px] leading-snug" style={{ color: '#948d80' }}>
                  {why.text}
                  {why.href && (
                    <>
                      {' '}
                      <Link href={why.href} className="underline underline-offset-2" style={{ color: '#948d80' }}>{why.linkText}</Link>.
                    </>
                  )}
                </span>
              )}
              {own && (
                <span data-machine-draft="" className="font-sans text-[11.5px] leading-snug" style={{ color: 'var(--accent-gold-dark)' }}>
                  English: {own}.
                </span>
              )}
            </p>
          </div>
        );
      })}
    </section>
  );
}
