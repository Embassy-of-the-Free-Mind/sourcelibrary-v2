'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import NotesRenderer from '@/components/reader/NotesRenderer';
import { useLocale } from '@/lib/i18n';
import { getReaderStrings } from '@/lib/reader-strings';
import { displayPublished } from '@/lib/publication-date';
import { getPageDisplayUrl, getPageThumbUrl } from '@/lib/utils';
import { getPageImageUrl } from '@/lib/page-image-url';
import { usablePageFrame, frameForImage, framedImageBox, type PageFrame } from '@/lib/page-frame';
import { pageImageFrame } from '@/lib/framed-image';
import FramedImg from '@/components/FramedImg';
import type { Book, Page } from '@/lib/types';
import type { CdliWitness } from '@/lib/types/book';
import { transcriptProvenance, transcriptProvenanceLabel, textProducedAt, datedProvenanceLabel, isUnreviewedMachineTranslation, type CorpusInfo } from '@/lib/text-provenance';
import { tengyurNoteSentences, TENGYUR_METHOD_HREF } from '@/lib/tengyur-quality';
import type { ReaderSettings } from './useReaderV2';
import { qualityDate, type QualityWarnings } from '@/lib/book-warnings';
import type { ScanGaps } from '@/lib/scan-gaps';
import { printedDisplay, printedInputMode, resolvePageBox, type PageBoxMatch, type PrintedNumbers } from '@/lib/printed-numbers';
import { issueUrl } from '@/lib/check-methods';
import { useIsEmbedded } from '@/hooks/useEmbedContext';
import { PaneEmptyState, GatedPane, NoTextPageLine } from './PaneEmptyState';
import { noContentMarkerType, isUngroundedTranslation } from '../../../scripts/lib/model-only-translation.mjs';
import { displayTranscription } from '@/lib/esukhia-apparatus';
import { isBlankLeaf } from '@/lib/reader-panes';

// Shared presentational pieces for the v2 reader design previews. All values
// map to existing Source Library tokens (globals.css) — no new primitives.
// Labels are letterspaced Source Sans 3 caps (house style; the site sets no monospace).

/** Ink-bar foreground: cream at a given opacity (on --bg-dark surfaces). */
export function onInk(opacity: number): string {
  return `rgba(253, 252, 249, ${opacity})`;
}

/** Pane surfaces, composed from the existing palette via color-mix. */
export const SURFACE = {
  // Was 90/10 against the ink, which read as a grey slab under a bright
  // facsimile. Lighter, so the scan is the darkest thing in its own pane and
  // the bed reads as a mount rather than a shadow.
  scanBed: 'color-mix(in srgb, var(--bg-warm) 96%, var(--bg-dark))',
  ocr: 'color-mix(in srgb, var(--bg-cream) 45%, var(--bg-warm))',
  translation: 'var(--bg-cream)',
  // Back to warm paper. White made the drawers colder than the book without
  // making them read as chrome — the separation comes from the tinted header
  // and the shadow at the drawer's edge, not from bleaching the body.
  panel: 'var(--bg-warm)',
  popover: 'var(--bg-white)',
} as const;

export function CapsLabel({ children, className = '', style, as, id }: {
  children: React.ReactNode; className?: string; style?: React.CSSProperties;
  /**
   * Render as a heading where the label really is one. The reader shipped with
   * no h1-h6 anywhere, so heading navigation — the main way a screen-reader
   * user orients on a page — returned nothing at all. The look is unchanged.
   */
  as?: 'span' | 'h1' | 'h2';
  id?: string;
}) {
  const Tag = as || 'span';
  return (
    <Tag
      id={id}
      className={`font-sans text-[10.5px] font-medium uppercase tracking-[0.15em] ${className}`}
      style={style}
    >
      {children}
    </Tag>
  );
}

/**
 * A label, not a control. It used to wear a border and sit in a row of
 * bordered chips, where it read as a button you could press.
 */
export function AiChip({ short = false }: { short?: boolean }) {
  const t = getReaderStrings(useLocale()).panes;
  return (
    <span
      className="font-sans text-[10px] font-medium uppercase tracking-[0.12em]"
      style={{ color: 'var(--text-faint)' }}
      title={t.aiTitle}
    >
      {short ? t.aiShort : t.aiTranslated}
    </span>
  );
}

/**
 * The corpus counterpart of AiChip (#4350): this translation is the corpus
 * editors' scholarly work — labelling it "AI" (or leaving it unlabelled next
 * to panes that are) misattributes a human translation to a machine.
 */
export function CorpusChip({ corpus }: { corpus: CorpusInfo }) {
  const t = getReaderStrings(useLocale()).panes;
  return (
    <span
      className="font-sans text-[10px] font-medium uppercase tracking-[0.12em]"
      style={{ color: 'var(--text-faint)' }}
      title={t.corpusChipTitle(corpus.name)}
    >
      {t.corpusChip(corpus.shortName)}
    </span>
  );
}

/**
 * Who read this page, in the transcription pane header (#5186). The drawer's
 * "How this page was made" row says the same thing at sentence length; both
 * come from `transcriptProvenance()` so they cannot disagree. Archive OCR
 * (`ocr.source === 'ia_djvu'`) is toned amber with a tooltip naming its known
 * failure mode — the Archive's engines misread numbers, which is how a
 * re-read of *The Book of Clevelanders* came to be needed.
 */
export function TranscriptProvenanceChip({ page }: { page: Pick<Page, 'ocr' | 'translation' | 'split_from'> }) {
  const t = getReaderStrings(useLocale()).info;
  const prov = transcriptProvenance(page);
  if (!prov) return null;
  // An open e-text says so in TextSourceLine, at the top of the pane body: in a
  // narrow pane this chip truncates, and a truncated licence is no licence (#5571).
  if (prov.kind === 'text_source') return null;
  const isArchive = prov.kind === 'ia';
  const at = textProducedAt(page, 'ocr');
  return (
    <span
      data-transcript-provenance={prov.kind}
      className="font-sans text-[10px] font-medium uppercase tracking-[0.12em] cursor-help truncate max-w-[18rem]"
      style={{ color: isArchive ? 'var(--accent-gold-dark)' : 'var(--text-faint)' }}
      title={isArchive ? t.transcriptChipIaTitle(prov.agreement) : datedProvenanceLabel(transcriptProvenanceLabel(prov, t, 'full'), at, t)}
    >
      {datedProvenanceLabel(transcriptProvenanceLabel(prov, t, 'short'), at, t)}
    </span>
  );
}

/**
 * First line of the transcription pane on a page whose text is an open e-text
 * fitted to the scan (#5571): where the TEXT came from and its licence, which is
 * not the scan's. A line rather than a header chip so it wraps instead of
 * truncating in a narrow pane or on a phone.
 */
export function TextSourceLine({ page }: { page: Pick<Page, 'ocr'> }) {
  const t = getReaderStrings(useLocale()).info;
  const prov = transcriptProvenance(page);
  if (prov?.kind !== 'text_source') return null;
  const href = prov.source.licenseUrl || prov.source.url;
  return (
    <p data-text-source="" className="font-sans text-[11.5px] leading-snug mb-3" style={{ color: 'var(--text-muted)' }}>
      {t.transcriptChipTextSource(prov.source.name, prov.source.license)}
      {href && (
        <>
          {' · '}
          <a href={href} target="_blank" rel="noreferrer" className="underline underline-offset-2">
            {prov.source.licenseUrl ? t.licenceLink : t.sourceLink}
          </a>
        </>
      )}
    </p>
  );
}

/**
 * First line of the translation pane when the English is a machine translation
 * nobody has reviewed (#5571). Toned like the Archive-OCR caution; absent on
 * corpus, Sefaria and hand-edited translations.
 *
 * In a Derge Tengyur volume it also says how good that section measured and what
 * goes wrong there, with a link to the method (#6120). The numbers come from
 * src/data/tengyur-section-quality.json, generated from the #5829 review.
 */
export function MachineDraftLine({ page, book }: { page: Pick<Page, 'ocr' | 'translation' | 'split_from'>; book?: Pick<Book, 'title'> }) {
  const locale = useLocale();
  const strings = getReaderStrings(locale);
  const t = strings.info;
  if (!isUnreviewedMachineTranslation(page)) return null;
  const note = tengyurNoteSentences(book, strings.tengyurNote, locale);
  const at = textProducedAt(page, 'translation');
  return (
    <p data-machine-draft="" className="font-sans text-[11.5px] leading-snug mb-3" style={{ color: 'var(--accent-gold-dark)' }}>
      {at ? t.machineDraftNoticeDated(t.producedMonth(at)) : t.machineDraftNotice}
      {note && (
        <span data-tengyur-note="" className="block mt-1" style={{ color: 'var(--text-secondary)' }}>
          {note.join(' ')}{' '}
          <a href={TENGYUR_METHOD_HREF} className="underline underline-offset-2 whitespace-nowrap" style={{ color: 'var(--text-muted)' }}>
            {strings.tengyurNote.methodLink}
          </a>
        </span>
      )}
    </p>
  );
}

/**
 * One line under MachineDraftLine when a stored check found something on THIS page (#6199): what was found, by whom,
 * when, and a link that lands on the record itself. Nothing here withholds text: the warning sits above the page it
 * describes. The book-wide verdict is not repeated above every page of the book ("too much", Derek, 2026-11-04); its
 * one line is on the book page, and the record on /book/<id>/checks.
 */
export function QualityWarningLine({ warnings, pageNumber, bookPath }: {
  warnings: QualityWarnings | undefined;
  pageNumber: number | null | undefined;
  bookPath: string;
}) {
  const locale = useLocale();
  const t = getReaderStrings(locale).info;
  // The checks record has no embed route: inside a partner frame the warning is shown without that link.
  const isEmbedded = useIsEmbedded();
  if (!warnings) return null;
  const page = pageNumber != null ? warnings.pages[pageNumber] : undefined;
  if (!page) return null;
  const checks = `/book/${bookPath}/checks`;
  let text: string, href: string, link: string;
  if (page.level === 'review') {
    const clauses = page.kinds.map((k) => t.qualityKinds[k]);
    text = t.qualityPageReview({
      ai: page.reader !== 'human', image: page.imageOpened, date: qualityDate(page.date, locale),
      findings: t.qualityFindings(clauses.slice(0, 2), clauses.length > 2),
    });
    href = `${checks}#${page.anchor}`; link = t.qualitySeeReview;
  } else {
    text = t.qualityPageDetector(qualityDate(page.date, locale));
    href = page.issue ? issueUrl(page.issue) : `${checks}#${page.anchor}`; link = t.qualityDetectorLink;
  }
  const external = href.startsWith('http');
  return (
    <p role="note" data-quality-warning={page.level} className="font-sans text-[11.5px] leading-snug mb-3" style={{ color: 'var(--accent-gold-dark)' }}>
      {text}
      {(external || !isEmbedded) && <>{' '}<a href={href} className="underline underline-offset-2" {...(external ? { target: '_blank', rel: 'noreferrer' } : {})}>{link}</a></>}
    </p>
  );
}

/**
 * Printed pages that are not in this scan (#6675), on the scan before the gap and the scan after it. A plain fact
 * about the copy: no link, no hedge. Rows come from scan_gaps (src/lib/scan-gaps.ts).
 */
export function MissingPagesLine({ gaps, pageNumber }: { gaps: ScanGaps | undefined; pageNumber: number | null | undefined }) {
  const locale = useLocale();
  const t = getReaderStrings(locale).info;
  const here = gaps && pageNumber != null ? gaps[pageNumber] : undefined;
  if (!here?.length) return null;
  return (
    <p role="note" data-missing-pages="" className="font-sans text-[11.5px] leading-snug mb-3" style={{ color: 'var(--accent-gold-dark)' }}>
      {here.map((g) => t.missingPages(g.first, g.last)).join(' ')}
    </p>
  );
}

/**
 * The page box on a book with confirmed printed numbers (#8041): takes a frame or a printed number, and where the text
 * could mean more than one page it lists them and lets the reader say which. A book with no rows never mounts this.
 */
export function PrintedPageBox({ pages, printed, placeholder, className, style, opens, onGo, onClose }: {
  pages: { id: string; page_number: number }[];
  printed: PrintedNumbers;
  placeholder: string;
  className: string;
  style: React.CSSProperties;
  /** Which way the choices open: below the desktop toolbar, above the phone's foot-of-page pager. */
  opens: 'down' | 'up';
  onGo: (pageId: string) => void;
  onClose: () => void;
}) {
  const t = getReaderStrings(useLocale()).toolbar;
  const [value, setValue] = useState('');
  const [choices, setChoices] = useState<PageBoxMatch[] | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => { inputRef.current?.focus(); }, []);
  const go = (pageId: string) => { onGo(pageId); onClose(); };
  const choiceLabel = (m: PageBoxMatch) => {
    const scan = t.scanPage(m.pageNumber);
    const label = m.printed ? t.printedPage(printedDisplay(m.printed).text) : null;
    if (!label) return scan;
    return m.via === 'printed' ? `${label} · ${scan}` : `${scan} · ${label}`;
  };
  return (
    <div
      className="relative flex items-stretch"
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) onClose(); }}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
    >
      <input
        ref={inputRef}
        value={value}
        onChange={(e) => { setValue(e.target.value); setChoices(null); }}
        onKeyDown={(e) => {
          if (e.key !== 'Enter') return;
          const matches = resolvePageBox(value, pages, printed);
          if (matches.length === 1) go(matches[0].pageId);
          else if (matches.length > 1) setChoices(matches);
          else onClose();
        }}
        placeholder={placeholder}
        className={className}
        style={style}
        inputMode={printedInputMode(printed)}
        aria-label={t.jumpToPage}
      />
      {choices && (
        <div
          role="group"
          aria-label={t.whichPage}
          // Keeps focus in the input on a press, so its blur cannot close the list before the click lands.
          onMouseDown={(e) => e.preventDefault()}
          className={`absolute z-[70] right-0 flex flex-col border font-sans text-[13px] tabular-nums ${opens === 'down' ? 'top-full mt-1' : 'bottom-full mb-1'}`}
          style={{ background: 'var(--bg-dark)', borderColor: onInk(0.32), color: '#fdfcf9' }}
        >
          <p className="px-3 pt-2 pb-1 text-[11.5px] whitespace-nowrap" style={{ color: onInk(0.62) }}>{t.whichPage}</p>
          {choices.map((m) => (
            <button
              key={m.pageId}
              type="button"
              onClick={() => go(m.pageId)}
              className="min-h-[44px] lg:min-h-[32px] px-3 text-left whitespace-nowrap hover:bg-[rgba(253,252,249,0.13)] focus-visible:outline-none focus-visible:bg-[rgba(253,252,249,0.13)]"
            >
              {choiceLabel(m)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Caption bar under a tablet-witness photograph in the scan pane (#4350).
 * Names the tablet, offers the carousel when the composition survives on
 * several, and — the part that must never be implied away — says the text
 * follows the corpus edition rather than this photograph.
 */
export function WitnessCaption({ witness, index, total, onPrev, onNext, corpus }: {
  witness: CdliWitness;
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  corpus: CorpusInfo | null;
}) {
  const t = getReaderStrings(useLocale()).panes;
  const detail = [witness.designation, witness.museum, witness.period].filter(Boolean).join(' · ');
  return (
    <div
      className="absolute bottom-0 left-0 right-0 px-4 py-2 flex items-center gap-3 border-t"
      style={{
        background: 'color-mix(in srgb, var(--bg-warm) 92%, transparent)',
        borderColor: 'var(--border-light)',
        backdropFilter: 'blur(3px)',
      }}
    >
      <div className="flex-1 min-w-0">
        <p className="font-sans text-[11.5px] truncate" style={{ color: 'var(--text-secondary)' }}>
          {detail}
          {witness.cdli_url && (
            <>
              {' · '}
              <a href={witness.cdli_url} target="_blank" rel="noreferrer" className="underline" style={{ color: 'var(--accent-rust)' }}>
                {t.viewOnCdli}
              </a>
            </>
          )}
        </p>
        <p className="font-sans text-[10.5px] mt-0.5" style={{ color: 'var(--text-faint)' }}>
          {t.witnessNotSource(corpus?.shortName || 'corpus')}
        </p>
      </div>
      {total > 1 && (
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={onPrev}
            aria-label={t.prevWitness}
            className="w-7 h-7 flex items-center justify-center border transition-colors hover:bg-[var(--bg-white)]"
            style={{ borderColor: 'var(--border-medium)', color: 'var(--text-secondary)' }}
          >
            <ChevronLeft size={14} />
          </button>
          <span className="font-sans text-[10.5px] tabular-nums px-1" style={{ color: 'var(--text-muted)' }}>
            {t.witnessCount(index + 1, total)}
          </span>
          <button
            type="button"
            onClick={onNext}
            aria-label={t.nextWitness}
            className="w-7 h-7 flex items-center justify-center border transition-colors hover:bg-[var(--bg-white)]"
            style={{ borderColor: 'var(--border-medium)', color: 'var(--text-secondary)' }}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  );
}

const LINE_WIDTH_CH = { narrow: 55, comfortable: 70, wide: 86 } as const;

/**
 * Whether a page's text sets a passage apart as a markdown blockquote.
 *
 * The transcription pass and the translation pass do not always agree: the
 * translation drops the block and runs the passage on as italics (measured
 * across 12 books, it never adds one the transcription lacks — it only ever
 * loses them, and in some books it loses every one). Rendering the block on
 * one side and not the other tells a reader the original set that passage
 * apart and the translation did not, which is not what happened.
 */
export function hasBlockquote(text?: string | null): boolean {
  return !!text && /^[ \t]*>/m.test(text);
}

/**
 * Reading text for one pane of one page — OCR or translation — rendered
 * through the production NotesRenderer pipeline (wrapper stripping, inline
 * gloss/term/margin tags, RTL, columns). Reading settings arrive as scale
 * factors over each variant's base size.
 */
export function ReaderProse({
  page, book, kind, settings, baseSize, suppressBlockquote = false,
}: {
  page: Page;
  book: Book;
  kind: 'ocr' | 'translation';
  settings: ReaderSettings;
  baseSize: number;
  /**
   * Render blockquotes as ordinary prose. Set when the two texts disagree
   * about a passage, so the panes stay in step: we withhold the treatment
   * rather than assert on one side something the other side never found.
   */
  suppressBlockquote?: boolean;
}) {
  // Esukhia pages (#5497) carry their e-text apparatus verbatim; the pane shows the block reading.
  const raw = kind === 'ocr' ? displayTranscription(page.ocr) : (page.translation?.data || '');
  const text = suppressBlockquote ? raw.replace(/^[ \t]*>[ \t]?/gm, '') : raw;
  const lang = kind === 'ocr' ? book.language : 'English';

  // Metered reader (#4357): the server withheld this page's text (beyond the
  // free sample, signed-out caller). Must come before the empty check — a
  // gated page IS empty, but "not transcribed yet" would be a lie.
  if (page.gated) {
    return <GatedPane page={page} />;
  }

  // Honest-unavailable (#4523): a transcription was ATTEMPTED but is not
  // reliably legible. Withhold BOTH panes (a translation of untrustworthy OCR
  // is untrustworthy too) and show the scan as authoritative. Must come before
  // the empty check — `data` is retained for provenance, so the pane is NOT
  // empty; rendering it would serve exactly the text we judged unreliable.
  if (page.ocr?.unreadable) {
    return <PaneEmptyState page={page} book={book} kind={kind} unreadable />;
  }

  // Withheld translation (#4523): the transcription beside this is GOOD and is
  // being shown — it is the English that came down, because it was made from an
  // older reading the re-OCR replaced. Only the translation pane; saying
  // "not transcribed yet" or "ready to translate" here would both be false, and
  // the OCR pane must keep rendering normally.
  // Only when there is no translation NOW: no translation writer clears the
  // marker, so a page re-translated after its withhold carries both, and the
  // new English must win (#5621; the /read view already checks text first).
  if (kind === 'translation' && page.translation_withheld && !text) {
    return <PaneEmptyState page={page} book={book} kind={kind} withheld />;
  }

  // An empty pane is several different situations wearing one sentence: a page
  // nobody has transcribed, a page transcribed but not translated, a blank
  // flyleaf. They call for different words and, for one of them, a way to ask
  // for the translation.
  if (!text) {
    return <PaneEmptyState page={page} book={book} kind={kind} />;
  }

  // Model text the book never carried (#5903). The pipeline's own marker is page
  // information, not English; a translation over a transcription with no text is
  // the model describing a plate or an endpaper, framed and labelled as such.
  // Display only — the stored text stays (page-counts reads the marker).
  const markerType = kind === 'translation' ? noContentMarkerType(text) : null;
  if (markerType) {
    return <NoTextPageLine pageType={markerType} />;
  }
  // A blank leaf's OCR is usually only the metadata envelope (<language>None</…>,
  // <scan-quality>), which the renderer hides, so the pane rendered as nothing
  // at all and read as broken (#1056). Say it is a blank page.
  if (kind === 'ocr' && isBlankLeaf(page)) {
    return <NoTextPageLine pageType="blank" />;
  }
  const ungrounded = kind === 'translation' && isUngroundedTranslation({ ocr: page.ocr, translation: { data: text } });

  const fontSize = Math.round(baseSize * settings.textScale * 10) / 10;

  return (
    <div
      className="prose-manuscript"
      data-reader-v2-typeface={settings.typeface}
      style={{
        ['--reader-font-size' as string]: `${fontSize}px`,
        ['--reader-line-height' as string]: settings.lineHeight,
        maxWidth: `${LINE_WIDTH_CH[settings.lineWidth]}ch`,
        marginInline: 'auto',
        color: 'var(--text-primary)',
        textWrap: 'pretty',
      }}
    >
      <NotesRenderer
        text={text}
        showMetadata={false}
        showNotes={settings.glosses}
        language={lang}
        columns={page.columns}
        pageType={page.page_type}
        ungrounded={ungrounded}
      />
    </div>
  );
}

export interface ScanUrls {
  display: string | null;
  thumb: string | null;
  native: string | null;
}

export function resolveScanUrls(page: Page): ScanUrls {
  const display = getPageDisplayUrl(page as unknown as Record<string, unknown>);
  const thumb = getPageThumbUrl(page as unknown as Record<string, unknown>);
  // Not raw archived_photo. That is the unprocessed original, so on a book
  // whose pages were split from spreads it is the WHOLE SPREAD: the scan
  // silently swapped to the neighbouring page's image past 1.5x zoom, in the
  // lightbox and in the download. getPageImageUrl('hires') applies the crop
  // and the bounded proxy the rest of the site uses.
  const native = getPageImageUrl(page as unknown as Record<string, unknown>, 'hires') || display;
  return { display, thumb, native };
}

// Fine steps, closely spaced where a facsimile actually gets read (a little
// over 100%) and opening up only past 2x.
export const SCAN_ZOOM_STEPS = [
  1, 1.05, 1.1, 1.15, 1.2, 1.3, 1.4, 1.5, 1.65, 1.8, 2, 2.3, 2.6, 3, 3.5, 4, 4.7, 5.3, 6,
];
export const SCAN_ZOOM_MAX = 6;

const LENS_SIZE = 220;

const NO_INSET = { x: 0, y: 0 } as const;

/**
 * Wheel zoom (#1336). The wheel over the scan zooms at any zoom level, so
 * one gesture always does one thing.
 *  - RATE: zoom per pixel of scroll, in log units. A mouse notch (~100px)
 *    is a 22% step; a slow trackpad stroke of ~300px is about 1.8x.
 *  - NOTCH_PX / STREAM_PX: one event counts for at most this much. A lone
 *    event (a mouse notch) may be a full step; an event in a fast stream (a
 *    trackpad, every ~16 ms) counts for at most 5%, so a flick zooms briskly
 *    but cannot leap.
 *  - FRAME: the most the zoom moves in one animation frame.
 *  - The momentum tail. After the fingers lift, a Mac keeps sending scroll
 *    events whose size only ever falls. From the gesture's largest event on,
 *    once TAIL_RUN events in a row have shrunk, every further event counts
 *    for what is left of TAIL_CAP, and everything since that largest event
 *    together adds at most TAIL_CAP (15%). Any event that grows again is
 *    fingers on the pad, and starts over. (The 200 ms "keep zooming while
 *    events arrive" rule of #1295 let the whole tail through: +52% measured
 *    on one ordinary stroke.)
 *  - GAP_MS: events further apart than this start a new gesture; STREAM_MS:
 *    events closer than this are a stream, not a notch.
 */
const WHEEL_ZOOM_RATE = 0.002;
const WHEEL_NOTCH_PX = 100;
const WHEEL_STREAM_PX = 25;
const WHEEL_STREAM_MS = 40;
const WHEEL_FRAME_LOG = Math.log(1.25);
const WHEEL_TAIL_RUN = 2;
const WHEEL_TAIL_CAP = Math.log(1.15);
const WHEEL_GAP_MS = 150;

/**
 * Where the page's leading edge goes on one axis after a zoom from z0 to z1
 * that keeps the point at `a` (pixels from the scroller's edge) still. L is
 * that edge relative to the scroller's visible edge (negative once scrolled
 * past), C the scroller's size, S0/S1 the page's size before/after, G the
 * bed the fitted page had on each side.
 *
 * The page may show at most G of bed beyond an edge, which is exactly what
 * an anchored zoom-in from the fitted page needs, so the point under the
 * pointer holds all the way. Zooming out, a page smaller than the pane is
 * also drawn back toward the centre in step with the zoom, so it arrives
 * centred at 100% instead of jumping there.
 */
function placeAfterZoom(L: number, a: number, C: number, S0: number, S1: number, z0: number, z1: number, G: number): number {
  let L1 = a - (a - L) * (S1 / S0);
  L1 = Math.min(Math.max(0, C - S1) + G, Math.max(Math.min(0, C - S1) - G, L1));
  if (z1 < z0 && S1 < C) {
    const c1 = (C - S1) / 2;
    const bound = z0 > 1 ? Math.abs(L - (C - S0) / 2) * Math.max(0, z1 - 1) / (z0 - 1) : 0;
    L1 = c1 + Math.max(-bound, Math.min(bound, L1 - c1));
  }
  return L1;
}

/** One axis of the scroller's content: the bed before the page, and the
 *  whole extent. Centred when fitted (or not yet placed by a zoom). */
function placeAxis(S: number, C: number, z: number, at?: { off: number; end: number }): { off: number; ext: number } {
  if (z <= 1 || !at) {
    const off = Math.max(0, (C - S) / 2);
    return { off, ext: Math.max(C, S) };
  }
  return { off: at.off, ext: Math.max(C, at.off + S + at.end) };
}

/**
 * The scan's look during a page turn. While the previous page's picture is
 * still on screen it is blurred and dimmed, after a short delay so a cached or
 * fast image never flickers; the new scan comes in sharp, at once.
 */
function scanTurnStyle(stale: boolean, brightness: number | undefined, covered = false): React.CSSProperties {
  const bright = brightness ? `brightness(${brightness})` : '';
  // The new page's thumbnail is showing in its place: hide the old scan
  // outright, so its outline cannot ghost behind a differently shaped page.
  if (stale && covered) return { filter: bright || undefined, opacity: 0, transition: 'none' };
  return stale
    ? {
        filter: `${bright} blur(8px) grayscale(0.4)`.trim(),
        opacity: 0.45,
        transition: 'filter 250ms ease 150ms, opacity 250ms ease 150ms',
      }
    : { filter: bright || undefined, opacity: 1, transition: 'none' };
}
const LENS_MAG_MIN = 1.5;
const LENS_MAG_MAX = 6;

/**
 * The scan surface.
 *
 * At 100% the page is fitted. Past that the pane becomes a scroller so a
 * reader can travel down an enlarged page beside the translation, and so the
 * scan has a real scrollTop to share with the text panes.
 *
 * Zoom is applied as a COMPOSITED TRANSFORM on the image, with an empty spacer
 * behind it carrying the scroll extent. Re-laying out a multi-megapixel image
 * on every gesture frame is what made pinching feel jumpy; scaling it does not
 * touch layout. Each zoom keeps the point under the cursor (or between the
 * fingers) pinned, so the page grows around what you were looking at instead
 * of leaping.
 */
export function ScanViewer({
  page, book, zoom, onZoomChange, lensOn = false, scrollRef, onScroll, fullRes = false,
  srcOverride, nativeSrcOverride, altOverride, onNaturalSize, onEdgePageTurn, wheelZooms = true, onMaxZoom,
  fitInset = NO_INSET,
}: {
  page: Page;
  book: Book;
  zoom: number;
  onZoomChange: (z: number) => void;
  /** Reading lens: off by default, toggled from the pane header. */
  lensOn?: boolean;
  /** Load the archived resolution from the start (the full-screen view) */
  fullRes?: boolean;
  /** The scroller, exposed so the reader can sync it with the text panes. */
  scrollRef?: React.RefObject<HTMLDivElement | null>;
  onScroll?: () => void;
  /**
   * Show this URL instead of the page's own image — a CDLI tablet-witness
   * photograph standing in for a scan that does not exist (#4350). Already
   * browser-loadable (an /api/image proxy URL, or a CSP-allowlisted host);
   * deliberately not routed through resolveScanUrls, which reads page fields
   * this synthetic image does not have.
   */
  srcOverride?: string;
  /** Higher-resolution companion to srcOverride, swapped in past 1.5× zoom
   *  and in the fullscreen view — same contract as display vs native. */
  nativeSrcOverride?: string;
  /** Alt text to pair with srcOverride — the default alt describes a scan. */
  altOverride?: string;
  /** Reports the loaded image's natural dimensions, so a parent can size its
   *  pane to the page's own shape (the mobile fit-to-width pane needs the
   *  aspect ratio, which only the loaded image knows). */
  onNaturalSize?: (size: { w: number; h: number }) => void;
  /** A zoomed touch-pan that runs PAST the scan's left/right edge and keeps
   *  going is a page turn (the photo-viewer convention). Without it a zoomed
   *  reader has no way to the next page short of zooming out first (#4385).
   *  Judged at finger-lift from the leftover travel, so drifting back before
   *  release cancels it. */
  onEdgePageTurn?: (dir: 'next' | 'prev') => void;
  /** A plain two-finger scroll / mouse wheel zooms at the cursor, at any
   *  zoom level (the map and image-viewer convention). Off where the scan
   *  sits inside a scrolling column, or the reader switched the scan header
   *  to Scroll: then the wheel pans a zoomed scan natively. A pinch zooms
   *  either way (#1336). */
  wheelZooms?: boolean;
  /** Bed left around the fitted page, per side, inside the scroller. Kept
   *  inside rather than as the parent's padding so the scroller is the same
   *  size at every zoom: a padding dropped on zoom re-fitted the page and
   *  moved the point under the pointer on the first step. */
  fitInset?: { x: number; y: number };
  /** Reports how far this page can usefully zoom (see maxZoom), so the
   *  parent's + button can stop there too. */
  onMaxZoom?: (max: number) => void;
}) {
  const t = getReaderStrings(useLocale()).panes;
  const resolved = resolveScanUrls(page);
  const display = srcOverride ?? resolved.display;
  const native = nativeSrcOverride ?? srcOverride ?? resolved.native;
  const localRef = useRef<HTMLDivElement>(null);
  const containerRef = scrollRef ?? localRef;
  const spacerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const dragRef = useRef<{ x: number; y: number; left: number; top: number; handedY?: number; edgeX?: number } | null>(null);
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null);
  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const [dragging, setDragging] = useState(false);
  const [lens, setLens] = useState<{ x: number; y: number; bgX: number; bgY: number; bgW: number; bgH: number } | null>(null);
  // The lens has its own magnification, dialled with the wheel while it is up.
  const [lensMag, setLensMag] = useState(2.4);
  const lastLensPoint = useRef<{ x: number; y: number } | null>(null);

  // The page's frame (#5876): where the page sits inside a scan that also
  // shows the dark scanner bed around it. The scan is shown cropped to it and
  // never rewritten; the frame applies only to an image of the shape it was
  // measured on, so a provider master framed differently shows whole.
  const storedFrame = srcOverride ? null : usablePageFrame((page as unknown as { page_frame?: unknown }).page_frame);
  const appliedFrame = useRef<PageFrame | null>(null);
  const clipRef = useRef<HTMLDivElement>(null);

  // Size the page takes at 100% (contained in the pane). Zoom multiplies it.
  // `natural` is the FRAMED size when a frame applies.
  // cw/ch: the scroller's own size, which the page is placed in.
  const [fit, setFit] = useState<{ w: number; h: number; cw: number; ch: number; frame: PageFrame | null } | null>(null);
  const fitRef = useRef(fit);
  fitRef.current = fit;
  const insetRef = useRef(fitInset);
  insetRef.current = fitInset;
  const natural = useRef<{ w: number; h: number } | null>(null);
  const measure = () => {
    const c = containerRef.current;
    const n = natural.current;
    if (!c || !n || !n.w || !n.h) return;
    const { x: ix, y: iy } = insetRef.current;
    const cw = c.clientWidth;
    const ch = c.clientHeight;
    const s = Math.min(Math.max(1, cw - 2 * ix) / n.w, Math.max(1, ch - 2 * iy) / n.h);
    setFit({ w: Math.max(1, Math.round(n.w * s)), h: Math.max(1, Math.round(n.h * s)), cw, ch, frame: appliedFrame.current });
  };
  // Which page's scan is actually painted. The <img> is reused across page
  // turns, and a browser keeps showing the OLD picture until the new src has
  // fully downloaded — on a slow connection the new text sat beside the
  // previous page's scan for seconds, reading as the wrong image. While the
  // two disagree the old scan is blurred and dimmed (see `staleScan`), so it
  // reads as "loading", not as this page. null until the first image lands:
  // a landing has no old picture to disguise.
  const [paintedFor, setPaintedFor] = useState<string | null>(null);
  const staleScan = paintedFor !== null && paintedFor !== page.id;
  // Progressive turn: while the new scan downloads, show the NEW page's
  // 150px thumbnail scaled up to page size. The page strip has usually
  // fetched it already, so the right page appears at once, soft, and
  // sharpens when the full scan lands. Until the thumbnail itself is in, the
  // blurred old scan stays as the fallback. Not while zoomed: the placeholder
  // fills the pane at 100% and would not line up with a zoomed page.
  const thumbSrc = srcOverride ? null : resolved.thumb;
  const [thumbReady, setThumbReady] = useState<string | null>(null);
  const showThumb = staleScan && !!thumbSrc && zoom <= 1;
  const thumbShown = showThumb && thumbReady === thumbSrc;
  const takeNatural = (nw: number, nh: number) => {
    setPaintedFor(page.id);
    const f = frameForImage(storedFrame, nw, nh);
    appliedFrame.current = f;
    natural.current = f ? { w: nw * f.w, h: nh * f.h } : { w: nw, h: nh };
    noteLoaded(natural.current.w);
    onNaturalSize?.(natural.current);
    measure();
  };
  useEffect(() => {
    const c = containerRef.current;
    if (!c || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(c);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containerRef]);

  // A cached image is already complete before React attaches onLoad, so that
  // event never fires and the viewer would sit there unable to size itself —
  // which silently disabled zoom entirely on a warm CDN. Read it directly too.
  useEffect(() => {
    const el = imgRef.current;
    if (el?.complete && el.naturalWidth) takeNatural(el.naturalWidth, el.naturalHeight);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page.id]);

  // On a landing, report the page's shape as soon as the browser has read the
  // image header, not when the last byte arrives: the desktop reader arranges
  // its panes by that shape (#5352), and waiting for the whole scan left the
  // wrong arrangement on screen for the length of the download. First image
  // only. On a page turn the element still answers with the PREVIOUS page's
  // dimensions until the new header is in, so there onLoad stays the signal.
  useEffect(() => {
    const el = imgRef.current;
    if (!el || el.complete) return;
    let frame = 0;
    const deadline = Date.now() + 10_000;
    const poll = () => {
      if (natural.current) return;
      if (el.naturalWidth && el.naturalHeight) {
        takeNatural(el.naturalWidth, el.naturalHeight);
        return;
      }
      if (Date.now() < deadline) frame = requestAnimationFrame(poll);
    };
    frame = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const zoomed = zoom > 1;
  const [nativeFailed, setNativeFailed] = useState<string | null>(null);

  // Zoom stops where the scan runs out of pixels: one image pixel per screen
  // pixel of the fitted page. Past that the page only gets blurrier, which a
  // reader takes for a bad scan. Measured from the widest image this page has
  // loaded, so the cap rises once the high-res copy swaps in past 1.5x; never
  // below 2x, so a small scan can still be enlarged a little.
  // Keyed by page rather than reset in an effect: the cached-image effect
  // above records the new page's width first, and a reset would wipe it.
  const [sharpest, setSharpest] = useState<{ id: string; w: number }>({ id: '', w: 0 });
  const sharpestW = sharpest.id === page.id ? sharpest.w : 0;
  const noteLoaded = (w: number) => setSharpest(prev =>
    prev.id === page.id ? (w > prev.w ? { id: page.id, w } : prev) : { id: page.id, w });
  const maxZoom = fit && sharpestW
    ? Math.min(SCAN_ZOOM_MAX, Math.max(2, Math.round((sharpestW / fit.w) * 100) / 100))
    : SCAN_ZOOM_MAX;
  const maxZoomRef = useRef(maxZoom);
  maxZoomRef.current = maxZoom;
  useEffect(() => { onMaxZoom?.(maxZoom); }, [maxZoom, onMaxZoom]);
  // Zoom set from outside (the header's steps) is pulled back to the cap.
  useEffect(() => {
    if (zoom > maxZoom + 0.001) onZoomChange(maxZoom);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, maxZoom]);

  // Where a zoomed page sits on an axis it does not fill (see placeAxis).
  // Without it a page narrower than the pane stayed centred while it grew,
  // so the point under the pointer slid away until the page filled the pane.
  type Bed = { off: number; end: number };
  const [drift, setDrift] = useState<{ x: Bed; y: Bed } | null>(null);
  const axisX = fit ? placeAxis(fit.w * zoom, fit.cw, zoom, drift?.x) : null;
  const axisY = fit ? placeAxis(fit.h * zoom, fit.ch, zoom, drift?.y) : null;
  const placeX = axisX?.off ?? 0;
  const placeY = axisY?.off ?? 0;
  // The placement and scroll as of the last commit: a zoom from outside is
  // planned from where the page WAS, and by the time its layout effect runs
  // the browser may already have clamped scrollTop to the new extent.
  const placed = useRef({ x: 0, y: 0 });
  const lastScroll = useRef({ left: 0, top: 0 });

  /** Page edges after a zoom z0 → z1 that holds the client point `anchor`
   *  (default: the middle of the pane), from the page's last position. */
  const planZoom = (z0: number, z1: number, from: { x: number; y: number; left: number; top: number }, anchor?: { x: number; y: number }) => {
    const c = containerRef.current;
    const f = fitRef.current;
    if (!c || !f) return null;
    const r = c.getBoundingClientRect();
    const ax = anchor ? anchor.x - r.left : f.cw / 2;
    const ay = anchor ? anchor.y - r.top : f.ch / 2;
    const gx = Math.max(0, (f.cw - f.w) / 2);
    const gy = Math.max(0, (f.ch - f.h) / 2);
    return {
      x: placeAfterZoom(from.x - from.left, ax, f.cw, f.w * z0, f.w * z1, z0, z1, gx),
      y: placeAfterZoom(from.y - from.top, ay, f.ch, f.h * z0, f.h * z1, z0, z1, gy),
      sx: f.w * z1, sy: f.h * z1, cw: f.cw, ch: f.ch,
    };
  };
  // Edges → the bed before and after the page on each axis, plus the scroll.
  const commitPlan = (p: { x: number; y: number; sx: number; sy: number; cw: number; ch: number }) => {
    pendingScroll.current = { left: Math.max(0, -p.x), top: Math.max(0, -p.y) };
    setDrift({
      x: { off: Math.max(0, p.x), end: Math.max(0, p.cw - (p.x + p.sx)) },
      y: { off: Math.max(0, p.y), end: Math.max(0, p.ch - (p.y + p.sy)) },
    });
  };

  // Scroll offsets computed alongside a zoom change, applied before paint so
  // the anchored point does not visibly move.
  const pendingScroll = useRef<{ left: number; top: number } | null>(null);
  const prevZoom = useRef(zoom);
  useLayoutEffect(() => {
    const c = containerRef.current;
    const z0 = prevZoom.current;
    const k = zoom / z0;
    prevZoom.current = zoom;
    if (!c || k === 1) return;
    if (!pendingScroll.current) {
      // Zoom arrived from outside (the header's +/- buttons own the state), so
      // hold what is in the middle of the pane. Without this the page appears
      // to leap on every press.
      const edges = planZoom(z0, zoom, { ...placed.current, ...lastScroll.current });
      if (edges) commitPlan(edges);
    }
    const p = pendingScroll.current;
    if (p) {
      pendingScroll.current = null;
      c.scrollLeft = p.left;
      c.scrollTop = p.top;
      lastScroll.current = { left: c.scrollLeft, top: c.scrollTop };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [zoom, containerRef]);
  useLayoutEffect(() => { placed.current = { x: placeX, y: placeY }; });

  /**
   * Change zoom while pinning `anchor` (a client point) in place.
   *
   * Everything is read live rather than from the render closure: this runs
   * inside a rAF, by which point several more wheel or pointer events may have
   * arrived, and computing k against a stale zoom is what left the anchor
   * drifting.
   */
  const applyZoom = (next: number, anchor?: { x: number; y: number }) => {
    const current = prevZoom.current;
    const clamped = Math.min(maxZoomRef.current, Math.max(1, Math.round(next * 1000) / 1000));
    if (Math.abs(clamped - current) < 0.002) return;
    const c = containerRef.current;
    if (c) {
      const edges = planZoom(current, clamped, { ...placed.current, left: c.scrollLeft, top: c.scrollTop }, anchor);
      if (edges) commitPlan(edges);
    }
    onZoomChange(clamped);
  };

  // One zoom update per frame: pinch and trackpad both fire far faster than
  // the screen refreshes, and coalescing them is most of the smoothness. The
  // queued target compounds, so events sharing a frame all count.
  const frame = useRef<number | null>(null);
  const queued = useRef<{ z: number; anchor?: { x: number; y: number } } | null>(null);
  const queueBase = () => queued.current?.z ?? prevZoom.current;
  const queueZoom = (z: number, anchor?: { x: number; y: number }) => {
    queued.current = { z, anchor };
    if (frame.current != null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const q = queued.current;
      queued.current = null;
      if (q) applyZoom(q.z, q.anchor);
    });
  };
  useEffect(() => () => { if (frame.current != null) cancelAnimationFrame(frame.current); }, []);
  // A wheel step in log-zoom units, never more than WHEEL_FRAME_LOG away from
  // the zoom on screen: events sharing a frame compound up to that and no
  // further, so a flick cannot run the page to its limit in one frame.
  const queueWheelZoom = (logStep: number, anchor: { x: number; y: number }) => {
    const cur = prevZoom.current;
    const z = Math.min(cur * Math.exp(WHEEL_FRAME_LOG), Math.max(cur * Math.exp(-WHEEL_FRAME_LOG), queueBase() * Math.exp(logStep)));
    queueZoom(z, anchor);
  };

  // Plain function: the ref it closes over can arrive as a prop, which the
  // React Compiler cannot memoize manually.
  const updateLens = (clientX: number, clientY: number, mag = lensMag) => {
    const img = imgRef.current;
    const container = containerRef.current;
    if (!img || !container) return;
    // A framed scan overhangs its clip: the lens follows what is visible, but
    // magnifies from the whole image, whose rect it is positioned against.
    const r = img.getBoundingClientRect();
    const seen = (fit?.frame && clipRef.current ? clipRef.current : img).getBoundingClientRect();
    if (clientX < seen.left || clientX > seen.right || clientY < seen.top || clientY > seen.bottom) {
      setLens(null);
      return;
    }
    lastLensPoint.current = { x: clientX, y: clientY };
    const cr = container.getBoundingClientRect();
    const relX = (clientX - r.left) / r.width;
    const relY = (clientY - r.top) / r.height;
    setLens({
      x: clientX - cr.left,
      y: clientY - cr.top,
      bgW: r.width * mag,
      bgH: r.height * mag,
      bgX: -(relX * r.width * mag - LENS_SIZE / 2),
      bgY: -(relY * r.height * mag - LENS_SIZE / 2),
    });
  };

  /**
   * Wheel, depending on what is on:
   * lens up        → dial the lens's magnification (what a loupe's focus does)
   * ctrl/⌘         → zoom the scan, which is what a trackpad pinch sends
   * vertical wheel → zoom the scan around the pointer, in and out, at ANY zoom
   *                  level (when wheelZooms, and never inside a partner's
   *                  iframe: there the wheel has to scroll the host page).
   *                  The same gesture used to zoom a fitted page and pan a
   *                  zoomed one, which read as "all confused" (Derek,
   *                  2026-11-29, #1336). Panning is the scan header's Scroll
   *                  switch (wheelZooms off), and drag pans in both.
   * otherwise      → nothing, so a sideways or shift-scroll pans natively,
   *                  and with wheelZooms off the wheel pans a zoomed page
   */
  // The gesture in flight: when its last event came and how big it was, how
  // many events in a row have shrunk (the momentum signature), and the zoom
  // (log units) spent since the gesture's largest event.
  const wheelGesture = useRef({ at: -Infinity, prev: 0, run: 0, tail: 0 });
  const onWheel = (e: WheelEvent) => {
    if (lensOn && !zoomed) {
      e.preventDefault();
      const next = Math.min(LENS_MAG_MAX, Math.max(LENS_MAG_MIN, lensMag * Math.exp(-e.deltaY * 0.0022)));
      setLensMag(next);
      const at = lastLensPoint.current;
      if (at) updateLens(at.x, at.y, next);
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      // Scale by the actual delta so a trackpad pinch tracks the fingers
      // instead of stepping by a fixed factor per event. The coefficient is
      // deliberately small: a pinch fires dozens of events per second, so
      // anything punchier runs the page to 600% in half a gesture.
      queueWheelZoom(-e.deltaY * 0.0025, { x: e.clientX, y: e.clientY });
      return;
    }
    const framed = typeof window !== 'undefined' && window.self !== window.top;
    if (!wheelZooms || framed || e.shiftKey || e.deltaY === 0 || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    e.preventDefault();
    // Scroll deltas run larger than pinch deltas (a mouse notch is ~100px,
    // in line mode ~3 lines), so normalise to pixels and cap each event.
    const px = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
    const g = wheelGesture.current;
    const now = e.timeStamp || performance.now();
    const gap = now - g.at;
    const mag = Math.abs(px);
    const fresh = gap > WHEEL_GAP_MS || Math.sign(px) !== Math.sign(g.prev);
    // Growing (or a new gesture): fingers on the pad, not a tail.
    const grew = fresh || mag > Math.abs(g.prev);
    if (grew) { g.run = 0; g.tail = 0; } else if (mag < Math.abs(g.prev)) g.run += 1;
    g.at = now;
    g.prev = px;
    const cap = !fresh && gap < WHEEL_STREAM_MS ? WHEEL_STREAM_PX : WHEEL_NOTCH_PX;
    let step = Math.max(-cap, Math.min(cap, px)) * WHEEL_ZOOM_RATE;
    if (!grew) {
      // After the largest event: the tail, once it has shown itself, only
      // gets what is left of the cap, counting what it already spent.
      if (g.run >= WHEEL_TAIL_RUN) step *= Math.max(0, 1 - g.tail / WHEEL_TAIL_CAP);
      g.tail += Math.abs(step);
    }
    if (step !== 0) queueWheelZoom(-step, { x: e.clientX, y: e.clientY });
  };
  // React attaches wheel listeners as passive, so preventDefault there is
  // ignored and the browser page-zooms or scrolls along with us. Bind it
  // natively; the ref keeps the listener on the latest render's closure.
  const onWheelRef = useRef(onWheel);
  onWheelRef.current = onWheel;
  useEffect(() => {
    const c = containerRef.current;
    if (!c) return;
    const h = (e: WheelEvent) => onWheelRef.current(e);
    c.addEventListener('wheel', h, { passive: false });
    return () => c.removeEventListener('wheel', h);
  }, [containerRef]);

  // A new page starts at the top of the scan. This touches the DOM, so it
  // belongs in an effect rather than in the render pass.
  useEffect(() => {
    containerRef.current?.scrollTo({ top: 0, left: 0 });
  }, [page.id, containerRef]);

  const onPointerDown = (e: React.PointerEvent) => {
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = Array.from(pointers.current.values());
      pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: prevZoom.current };
      dragRef.current = null;
      setDragging(false);
      return;
    }
    if (zoomed) {
      const el = containerRef.current;
      if (el) {
        (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
        dragRef.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
        setDragging(true);
      }
      return;
    }
    if (lensOn && e.pointerType !== 'mouse') updateLens(e.clientX, e.clientY);
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (pointers.current.has(e.pointerId)) {
      pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    // Two fingers: pinch continuously, anchored between them.
    if (pointers.current.size === 2 && pinchRef.current) {
      const [a, b] = Array.from(pointers.current.values());
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      queueZoom(pinchRef.current.zoom * (dist / pinchRef.current.dist), {
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
      });
      return;
    }
    const d = dragRef.current;
    const el = containerRef.current;
    if (d && el) {
      const wantLeft = d.left - (e.clientX - d.x);
      el.scrollLeft = wantLeft;
      // Travel past the horizontal edge accrues toward a page turn, judged
      // at finger-lift (onPointerUp). Only the LAST value counts, so easing
      // back before release cancels the turn.
      if (e.pointerType === 'touch') d.edgeX = wantLeft - el.scrollLeft;
      const wantTop = d.top - (e.clientY - d.y);
      el.scrollTop = wantTop;
      // A zoomed pan that runs past the scan's top or bottom edge hands the
      // leftover travel to the mobile column scroller. Without this the scan
      // (most of a phone screen, touchAction none) traps every vertical drag,
      // and the translation below is only reachable from the sliver of
      // non-scan UI (#4385). handedY tracks what was already passed on, so
      // reversing the finger takes it back before the scan pans again.
      if (e.pointerType === 'touch') {
        const leftover = wantTop - el.scrollTop;
        const delta = leftover - (d.handedY ?? 0);
        if (delta !== 0) {
          const outer = el.closest<HTMLElement>('main[data-reader-panels-container]');
          if (outer) {
            outer.scrollTop += delta;
            d.handedY = leftover;
          }
        }
      }
      return;
    }
    // The lens tracks the cursor on a desk and the finger on a phone. Touch
    // pointermove only fires during contact, so no extra gating is needed.
    if (lensOn && !zoomed) updateLens(e.clientX, e.clientY);
    else if (lens) setLens(null);
  };

  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinchRef.current = null;
    const d = dragRef.current;
    // A zoomed pan that ended a deliberate distance past the left/right edge
    // is a page turn — the photo-viewer convention, and otherwise a zoomed
    // reader has no way forward short of zooming out first (#4385).
    if (d && e.pointerType === 'touch' && onEdgePageTurn && Math.abs(d.edgeX ?? 0) > 80) {
      onEdgePageTurn((d.edgeX ?? 0) > 0 ? 'next' : 'prev');
    }
    dragRef.current = null;
    setDragging(false);
    if (e.pointerType !== 'mouse') setLens(null);
  };

  const alt = altOverride ?? t.scanAlt(page.page_number, book.display_title || book.title);
  if (!display) {
    // Words, not a bare block: a silent placeholder reads as an image that
    // failed to load, when the truth is that no image exists (#4350).
    return (
      <div className="h-full w-full flex items-center justify-center">
        <div
          className="h-[80%] flex items-center justify-center px-6 text-center"
          style={{ aspectRatio: '0.68', background: 'color-mix(in srgb, var(--bg-warm) 80%, var(--bg-dark))' }}
        >
          <span className="font-sans text-[12px] leading-relaxed" style={{ color: 'var(--text-faint)' }}>
            {t.noFacsimile}
          </span>
        </div>
      </div>
    );
  }
  const brightness = (page as unknown as { display_brightness?: number }).display_brightness;
  // The hi-res copy can live on a provider (IA's master, #5679); if it fails
  // to load, stay on the display copy rather than show a broken image.
  const useNative = (fullRes || zoom > 1.5) && native && nativeFailed !== native;
  const src = useNative ? native : display;

  return (
    <div
      ref={containerRef}
      onScroll={() => {
        const c = containerRef.current;
        if (c) lastScroll.current = { left: c.scrollLeft, top: c.scrollTop };
        onScroll?.();
      }}
      className="relative h-full w-full select-none"
      style={{
        display: 'grid',
        // "safe" matters: an overflowing item centred the normal way is pushed
        // off both edges, which puts the top of an enlarged page out of reach
        // and shifts the origin the zoom anchor is measured from.
        placeItems: 'safe center',
        overflow: zoomed ? 'auto' : 'hidden',
        cursor: zoomed ? (dragging ? 'grabbing' : 'grab') : (lensOn ? 'crosshair' : 'default'),
        // Capture touch only while the scan is interactive, so a drag over a
        // fitted page still scrolls the mobile column and swipes pages.
        // pan-x pan-y, NOT auto: auto lets the browser claim a two-finger
        // gesture for NATIVE viewport zoom — it pointercancels our pinch
        // mid-flight (the scan double-zooms), and afterwards swipes pan the
        // zoomed viewport instead of reaching the reader at all, which is
        // "you can't get to the next page after zooming" (#4385). pan-x pan-y
        // keeps one-finger scrolling native and routes two fingers to us.
        touchAction: zoomed || lensOn ? 'none' : 'pan-x pan-y',
        // Only while it can actually be panned. `overflow: hidden` still makes
        // this a scroll container, so containing the overscroll on a fitted
        // page swallowed every vertical drag over the scan instead of passing
        // it up to the mobile column — and the scan is most of a phone screen,
        // so the page read as unscrollable until you found the text below it.
        overscrollBehavior: zoomed ? 'contain' : 'auto',
        // A pan surface, like a map: and a classic scrollbar appearing on the
        // first zoom step would shrink the scroller and re-fit the page.
        scrollbarWidth: 'none',
      }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      // The pointer map can wedge: a missed pointerup after a pinch leaves a
      // stale entry, every later touch then reads as a second pinch finger,
      // and panning freezes until remount. The touch stream carries the
      // authoritative remaining-contact list — an empty one clears the map.
      onTouchEnd={e => { if (e.touches.length === 0) { pointers.current.clear(); pinchRef.current = null; } }}
      onTouchCancel={e => { if (e.touches.length === 0) { pointers.current.clear(); pinchRef.current = null; } }}
      onPointerLeave={() => { if (!dragRef.current) setLens(null); }}
      onDoubleClick={e => applyZoom(zoomed ? 1 : 2, { x: e.clientX, y: e.clientY })}
    >
      {/* Empty spacer carries the scroll extent; the image only composites. */}
      <div
        ref={spacerRef}
        className="relative"
        style={fit
          // At least the scroller's size, so the page can sit anywhere in it
          // (placeX/placeY) while it is smaller than the pane.
          ? { width: axisX?.ext, height: axisY?.ext }
          : { width: '100%', height: '100%', padding: `${fitInset.y}px ${fitInset.x}px` }}
      >
        {fit?.frame ? (
          // Framed: a page-sized clip carries the zoom and the shadow; the
          // whole scan sits inside it, offset so only the page shows.
          <div
            ref={clipRef}
            className="absolute top-0 left-0 overflow-hidden"
            style={{
              width: fit.w,
              height: fit.h,
              transform: `translate(${placeX}px, ${placeY}px) scale(${zoom})`,
              transformOrigin: '0 0',
              willChange: 'transform',
              boxShadow: '0 18px 40px -18px rgba(43, 34, 21, 0.55)',
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              ref={imgRef}
              src={src}
              alt={alt}
              draggable={false}
              onError={() => { if (src === native && native !== display) setNativeFailed(native); else setPaintedFor(page.id); }}
              onLoad={e => {
                const el = e.currentTarget;
                takeNatural(el.naturalWidth, el.naturalHeight);
              }}
              className="absolute max-w-none"
              style={{
                ...framedImageBox(fit.w, fit.h, fit.frame),
                ...scanTurnStyle(staleScan, brightness, thumbShown),
              }}
            />
          </div>
        ) : (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={imgRef}
            src={src}
            alt={alt}
            draggable={false}
            onError={() => { if (src === native && native !== display) setNativeFailed(native); else setPaintedFor(page.id); }}
            onLoad={e => {
              const el = e.currentTarget;
              takeNatural(el.naturalWidth, el.naturalHeight);
            }}
            className={fit ? 'absolute top-0 left-0' : 'max-h-full max-w-full object-contain'}
            style={{
              width: fit ? fit.w : undefined,
              height: fit ? fit.h : undefined,
              transform: fit ? `translate(${placeX}px, ${placeY}px) scale(${zoom})` : undefined,
              transformOrigin: '0 0',
              // No transition: the scroll compensation that keeps the anchored
              // point still is applied instantly, so an eased transform would
              // slide out of step with it and read as a wobble.
              willChange: 'transform',
              boxShadow: '0 18px 40px -18px rgba(43, 34, 21, 0.55)',
              ...scanTurnStyle(staleScan, brightness, thumbShown),
            }}
          />
        )}
      </div>
      {showThumb && thumbSrc && (
        <div aria-hidden="true" className="absolute pointer-events-none" style={{ inset: `${fitInset.y}px ${fitInset.x}px`, opacity: thumbShown ? 1 : 0 }}>
          <FramedImg
            key={thumbSrc}
            frame={pageImageFrame(page as unknown as Parameters<typeof pageImageFrame>[0], thumbSrc)}
            fit="contain"
            src={thumbSrc}
            alt=""
            draggable={false}
            decoding="async"
            // Ahead of the neighbour-scan warm-ups sharing a slow link.
            fetchPriority="high"
            onLoad={() => setThumbReady(thumbSrc)}
            className="absolute inset-0 h-full w-full object-contain"
            // A 150px image blown up to page size: a touch of blur hides the
            // JPEG blocks so it reads as "coming into focus", not as damage.
            style={{ filter: `${brightness ? `brightness(${brightness}) ` : ''}blur(1.5px)` }}
          />
        </div>
      )}
      {lens && lensOn && !zoomed && (
        <div
          aria-hidden="true"
          className="absolute pointer-events-none border"
          style={{
            width: LENS_SIZE,
            height: LENS_SIZE,
            left: lens.x - LENS_SIZE / 2,
            top: lens.y - LENS_SIZE / 2,
            borderColor: 'var(--border-medium)',
            boxShadow: '0 12px 32px -12px rgba(30,20,8,0.5)',
            // The lens magnifies the ALREADY-LOADED display image (the full-res
            // source can take seconds on first hover and reads as a blank box).
            background: `var(--bg-warm) url(${JSON.stringify(src)}) no-repeat`,
            backgroundSize: `${lens.bgW}px ${lens.bgH}px`,
            backgroundPosition: `${lens.bgX}px ${lens.bgY}px`,
          }}
        >
          {/* Its own magnification, so dialling it with the wheel is legible */}
          <span
            className="absolute bottom-0 right-0 px-1.5 py-0.5 font-sans text-[10px] tabular-nums"
            style={{ background: 'rgba(20,16,12,0.72)', color: '#fdfcf9' }}
          >
            {lensMag.toFixed(1)}×
          </span>
        </div>
      )}
    </div>
  );
}

/**
 * One button vocabulary for every control on the ink bar: the book title, the
 * view toggles, the pager. They had drifted into three different treatments
 * (two heights, two border strengths, hover on some and not others), which is
 * why a row of controls that do comparable things did not read as a set.
 *
 * The shape is fixed here and the state is the only thing that varies. Idle
 * sits back, hover brings the fill and the label up together, and the pressed
 * state goes brighter still with a full-strength border, so the three levels
 * are legible without any of them shouting.
 */
export const BAR_CONTROL =
  'h-9 flex items-center justify-center border font-sans text-[13px] whitespace-nowrap '
  + 'transition-[background-color,border-color,color] duration-150 ease-out '
  + 'hover:bg-[rgba(253,252,249,0.13)] hover:text-[#fdfcf9] hover:border-[rgba(253,252,249,0.28)] '
  + 'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[rgba(253,252,249,0.5)] focus-visible:ring-offset-0';

/** Idle and pressed fills for `BAR_CONTROL`. */
export function barControlStyle(on = false) {
  return {
    borderColor: on ? onInk(0.32) : onInk(0.16),
    background: on ? onInk(0.16) : onInk(0.06),
    color: on ? '#fdfcf9' : onInk(0.62),
  } as const;
}

/**
 * Modal plumbing shared by the reader's two dialogs (the site menu and the
 * full-screen scan). Both declared `aria-modal="true"` and did none of what
 * that promises: focus stayed on a button the dialog had just hidden from
 * assistive technology, Tab walked out into the reader behind, and closing
 * dropped focus on `<body>` so a keyboard reader lost their place entirely.
 *
 * Also stamps `data-reader-modal-open` on the document, which is how the
 * hook's arrow-key handler knows not to turn the page underneath an open
 * dialog.
 */
export function useDialogFocus(
  ref: React.RefObject<HTMLElement | null>,
  onClose: () => void,
) {
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const root = ref.current;
    const sel = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

    // Focus the first control rather than the container: a container with
    // tabindex reads as an empty group before the reader hears anything useful.
    root?.querySelector<HTMLElement>(sel)?.focus();

    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); return; }
      if (e.key !== 'Tab' || !root) return;
      const items = Array.from(root.querySelectorAll<HTMLElement>(sel))
        .filter(el => el.offsetParent !== null || el === document.activeElement);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }

    document.documentElement.setAttribute('data-reader-modal-open', '');
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.documentElement.removeAttribute('data-reader-modal-open');
      opener?.focus?.();
    };
  }, [ref, onClose]);
}

/** Adjoining multi-toggle group on the ink bar (Scan / OCR / English). */
export function ViewToggleGroup({
  views, onToggle, compact = false, showTranslit = false,
}: {
  views: { scan: boolean; ocr: boolean; en: boolean; translit: boolean };
  onToggle: (key: 'scan' | 'ocr' | 'en' | 'translit') => void;
  compact?: boolean;
  /** Offer the romanisation chip — only for books in a non-Latin script. */
  showTranslit?: boolean;
}) {
  const t = getReaderStrings(useLocale()).panes;
  const items: Array<{ key: 'scan' | 'ocr' | 'en' | 'translit'; label: string }> = [
    { key: 'scan', label: t.viewScan },
    { key: 'ocr', label: t.viewOcr },
    ...(showTranslit ? [{ key: 'translit' as const, label: t.viewRoman }] : []),
    { key: 'en', label: t.viewEnglish },
  ];
  return (
    <div className="flex" role="group" aria-label={t.visiblePanesAria}>
      {items.map((it, i) => {
        const on = views[it.key];
        return (
          <button
            key={it.key}
            type="button"
            aria-pressed={on}
            onClick={() => onToggle(it.key)}
            className={`${BAR_CONTROL} ${compact ? 'px-2.5' : 'px-3'}`}
            style={{ ...barControlStyle(on), marginLeft: i === 0 ? 0 : -1 }}
          >
            {it.label}
          </button>
        );
      })}
    </div>
  );
}

/** Theme attribute value for the reader root — reuses the existing reader themes. */
export function themeAttr(theme: ReaderSettings['theme']): string | undefined {
  if (theme === 'sepia') return 'sepia';
  if (theme === 'dark') return 'night';
  return undefined;
}

/** Book byline under the title in the top bars. */
export function bookByline(book: Book): string {
  const parts = [book.author, displayPublished(book.published)].filter(Boolean);
  return parts.join(' · ');
}
