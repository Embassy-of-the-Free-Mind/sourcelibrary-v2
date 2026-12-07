'use client';

import { useState } from 'react';
import { usePathname } from 'next/navigation';
import { AuthCheck } from '@/components/auth/AuthCheck';
import { useIsEmbedded } from '@/hooks/useEmbedContext';
import { useStableSession } from '@/hooks/useStableSession';
import { shouldShowTranslationRequestCta } from '@/lib/translation-request-cta';
import type { StoredTranslationState } from '@/lib/translation-completeness';
import { translationPaneEmptyState } from '@/lib/translation-pane-state';
import { useLocale } from '@/lib/i18n';
import { getReaderStrings } from '@/lib/reader-strings';
import type { Book, Page } from '@/lib/types';
import { CapsLabel } from './ReaderV2Bits';
import NotesRenderer, { formatPageTypeLabel } from '@/components/reader/NotesRenderer';

// Restores the distinct empty states the old TranslationEditor pane had
// (src/components/pipeline/TranslationEditor.tsx, ~L2104-2239) that the v2
// redesign collapsed into one flat italic line for every role and every
// reason. See that file's comments for the incident history behind the
// wording choices reproduced here (#2835, #3653-adjacent — 704 visible
// books have no OCR at all, so "not transcribed" is a public-facing state,
// not an operator one).

const actionButtonClass =
  'inline-flex items-center gap-2 h-9 px-3 border font-sans text-[12.5px] transition-opacity hover:opacity-85 disabled:opacity-50';
const actionButtonStyle: React.CSSProperties = {
  background: 'var(--text-primary)',
  color: 'var(--bg-cream)',
  borderColor: 'var(--text-primary)',
};

function EmptyPane({
  label,
  body,
  children,
}: {
  label: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="font-sans text-[13px] max-w-xs" style={{ color: 'var(--text-secondary)' }}>
      <CapsLabel className="block mb-1.5" style={{ color: 'var(--text-muted)' }}>
        {label}
      </CapsLabel>
      <p className="mb-3" style={{ color: 'var(--text-faint)' }}>
        {body}
      </p>
      {children}
    </div>
  );
}

/**
 * Metered reader (#4357): pane content for a page whose text the server
 * withheld (page.gated — beyond the book's free sample, signed-out caller).
 * The scan pane stays live; this renders where the transcription/translation
 * would be. Deliberately NOT the "not transcribed yet" wording — that state
 * means the text does not exist; this one means it exists and is a sign-in
 * away. Signed-in readers never see it: useReaderV2 refetches gated pages
 * once a session is present.
 */
export function GatedPane({ page }: { page: Page }) {
  const pathname = usePathname();
  const t = getReaderStrings(useLocale()).paneGated;
  const freePages = page.gate?.free_pages || 0;
  const signInHref = `/auth/signin?callbackUrl=${encodeURIComponent(pathname || '/')}`;
  return (
    <EmptyPane label={t.label} body={t.body(freePages)}>
      <a href={signInHref} className={actionButtonClass} style={actionButtonStyle}>
        {t.signIn}
      </a>
    </EmptyPane>
  );
}

/**
 * The translation pane of a page the pipeline marked "no translatable content"
 * (#5903). The stored text is the marker — `[Blank page — no translatable content]`
 * — which the renderer drew as a "Translator's addition" chip, as if the book said
 * it. It is page information, so it reads like the blank-page line below.
 */
export function NoTextPageLine({ pageType }: { pageType: string }) {
  const t = getReaderStrings(useLocale()).paneEmpty;
  return (
    <p className="font-sans text-[13px] italic" style={{ color: 'var(--text-faint)' }}>
      {pageType === 'blank' ? t.blankPage : t.noTextPage(formatPageTypeLabel(pageType))}
    </p>
  );
}

/**
 * The "Modernized spelling" view of an English page (#7100): the stored
 * light edit of the transcription, set apart under its own label and a line
 * saying whose words these are not. Opened on request only; the transcription
 * beside it stays the reading and citing text.
 */
function ModernizedSpelling({ text, label, note, page }: { text: string; label: string; note: string; page: Page }) {
  return (
    <section className="mt-6 pt-4 border-t" style={{ borderColor: 'var(--border-light)' }} aria-label={label}>
      <CapsLabel className="block mb-1.5" style={{ color: 'var(--text-muted)' }}>
        {label}
      </CapsLabel>
      <p className="font-sans text-[12.5px] mb-4" style={{ color: 'var(--text-faint)' }}>
        {note}
      </p>
      <div className="prose-manuscript" style={{ color: 'var(--text-secondary)' }}>
        <NotesRenderer
          text={text}
          showMetadata={false}
          showNotes={false}
          language="English"
          columns={page.columns}
          pageType={page.page_type}
        />
      </div>
    </section>
  );
}

/**
 * Empty-state content for one reader pane (OCR or translation) when that
 * pane has no text. Renders in place of ReaderProse's plain italic line.
 *
 * `kind: 'ocr'` — this page has no transcription yet.
 * `kind: 'translation'` — this page has no translation yet (which may be
 * because there's nothing to translate from, if OCR is also missing —
 * handled below by falling through to the same states as `kind: 'ocr'`).
 */
export function PaneEmptyState({ page, book, kind, unreadable, withheld }: { page: Page; book: Book; kind: 'ocr' | 'translation'; unreadable?: boolean; withheld?: boolean }) {
  const { data: sessionData } = useStableSession();
  const pathname = usePathname();
  // The pipeline page has no embed route: an editor inside a partner frame gets no link out of it.
  const isEmbedded = useIsEmbedded();
  const t = getReaderStrings(useLocale()).paneEmpty;
  const [requested, setRequested] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  // #7100: the stored light spelling edit of an English page stays closed
  // until the reader asks for it.
  const [showModernized, setShowModernized] = useState(false);

  const sessionEmail = (sessionData?.user as { email?: string } | undefined)?.email || null;
  const ocrText = page.ocr?.data || '';

  // Honest-unavailable (#4523): a transcription was attempted but is not
  // reliably legible. Say so plainly, for both panes — never the "not
  // transcribed yet" wording, which would imply nobody has tried, and never a
  // request-translation CTA, since there is no trustworthy source text to
  // translate. The scan pane beside this remains authoritative.
  if (unreadable) {
    return (
      <EmptyPane
        label={t.notReliablyLegible}
        body={t.notReliablyLegibleBody}
      />
    );
  }

  // Withheld translation (#4523): the transcription is sound and rendering
  // beside this; the English was derived from the reading it replaced and has
  // been taken out of service. No request-translation CTA — the retranslation
  // is already owed, and offering a button that queues what is queued would be
  // a second untruth on a pane that exists to stop telling the first.
  // A leaf now read as blank whose old English translated show-through (#5813,
  // withhold reason `blank_source`) is simply a blank page to the reader —
  // "translation withdrawn, a new one will follow" promises English that
  // will never come.
  if (withheld && page.page_type === 'blank') {
    return (
      <p className="font-sans text-[13px] italic" style={{ color: 'var(--text-faint)' }}>
        {t.blankPage}
      </p>
    );
  }
  if (withheld) {
    return (
      <EmptyPane
        label={t.translationWithheld}
        body={t.translationWithheldBody}
      />
    );
  }

  // Blank pages: nothing to transcribe, nothing to translate, and nothing to
  // request either. Before the no-transcription branch: a blank leaf with no
  // OCR is not "not transcribed yet", which promises text that will never come
  // (#1056).
  if (page.page_type === 'blank') {
    return (
      <p className="font-sans text-[13px] italic" style={{ color: 'var(--text-faint)' }}>
        {t.blankPage}
      </p>
    );
  }

  // No transcription at all — public readers get plain, non-paywall-sounding
  // wording; editors (inner_circle+) get the operator wording, since they're
  // the ones who can act on it.
  if (kind === 'ocr' || !ocrText) {
    return (
      <AuthCheck
        role="inner_circle"
        fallback={
          <EmptyPane
            label={t.notTranscribed}
            body={t.notTranscribedBody}
          />
        }
      >
        <EmptyPane
          label="Complete OCR first"
          body="The original text needs to be transcribed before it can be translated."
        />
      </AuthCheck>
    );
  }

  // An English book is not "untranslated" (#4958; .claude/docs/pipeline.md
  // "English Modernization"): the pipeline never translates English, so an
  // empty translation pane is the NORMAL state of an English edition — or, for
  // a pre-1700 one, a modernization nobody has asked for yet. Neither is a
  // "ready to translate" and neither gets a request CTA or a pipeline button;
  // this branch renders the same for every role. `translationPaneEmptyState`
  // owns the decision so the copy here cannot drift from it.
  const englishState = translationPaneEmptyState(book);
  if (englishState === 'english-reading-text' || englishState === 'english-not-modernized') {
    const [label, body] = englishState === 'english-reading-text'
      ? [t.englishReadingText, t.englishReadingTextBody]
      : [t.notModernized, t.notModernizedBody];
    return (
      <>
        <EmptyPane label={label} body={body}>
          {page.modernized_spelling?.data && (
            <button
              type="button"
              onClick={() => setShowModernized((v) => !v)}
              aria-expanded={showModernized}
              className="font-sans text-[12.5px] underline underline-offset-2"
              style={{ color: 'var(--text-secondary)' }}
            >
              {showModernized ? t.hideModernizedSpelling : t.showModernizedSpelling}
            </button>
          )}
        </EmptyPane>
        {showModernized && page.modernized_spelling?.data && (
          <ModernizedSpelling text={page.modernized_spelling.data} label={t.modernizedSpelling} note={t.modernizedSpellingNote} page={page} />
        )}
      </>
    );
  }

  // OCR done, translation missing. shouldShowTranslationRequestCta owns
  // whether asking for a translation makes sense right now (book already
  // ~fully translated, etc.) — honour it rather than re-deriving it here.
  const showCta = shouldShowTranslationRequestCta({
    ocrText,
    translationText: page.translation?.data,
    translationData: page.translation?.data,
    translationUpdatedAt: page.translation?.updated_at,
    modernizedText: page.modernized?.data,
    bookPagesTranslated: book.pages_translated,
    bookTranslationState: (book as { translation_state?: StoredTranslationState | null }).translation_state,
    bookPagesCount: book.pages_count,
    bookLanguage: book.language,
  });

  const requestTranslation = async () => {
    if (sending || requested) return; // one request per pane mount — no spamming the queue
    setSending(true);
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: `Translation requested for "${book.display_title || book.title}" (${book.language || 'unknown language'}), page ${page.page_number}`,
          page: `/book/${book.id}/page/${page.id}`,
          email: sessionEmail && sessionEmail.includes('@') ? sessionEmail : null,
        }),
      });
      if (!res.ok) throw new Error(String(res.status));
      setRequested(true);
    } catch {
      // Only claim it was queued when it was.
      setFailed(true);
    }
    setSending(false);
  };

  const headerBody = t.readyToTranslateBody;

  return (
    <AuthCheck
      role="inner_circle"
      fallback={
        <AuthCheck
          fallback={
            <EmptyPane label={t.readyToTranslate} body={headerBody}>
              {showCta ? (
                <a
                  href={`/auth/signin?callbackUrl=${encodeURIComponent(pathname || `/book/${book.id}/page/${page.id}`)}&reason=translation-request`}
                  className={actionButtonClass}
                  style={actionButtonStyle}
                >
                  {t.signInToRequest}
                </a>
              ) : null}
            </EmptyPane>
          }
        >
          <EmptyPane
            label={requested ? t.requested : t.readyToTranslate}
            body={
              requested
                ? sessionEmail
                  ? t.thanksWillEmail
                  : t.thanksWillPrioritise
                : headerBody
            }
          >
            {!requested && showCta ? (
              <>
                <button onClick={requestTranslation} disabled={sending} className={actionButtonClass} style={actionButtonStyle}>
                  {sending ? t.sending : t.requestTranslation}
                </button>
                {failed && (
                  <span className="block font-sans text-[12.5px] mt-2" style={{ color: 'var(--status-error)' }} role="alert">
                    {t.requestFailed}
                  </span>
                )}
              </>
            ) : null}
          </EmptyPane>
        </AuthCheck>
      }
    >
      {/*
        Editors: no live "Translate" button here. That action needs the
        mutation/processing plumbing (`handleProcess`, its status state,
        refresh-on-completion) that lives in TranslationEditor, which we
        cannot verify from a standalone new file without touching it. Point
        at the existing, working pipeline page instead of a dead end.

        English throughout, like the rest of the editor tooling — this branch
        renders for inner_circle and above only (.claude/docs/i18n.md).
      */}
      <EmptyPane
        label="Ready to translate"
        body="OCR is complete for this page. It has not been translated into English yet."
      >
        {!isEmbedded && (
          <a href={`/book/${book.id}/pipeline?page=${encodeURIComponent(page.id)}`} className={actionButtonClass} style={actionButtonStyle}>
            Open pipeline
          </a>
        )}
      </EmptyPane>
    </AuthCheck>
  );
}