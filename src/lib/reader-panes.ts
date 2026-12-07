/**
 * Which reader panes a page has anything to put in, and why not.
 *
 * PRIOR ART: src/lib/translation-pane-state.ts decides what an empty translation
 * pane SAYS once it is open; this decides whether the pane opens at all.
 * src/components/reader-v2/PaneEmptyState.tsx holds the wording it spares the
 * reader from. Neither answers "does this page have text?" for both panes.
 * The quote route (src/app/api/books/[id]/quote/route.ts) words the same two
 * facts for API callers: a blank leaf, and a scan nobody has transcribed.
 *
 * Why: on a page with a scan and no text, the two text panes both say "Not
 * transcribed yet" and take two thirds of the width from the only thing there
 * is to look at. Khunrath's Emerald Table showed at 560px wide beside two
 * panes of that sentence (Derek, 2026-11-04: "if no english or ocr, default is
 * just image"). The image alone then has to say why (#1056): readers took a
 * bare scan for a broken page.
 */
import type { Page } from '@/lib/types';
import { displayTranscription } from '@/lib/esukhia-apparatus';
import { stripEditorialWrapperBlocks } from '@/lib/strip-editorial-wrappers';
import { stripMarkupTags } from '@/lib/strip-markup-tags';
import { noContentMarkerType } from '../../scripts/lib/model-only-translation.mjs';

/** Why a page has no text to show: a blank leaf, or a scan not yet transcribed. */
export type NoTextReason = 'blank' | 'not-transcribed';

/**
 * The transcription a reader would see, without the OCR's page-level metadata
 * envelope (`<language>`, `<scan-quality>`, `<page-type>` …). A blank leaf's OCR
 * is usually that envelope and nothing else: 298 of 300 sampled blank pages
 * had `ocr.data`, and it held no words (2026-11-25).
 */
export function readableTranscription(page: Page): string {
  return stripEditorialWrapperBlocks(displayTranscription(page.ocr)).trim();
}

/**
 * A leaf typed blank whose transcription holds no letter. Words, not furniture:
 * a blank leaf's OCR can keep a `<page-num>43</page-num>` the wrapper strip
 * leaves alone. Says nothing about the translation pane, so the transcription
 * pane can use it on a blank leaf whose old English is withheld or still shown.
 */
export function isBlankLeaf(page: Page): boolean {
  return page.page_type === 'blank' && !/\p{L}/u.test(stripMarkupTags(readableTranscription(page)));
}

/**
 * Null when the page has text to show, or when its empty pane explains
 * something itself: the metered wall (`gated`), a reading judged illegible
 * (`ocr.unreadable`) and a translation taken out of service
 * (`translation_withheld`). Hiding those panes would hide the reason, and a
 * gated page would read as untranscribed.
 *
 * `blank`: `page_type` blank, no letter in the transcription, and no translation beyond
 * the pipeline's own "no translatable content" marker.
 * `not-transcribed`: no OCR, translation or modernized text at all.
 */
export function pageNoTextReason(page: Page): NoTextReason | null {
  if ((page as Page & { gated?: boolean }).gated) return null;
  if (page.ocr?.unreadable) return null;
  if (page.translation_withheld) return null;
  const otherTexts = [page.modernized?.data, page.modernized_spelling?.data];
  if (otherTexts.some(t => t?.trim())) return null;
  const translation = page.translation?.data?.trim() || '';
  if (page.page_type === 'blank') {
    const translationIsText = !!translation && !noContentMarkerType(translation);
    return !translationIsText && isBlankLeaf(page) ? 'blank' : null;
  }
  return !translation && !page.ocr?.data?.trim() ? 'not-transcribed' : null;
}

/** True when the text panes would only say that the page has no text. */
export function pageHasNoTextToShow(page: Page): boolean {
  return pageNoTextReason(page) !== null;
}
