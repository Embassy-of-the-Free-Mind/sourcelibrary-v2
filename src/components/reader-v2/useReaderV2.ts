'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Book, Page } from '@/lib/types';
import { pages as pagesApi, readingHistory } from '@/lib/api-client';
import { useStableSession } from '@/hooks/useStableSession';
import { useEmbedHref } from '@/lib/EmbedContext';
import { getPageDisplayUrl } from '@/lib/utils';
import { pageNoTextReason, type NoTextReason } from '@/lib/reader-panes';
import { localeFromPathname, readsOriginal } from '@/lib/locale-path';
import { isEnglishBook } from '@/lib/translation-pane-state';
import { facingStepIndex, hasPublishedFacingTranslation } from '@/lib/facing-translation';

// Shared state model for the v2 reader design previews (2a "Quiet Desk" and
// 2c "Study Desk"). Owns: current page + cache + prefetch, page navigation
// (URL pushState within the variant route), the view-combination multi-toggle,
// reading settings with localStorage persistence, focus mode, and arrow-key
// paging. Both variants consume this hook so they stay comparable on the same
// data layer (per the design handoff's build order).

export type ReaderTheme = 'light' | 'sepia' | 'dark';

export interface ReaderSettings {
  theme: ReaderTheme;
  /** Reading text scale, 1 = design default */
  textScale: number;
  lineWidth: 'narrow' | 'comfortable' | 'wide';
  typeface: 'serif' | 'sans';
  lineHeight: number;
  glosses: boolean;
  /** Which translation to read, when a page carries more than one. */
  translationLang: 'en' | 'es' | 'zh';
  /**
   * True once the reader has picked a text size themselves. The default went
   * up a step (1 → 1.15, #7189), and a stored 1 written before that is far
   * more likely the old default carried along by some other settings change
   * than a choice; this is how the two are told apart.
   */
  textScaleChosen?: boolean;
  /**
   * Desktop: scrolling the scan, the transcription or the translation moves
   * the other panes to the same point. Off, each pane scrolls on its own, so
   * the foot of a map can sit beside the top of its translation (#1282).
   */
  linkScroll: boolean;
  /**
   * Desktop: what a wheel or two-finger scroll does over the scan. 'zoom'
   * (default) zooms around the pointer at any zoom level; 'scroll' pans the
   * scan like any other pane (EFM's scroll-to-pan, #7747). Pinch always
   * zooms and drag always pans. Switched from the scan header (#1336).
   */
  scanWheel: 'zoom' | 'scroll';
}

export interface ViewState {
  scan: boolean;
  ocr: boolean;
  en: boolean;
  /** Romanised transliteration — only offered for non-Latin scripts. */
  translit: boolean;
}

const SETTINGS_KEY = 'sl-reader-v2-settings';

/**
 * Write settings through on the way to state. The Cmd +/-/0 text-zoom keys
 * used to call setSettings directly and so never reached storage, which made
 * the size look like it forgot itself between visits — except when an
 * unrelated settings change happened to flush it.
 */
function persistSettings(next: ReaderSettings): ReaderSettings {
  try { window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch { /* private mode */ }
  return next;
}

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'light',
  // One step up the settings scale (TEXT_SCALES in ReaderSettingsControls):
  // "The default reading size should be bigger" (Derek, 2026-10-23, #7189).
  textScale: 1.15,
  lineWidth: 'comfortable',
  typeface: 'serif',
  lineHeight: 1.7,
  glosses: true,
  translationLang: 'en',
  linkScroll: true,
  scanWheel: 'zoom',
};

/**
 * Pane choices are kept PER BOOK (#1280). One global choice meant a reader who
 * turned the transcription on once, on one book, opened every later book on
 * it too: "OCR nor romanization should not be on by default" (Derek,
 * 2026-11-03). Now a toggle holds for the book it was made on, and every other
 * book opens on its own default. One localStorage entry holds the map, capped
 * to the books opened most recently.
 */
const BOOK_VIEWS_CAP = 200;

function loadBookViews(key: string, bookId: string): ViewState | null {
  try {
    const raw = window.localStorage.getItem(key);
    const map = raw ? JSON.parse(raw) : null;
    const v = map && typeof map === 'object' ? map[bookId] : null;
    return v && typeof v === 'object' ? v as ViewState : null;
  } catch {
    return null;
  }
}

function saveBookViews(key: string, bookId: string, views: ViewState): void {
  try {
    const raw = window.localStorage.getItem(key);
    const map: Record<string, ViewState> = raw ? JSON.parse(raw) : {};
    // Re-insert so the most recent book is last, then drop the oldest.
    delete map[bookId];
    map[bookId] = views;
    const ids = Object.keys(map);
    for (const id of ids.slice(0, Math.max(0, ids.length - BOOK_VIEWS_CAP))) delete map[id];
    window.localStorage.setItem(key, JSON.stringify(map));
  } catch { /* private mode, or a full store */ }
}

function loadStored<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return { ...fallback, ...JSON.parse(raw) };
  } catch {
    return fallback;
  }
}

export function useReaderV2(
  variant: '2a' | '2c',
  initialBook: Book,
  initialPage: Page,
  initialPageList: Page[],
  defaultViews: ViewState,
) {
  const book = initialBook;
  const pageList = initialPageList;
  const embedHref = useEmbedHref();

  // A reader on the Spanish site should be offered the Spanish translation
  // first. Only as an initial default: once they choose in the pane, the
  // stored preference wins, because the choice is theirs to keep.
  const spanishSite = typeof window !== 'undefined' && window.location.pathname.startsWith('/es');
  const chineseSite = typeof window !== 'undefined' && window.location.pathname.startsWith('/zh');
  const [currentPageId, setCurrentPageId] = useState(initialPage.id);
  const [currentPage, setCurrentPage] = useState<Page>(initialPage);
  const [pageLoading, setPageLoading] = useState(false);
  const [pageError, setPageError] = useState(false);

  const bookPath = book.slug || book.id;

  // ── page cache + prefetch ──────────────────────────────────────────────
  const cacheRef = useRef<Map<string, Page>>(new Map());
  useEffect(() => {
    cacheRef.current.set(initialPage.id, initialPage);
  }, [initialPage]);

  const fetchPage = useCallback(async (pageId: string): Promise<Page | null> => {
    const cached = cacheRef.current.get(pageId);
    if (cached) return cached;
    try {
      const page = await pagesApi.get(pageId);
      cacheRef.current.set(pageId, page);
      return page;
    } catch {
      return null;
    }
  }, []);

  // The scan is the other half of a page turn. Prefetching the page record
  // alone left the next facsimile to start downloading on the turn itself,
  // so the new text arrived beside the old scan (#7189). Warm the display
  // image of the pages either side, once each.
  const warmedScans = useRef<Set<string>>(new Set());
  const warmScans = useCallback((index: number) => {
    if (typeof window === 'undefined') return;
    for (const i of [index + 1, index - 1]) {
      const entry = pageList[i];
      const page = entry && cacheRef.current.get(entry.id);
      if (!page) continue;
      const url = getPageDisplayUrl(page as unknown as Record<string, unknown>);
      if (!url || warmedScans.current.has(url)) continue;
      warmedScans.current.add(url);
      const img = new Image();
      img.decoding = 'async';
      img.src = url;
    }
  }, [pageList]);

  // A facing-page edition (a Loeb, #8321) turns by opening, and turning back
  // from an opening has to see two leaves behind it to know whether it lands
  // on a pair.
  const facingBook = hasPublishedFacingTranslation(book);
  const prefetchAround = useCallback((index: number) => {
    const start = Math.max(0, index - (facingBook ? 3 : 2));
    const end = Math.min(pageList.length - 1, index + 5);
    const wanted: string[] = [];
    for (let i = start; i <= end; i++) {
      if (i === index) continue;
      if (!cacheRef.current.has(pageList[i].id)) wanted.push(pageList[i].id);
    }
    warmScans(index);
    if (!wanted.length) return;
    pagesApi.getBatch(wanted).then((batch) => {
      for (const p of batch) cacheRef.current.set(p.id, p);
      warmScans(index);
    }).catch(() => {
      for (const id of wanted) fetchPage(id);
    });
  }, [pageList, fetchPage, warmScans, facingBook]);

  const currentIndex = pageList.findIndex(p => p.id === currentPageId);

  useEffect(() => {
    if (currentIndex >= 0) prefetchAround(currentIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Load page data on navigation
  useEffect(() => {
    if (currentPageId === currentPage.id) return;
    let cancelled = false;
    const cached = cacheRef.current.get(currentPageId);
    if (cached) {
      setCurrentPage(cached);
    } else {
      setPageLoading(true);
      setPageError(false);
      fetchPage(currentPageId).then((p) => {
        if (cancelled) return;
        setPageLoading(false);
        // A null here means the fetch 404'd, 429'd or timed out. Leaving
        // currentPage alone renders the PREVIOUS page's scan and text under the
        // new page's URL, with nothing saying anything went wrong.
        if (p) setCurrentPage(p); else setPageError(true);
      });
    }
    const idx = pageList.findIndex(p => p.id === currentPageId);
    if (idx >= 0) prefetchAround(idx);
    return () => { cancelled = true; };
  }, [currentPageId, currentPage.id, fetchPage, pageList, prefetchAround]);

  // Metered reader (#4357): the ISR HTML and any pre-sign-in fetches carry
  // the STRIPPED variant of gated pages (the static render can't see who is
  // asking). Once a session is present, purge those from the cache and
  // refetch the one on screen — the API serves signed-in callers the full
  // text. Without this, a reader who signs in at the wall keeps staring at
  // the wall until a hard reload.
  const { data: gateSessionData } = useStableSession();
  const signedIn = !!gateSessionData?.user;
  useEffect(() => {
    if (!signedIn) return;
    for (const [id, p] of cacheRef.current) {
      if ((p as Page & { gated?: boolean }).gated) cacheRef.current.delete(id);
    }
    if ((currentPage as Page & { gated?: boolean }).gated) {
      fetchPage(currentPageId).then((p) => {
        // Only swap in a real page: on a fetch failure (or a still-gated
        // response) keep what's on screen — the wall, not a blank.
        if (p && !(p as Page & { gated?: boolean }).gated) setCurrentPage(p);
      });
    }
  }, [signedIn, currentPage, currentPageId, fetchPage]);

  // Citation exception (#4357): a reader arriving from a /q/ quote link
  // carries ?cite=<token> — a per-page capability minted by the redirect.
  // The ISR HTML is still the stripped variant (static render, one HTML for
  // everyone), so when the page on screen is gated and a token is present,
  // refetch with it; the API ungates exactly the cited page. The token rides
  // along on page turns (pageUrl preserves the query) but verifies only for
  // the page it was minted for, so it cannot be walked along the book.
  useEffect(() => {
    if (!(currentPage as Page & { gated?: boolean }).gated) return;
    if (typeof window === 'undefined') return;
    const cite = new URLSearchParams(window.location.search).get('cite');
    if (!cite) return;
    let cancelled = false;
    pagesApi.get(currentPageId, { cite }).then((p) => {
      if (cancelled || !p || (p as Page & { gated?: boolean }).gated) return;
      cacheRef.current.set(currentPageId, p);
      setCurrentPage(p);
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [currentPage, currentPageId]);

  // Reading history beacon (same contract as the production reader)
  useEffect(() => {
    // currentPageId moves synchronously on a page turn; currentPage arrives a
    // commit later. Recording before they agree stored the new page's id
    // against the PREVIOUS page's number, which is what made "continue where
    // you left off" offer a page one off from where you stopped.
    if (currentPage?.id !== currentPageId) return;
    if (currentPage.page_number == null) return;
    const referrer = typeof document !== 'undefined' ? document.referrer : '';
    readingHistory.record(book.id, currentPageId, currentPage.page_number, referrer || undefined);
  }, [book.id, currentPageId, currentPage?.id, currentPage?.page_number]);

  /**
   * The URL a page turn writes.
   *
   * This hook was built for the /v2a and /v2c design-preview routes and
   * appended that suffix unconditionally. Now that the reader also mounts on
   * the real route, that rewrote a canonical URL into a preview one on the
   * FIRST page turn — and the preview route is noindex, carries no JSON-LD, no
   * embed reporting and no hidden-book allowance, so an editor previewing an
   * unpublished book was 404'd a page in, and anyone citing the URL after a
   * turn was citing the wrong thing. Keep whatever suffix the reader was
   * actually mounted under.
   */
  const pageUrl = useCallback((pageId: string, params?: Record<string, string>) => {
    const here = typeof window !== 'undefined' ? window.location.pathname : '';
    const suffix = /\/v2[ac]\/?$/.test(here) ? `/v${variant}` : '';
    // The locale prefix is part of the route, not decoration. Dropping it
    // rewrote /es/book/… to /book/… on the first page turn, which flipped the
    // whole interface and the translation pane back to English mid-read and
    // made the shared URL the English one.
    const hereLocale = localeFromPathname(here);
    const prefix = hereLocale === 'en' ? '' : `/${hereLocale}`;
    // Query carries the citation pin (?v=) and the search mark (?highlight=).
    // Rebuilding a bare path dropped both on the first turn, so a pinned
    // citation quietly became live text with the banner gone.
    const sp = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '');
    // An explicit param replaces what was there; ?highlight= from a search
    // result should not stack up with the last one.
    if (params) for (const [k, v] of Object.entries(params)) sp.set(k, v);
    const qs = sp.toString();
    const query = qs ? `?${qs}` : '';
    // Embedded readers live under /embed/<tenant>/…; writing a bare /book/…
    // URL there navigates the iframe out of the reading room it belongs to.
    // useEmbedHref is a no-op off an embed route, so this is safe everywhere.
    return embedHref(`${prefix}/book/${bookPath}/page/${pageId}${suffix}${query}`);
  }, [bookPath, variant, embedHref]);

  // ── navigation ─────────────────────────────────────────────────────────
  /**
   * Move to a page. When it is already cached, the page itself moves in the
   * SAME update as the id. Left to the load effect, it arrived a commit later,
   * so every cached turn painted one frame of the new page number over the
   * old page: "it flickers but is actually the same page and then it
   * switches" (Derek, 2026-10-04, #7189).
   */
  const moveTo = useCallback((pageId: string) => {
    const cached = cacheRef.current.get(pageId);
    if (cached) {
      setCurrentPage(cached);
      // A turn still waiting on an uncached page is superseded by this one.
      setPageLoading(false);
      setPageError(false);
    }
    setCurrentPageId(pageId);
  }, []);

  const goToPage = useCallback((pageId: string, params?: Record<string, string>) => {
    if (!pageId || pageId === currentPageId) return;
    moveTo(pageId);
    window.history.pushState(null, '', pageUrl(pageId, params));
    // Embedded readers mirror navigation to the host frame; without this the
    // partner page's own URL freezes on whatever page the iframe opened at.
    if (window.self !== window.top) {
      window.parent.postMessage({ type: 'sl-navigate', book: bookPath, page: pageId }, '*');
    }
  }, [bookPath, currentPageId, pageUrl, moveTo]);

  // Scroll-driven position sync (2a's continuous column): same page swap but
  // with replaceState, so reading past a page break doesn't spam history.
  const syncCurrentPage = useCallback((pageId: string) => {
    if (!pageId || pageId === currentPageId) return;
    moveTo(pageId);
    window.history.replaceState(null, '', pageUrl(pageId));
    if (window.self !== window.top) {
      window.parent.postMessage({ type: 'sl-navigate', book: bookPath, page: pageId }, '*');
    }
  }, [bookPath, currentPageId, pageUrl, moveTo]);

  const goToIndex = useCallback((index: number) => {
    if (index < 0 || index >= pageList.length) return;
    goToPage(pageList[index].id);
  }, [pageList, goToPage]);

  // currentIndex is -1 on a page the nav list excludes (archived spreads,
  // digitizer inserts, negative page numbers — 182k pages in the corpus).
  // Without this guard goNext() fell through to goToIndex(0) and jumped the
  // reader to page 1 of the book.
  // On a facing-page edition a turn steps past the English leaf facing the
  // original to the next opening (facingStepIndex); every other book, and
  // every unpaired leaf, turns one leaf as before.
  const step = useCallback((dir: 1 | -1) => {
    if (currentIndex < 0) return;
    if (!facingBook) { goToIndex(currentIndex + dir); return; }
    const leafAt = (i: number) => {
      const id = pageList[i]?.id;
      return id ? cacheRef.current.get(id) ?? (id === currentPage.id ? currentPage : undefined) : undefined;
    };
    const target = facingStepIndex(currentIndex, dir, pageList.length, leafAt);
    if (target != null) goToIndex(target);
  }, [currentIndex, facingBook, goToIndex, pageList, currentPage]);
  const goNext = useCallback(() => step(1), [step]);
  const goPrev = useCallback(() => step(-1), [step]);

  // Jump by the printed page number shown in the stepper
  const goToPageNumber = useCallback((num: number) => {
    const target = pageList.find(p => p.page_number === num);
    if (target) goToPage(target.id);
  }, [pageList, goToPage]);

  // ── views ──────────────────────────────────────────────────────────────
  // `-p2` (#7189): every key before this one was written while the
  // transcription pane started ON for everyone, and the phone picker saved
  // `ocr: true` on every tap whether or not the reader asked for it. Those
  // stored states are the old default, not a choice, and they kept the
  // transcription up on translated books after the default turned it off.
  // `-b` (#1280): from here the entry is a map of book id → choice, and the
  // global choices stored under `-p2` no longer apply to every book.
  const viewsKeyBase = `sl-reader-v2-views-${variant}-b`;
  // Phone and desktop keep SEPARATE stored choices. The layouts differ (three
  // stacked panes vs a grid), so a choice made on one is wrong on the other —
  // a desktop "everything on" followed the reader to their phone and buried
  // the translation below a full OCR pane, which read as "the reader defaults
  // to OCR" (#4385). The ref is resolved client-side in the effect below;
  // toggleView only runs on interaction, well after that.
  const viewsKeyRef = useRef(viewsKeyBase);
  const [storedViews, setViews] = useState<ViewState>(defaultViews);
  // A page with a scan and no text opens on the image alone: the text panes
  // could only say "not transcribed yet". The reader's stored choice is left
  // alone and returns on the next page that has text. Tapping OCR or English
  // here is an explicit ask, and it holds for the rest of the visit, so someone
  // working through untranscribed pages taps once. Computed from the page, so
  // the server render is already right and nothing jumps on load.
  const [textPanesAsked, setTextPanesAsked] = useState(false);
  const pageNoText = pageNoTextReason(currentPage);
  const imageOnly = !textPanesAsked
    && !!getPageDisplayUrl(currentPage as unknown as Record<string, unknown>)
    && pageNoText !== null;
  // What the image-only view must say, so a bare scan does not read as a
  // broken page (#1056). Null whenever the text panes are what is showing.
  const noTextReason: NoTextReason | null = imageOnly ? pageNoText : null;
  const views: ViewState = imageOnly
    ? { scan: true, ocr: false, en: false, translit: false }
    : storedViews;
  useEffect(() => {
    // <lg — the same line where the stacked mobile layout begins.
    const isPhone = window.matchMedia('(max-width: 1023px)').matches;
    // Each original-text site (`/la`, `/nl`, `/zh`) keeps its own pane choice (#6254, #6382). There the Latin text is
    // the reading text and the English pane starts off, so a choice made on
    // `/la` must not follow the reader to the English site, nor the reverse.
    // Keyed on the URL locale, like everything else about reading language
    // (.claude/docs/i18n.md rule 6): this is one stored choice PER site, not a
    // preference that crosses between them.
    const siteLocale = localeFromPathname(window.location.pathname);
    // An English edition is the same case one level down: the transcription IS
    // the English text, and the English pane holds at most a legacy machine
    // rewrite or an optional modernization (#4958, #5154). Its pane choice is
    // kept apart too, so "English on" chosen on a Latin book does not open
    // that pane over Westcott's own words.
    const englishEdition = isEnglishBook(book.language);
    const localeKeyBase = readsOriginal(siteLocale)
      ? `${viewsKeyBase}-${siteLocale}`
      : englishEdition ? `${viewsKeyBase}-english-edition` : viewsKeyBase;
    // `-m2`: under `-m`, every tap on the old one-pane picker was saved as a
    // one-pane choice, and those readers would keep a filtered column the
    // picker no longer makes (#5219). A new key gives them the whole stack.
    const viewsKey = isPhone ? `${localeKeyBase}-m2` : localeKeyBase;
    viewsKeyRef.current = viewsKey;
    const chosen = loadBookViews(viewsKey, book.id);
    const hasChosen = chosen !== null;
    const stored: ViewState = { ...defaultViews, ...chosen };
    // A reader who turned off OCR and translation on this book, or a page
    // whose book has no scan (6,743 pages, the CDLI tablets among them), would
    // open on scan alone with nothing to show in it: a blank reader. Fall back
    // to whatever this page actually has — on a phone that is the translation
    // alone; a desktop grid has room for both text panes.
    const hasScan = !!getPageDisplayUrl(initialPage as unknown as Record<string, unknown>);
    // A link can ask for specific panes (?views=scan,ocr,en) — /identify
    // sends the visitor to the page they photographed, and the scan is what
    // they recognise, whatever panes they last left on. Applied once, not
    // persisted, and stripped from the URL so page turns and shares don't
    // keep overriding the reader's own choice.
    const sp = new URLSearchParams(window.location.search);
    const requested = sp.get('views');
    if (requested) {
      const keys = new Set(requested.split(','));
      const next: ViewState = {
        scan: keys.has('scan') && hasScan,
        ocr: keys.has('ocr'),
        en: keys.has('en'),
        translit: keys.has('translit'),
      };
      sp.delete('views');
      const qs = sp.toString();
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
      if (next.scan || next.ocr || next.en) {
        setTextPanesAsked(true);
        setViews(next);
        return;
      }
    }
    if (!hasScan && !stored.ocr && !stored.en) {
      setViews({ ...stored, scan: false, ocr: !isPhone || englishEdition, en: !englishEdition });
      return;
    }
    // On a phone the panes stack in one scroller, so a reader who has never
    // chosen gets the page in reading order: the scan, then the text below
    // it. Which text follows the caller's default — on a translated book the
    // English, with the transcription one tap away ("By default Latin/ocr is
    // off", Derek 2026-10-03 and again 2026-10-23, #7189, superseding the
    // 2026-09-30 call to show the original here). Not persisted: their first
    // explicit toggle is what writes localStorage.
    if (!hasChosen && isPhone) {
      // `defaultViews.en` is false only on the Latin site, where the original is
      // the reading text and the English is one tap away.
      setViews({ ...stored, scan: hasScan, ocr: defaultViews.ocr, en: defaultViews.en });
      return;
    }
    setViews(stored);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toggleView = useCallback((key: keyof ViewState) => {
    if (imageOnly) {
      // The scan is the only pane up, and the last pane stays on.
      if (key === 'scan') return;
      setTextPanesAsked(true);
      // Just the pane they tapped. Not persisted: their stored choice was not
      // what was on screen here, so this tap says nothing about it.
      setViews({ scan: true, ocr: false, en: false, translit: false, [key]: true });
      return;
    }
    setViews(prev => {
      const next = { ...prev, [key]: !prev[key] };
      // At least one pane must stay on — clicking the last active pane is a no-op
      if (!next.scan && !next.ocr && !next.en) return prev;
      saveBookViews(viewsKeyRef.current, book.id, next);
      return next;
    });
  }, [imageOnly, book.id]);
  /**
   * The phone's pane picker is a jump, not a filter (#5219). It used to show
   * the tapped pane and nothing else (#5062), so a reader on the translation
   * could not scroll up to the original or the scan without tapping again.
   * A tap now puts the whole page back in the column — scan and translation,
   * in reading order — plus the tapped pane; the caller scrolls to it. The
   * transcription stays as it was unless it is the pane tapped: forcing it
   * on here is how a reader who only ever tapped "English" ended up with the
   * transcription stored as their choice (#7189).
   */
  const revealView = useCallback((key: keyof ViewState, hasScan: boolean) => {
    if (imageOnly) {
      // Tapping Scan while the scan is all there is asks for nothing new.
      if (key === 'scan') return;
      setTextPanesAsked(true);
    }
    setViews(prev => {
      const next: ViewState = { scan: hasScan, ocr: prev.ocr, en: true, translit: prev.translit, [key]: true };
      saveBookViews(viewsKeyRef.current, book.id, next);
      return next;
    });
  }, [imageOnly, book.id]);

  // ── settings ───────────────────────────────────────────────────────────
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULT_SETTINGS);
  useEffect(() => {
    const stored = window.localStorage.getItem(SETTINGS_KEY);
    const loaded = loadStored(SETTINGS_KEY, DEFAULT_SETTINGS);
    // A stored 100% that nobody picked is the old default, not a choice.
    const base = !loaded.textScaleChosen && loaded.textScale === 1
      ? { ...loaded, textScale: DEFAULT_SETTINGS.textScale }
      : loaded;
    // On the Spanish site, open in Spanish — but only for a reader who has
    // never chosen. Once they have picked a language in the pane their stored
    // choice wins, because the choice is theirs to keep.
    // The same on /zh for the few books with a Chinese edition (#7537); on a page
    // without one the pane simply shows English.
    const siteLang = spanishSite ? 'es' : chineseSite ? 'zh' : null;
    setSettings(siteLang && !stored ? { ...base, translationLang: siteLang } : base);
  }, [spanishSite, chineseSite]);
  const updateSettings = useCallback((patch: Partial<ReaderSettings>) => {
    const chosen = patch.textScale !== undefined ? { textScaleChosen: true } : null;
    setSettings(prev => persistSettings({ ...prev, ...patch, ...chosen }));
  }, []);

  const [settingsOpen, setSettingsOpen] = useState(false);

  /**
   * Land on something to read. A reader arriving from a search result or a
   * shared link at a cover or flyleaf sees a blank page and nothing else;
   * every other book reader skips forward to the first real page.
   */
  const skippedBlank = useRef(false);
  useEffect(() => {
    if (skippedBlank.current) return;
    skippedBlank.current = true;
    if (initialPage.page_type !== 'blank') return;
    const firstReal = pageList.findIndex(p => p.page_type !== 'blank');
    const here = pageList.findIndex(p => p.id === initialPage.id);
    if (firstReal > 0 && here >= 0 && here < firstReal) {
      setCurrentPageId(pageList[firstReal].id);
      window.history.replaceState(null, '', pageUrl(pageList[firstReal].id));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── keyboard ───────────────────────────────────────────────────────────
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement;
      // SELECT was missing: the reading-language dropdown is one, so pressing
      // Left/Right to change language also turned the page underneath it.
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
        || target.tagName === 'SELECT' || target.isContentEditable) return;
      // A dialog owning the screen owns the arrow keys with it.
      if (document.querySelector('[data-reader-modal-open]')) return;
      if (e.key === 'ArrowRight') { goNext(); }
      else if (e.key === 'ArrowLeft') { goPrev(); }
      else if (e.key === 'Escape') { setSettingsOpen(false); }
    }
    // Cmd/Ctrl +, -, 0 resize the reading text rather than the browser. Kept
    // separate from the plain-key handler above because these must fire even
    // while focus is in a field.
    function onZoomKey(e: KeyboardEvent) {
      if (!e.metaKey && !e.ctrlKey) return;
      if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        setSettings(prev => persistSettings({ ...prev, textScale: Math.min(2, Math.round(prev.textScale * 1.1 * 100) / 100), textScaleChosen: true }));
      } else if (e.key === '-') {
        e.preventDefault();
        setSettings(prev => persistSettings({ ...prev, textScale: Math.max(0.7, Math.round(prev.textScale / 1.1 * 100) / 100), textScaleChosen: true }));
      } else if (e.key === '0') {
        e.preventDefault();
        setSettings(prev => persistSettings({ ...prev, textScale: DEFAULT_SETTINGS.textScale, textScaleChosen: false }));
      }
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('keydown', onZoomKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keydown', onZoomKey);
    };
  }, [goNext, goPrev]);

  // Editing (or a refresh) hands back an updated page: sync cache + state.
  const applyPageUpdate = useCallback((page: Page) => {
    cacheRef.current.set(page.id, page);
    setCurrentPage(page);
  }, []);

  // Browser back/forward: re-derive the page id from the URL
  useEffect(() => {
    function onPop() {
      const segments = window.location.pathname.split('/');
      const at = segments.lastIndexOf('page') + 1;
      const pid = segments[at];
      if (pid && pageList.some(p => p.id === pid)) moveTo(pid);
    }
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [pageList, moveTo]);

  const totalPages = pageList.length;
  const progress = totalPages > 1 && currentIndex >= 0 ? currentIndex / (totalPages - 1) : 0;

  // Chapter containing the current page (by nav-list position of chapter start)
  const chapters = (book.chapters || []) as Array<{
    title: string; titleEn?: string; pageId?: string; pageNumber?: number; level?: number;
  }>;
  let currentChapter: (typeof chapters)[number] | null = null;
  if (chapters.length && currentPage?.page_number != null) {
    for (const ch of chapters) {
      if (ch.pageNumber != null && ch.pageNumber <= currentPage.page_number) currentChapter = ch;
    }
  }

  return {
    book, bookPath, pageList, currentPage, currentPageId, currentIndex, totalPages,
    pageLoading, pageError, progress,
    goToPage, goToIndex, goNext, goPrev, goToPageNumber, syncCurrentPage, fetchPage, applyPageUpdate,
    views, toggleView, revealView, noTextReason,
    settings, updateSettings, settingsOpen, setSettingsOpen,
    chapters, currentChapter,
  };
}
