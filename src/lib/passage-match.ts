/**
 * Is this English passage one of OUR translations, and which page? (#8150 slice 9; staff-only on
 * /api/decode, #2208.) The zero-width mark is gone after one regex; what survives a strip, a
 * normalisation, a reflow and most excerpts is the wording. Our translations are our own, so a long
 * run of the same words, in order, is evidence the text came from us.
 *
 * PRIOR ART: scripts/audit/match-passage.mjs held this code until #2208 and is now a thin wrapper
 * over it (same behaviour, same exports). src/lib/atlas-search.ts buildPageSearchStage ranks pages
 * for a reader's query and never says whether a passage IS ours; /api/search/semantic cannot tell our
 * translation from another's (#8150 slice 9). Neither answers this question.
 *
 * Method. Normalise (strip zero-width and tags, NFKC, lower case, letters and digits only), take a few
 * 7-word probes spread across the passage, phrase-search each on the field the Atlas `pages_search`
 * index maps (raw translation.data: the one direct read, and why this file is in the
 * translation-data-readers baseline), and score every candidate page by containment: the share of the
 * passage's 5-word shingles found in that page's words (getTranslationText). A verdict needs
 * containment >= MIN_CONTAINMENT and a book whose text is a translation (not English: the English
 * "translation" of an English book is its own text). Thresholds were set on the slice 9 false-positive
 * set, not on the positives.
 *
 * Cannot do: a paraphrase or a translation into another language leaves few shared runs; the matcher
 * then says nothing. A page re-translated since the text was taken is not found.
 */
import type { Db } from 'mongodb';
import { getTranslationText } from '../../scripts/lib/translation-text.mjs';

export const SHINGLE = 5;
export const PROBE_WORDS = 7;
export const MAX_PROBES = 4;
export const MIN_CONTAINMENT = 0.25;
export const MIN_SHINGLES = 8; // under ~12 words a passage proves nothing either way

const ZW = /[​-‏⁠-⁤﻿]/g;

export function words(text: unknown): string[] {
  return String(text || '')
    .replace(ZW, '')
    .replace(/<[^>]{1,40}>/g, ' ')
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

export function shingles(ws: string[], n = SHINGLE): Set<string> {
  const s = new Set<string>();
  for (let i = 0; i + n <= ws.length; i++) s.add(ws.slice(i, i + n).join(' '));
  return s;
}

/** Probes spread across the passage, each the 7-word window with the most long words near its slot. */
function probes(ws: string[]): string[] {
  if (ws.length < PROBE_WORDS) return [];
  const slots = Math.min(MAX_PROBES, Math.max(1, Math.floor(ws.length / (PROBE_WORDS * 2))));
  const out: string[] = [];
  for (let s = 0; s < slots; s++) {
    const lo = Math.floor((s * (ws.length - PROBE_WORDS)) / slots);
    const hi = Math.min(ws.length - PROBE_WORDS, lo + PROBE_WORDS * 2);
    let best = lo, bestScore = -1;
    for (let i = lo; i <= hi; i++) {
      const sc = ws.slice(i, i + PROBE_WORDS).filter((w) => w.length >= 5).length;
      if (sc > bestScore) { best = i; bestScore = sc; }
    }
    out.push(ws.slice(best, best + PROBE_WORDS).join(' '));
  }
  return [...new Set(out)];
}

export interface PassageVerdict {
  ours: boolean;
  book_id: string | null;
  page_number: number | null;
  containment: number;
  ocr_containment?: number;
  shingles: number;
  probes: number;
  candidates: number;
  reason: string;
}

/**
 * Cost per call, bounded by construction: at most MAX_PROBES `$search` phrase queries on the Atlas
 * index (each `$limit` 8, 20 s cap), so at most 32 page documents, then one `books` read by id.
 * No collection scan (request-path-queries.md).
 */
export async function matchPassage(db: Db, text: string): Promise<PassageVerdict> {
  const ws = words(text);
  const qs = shingles(ws);
  const base = { ours: false, book_id: null, page_number: null, containment: 0, shingles: qs.size, probes: 0, candidates: 0 };
  if (qs.size < MIN_SHINGLES) return { ...base, reason: 'too short' };
  const ps = probes(ws);
  const pages = db.collection('pages');
  const seen = new Map<string, any>();
  for (const p of ps) {
    const hits = await pages.aggregate([
      { $search: { index: 'pages_search', phrase: { query: p, path: 'translation.data' } } },
      { $limit: 8 },
      { $project: { _id: 1, book_id: 1, page_number: 1, translation: 1, 'ocr.data': 1 } },
    ], { maxTimeMS: 20_000 }).toArray();
    for (const h of hits) if (!seen.has(String(h._id))) seen.set(String(h._id), h);
  }
  let best: { h: any; c: number } | null = null;
  for (const h of seen.values()) {
    const cs = shingles(words(getTranslationText(h)));
    let hit = 0;
    for (const s of qs) if (cs.has(s)) hit++;
    const c = hit / qs.size;
    if (!best || c > best.c) best = { h, c };
  }
  const res = { ...base, probes: ps.length, candidates: seen.size };
  if (!best) return { ...res, reason: 'no candidate' };
  // `language` is the EDITION's language (language-fields.md): an English edition of a Latin work
  // printed its own English, so its "translation" is the printer's words, not ours.
  const book = await db.collection('books').findOne(
    { $or: [{ id: best.h.book_id }, { _id: best.h.book_id }] },
    { projection: { language: 1 } },
  );
  const lang = String(book?.language || '').toLowerCase();
  const translated = !!lang && !/^(en|eng|english)\b/.test(lang);
  // And the words must not be on the printed page: a bilingual edition, or a page in English inside
  // a Latin book, carries the passage in its OCR too, which makes it the source's text, not ours.
  const os = shingles(words(best.h.ocr?.data));
  let inOcr = 0;
  for (const s of qs) if (os.has(s)) inOcr++;
  const ocrContainment = Math.round((inOcr / qs.size) * 1000) / 1000;
  const out = { ...res, book_id: String(best.h.book_id), page_number: best.h.page_number, containment: Math.round(best.c * 1000) / 1000, ocr_containment: ocrContainment };
  if (!translated) return { ...out, reason: 'matched an English edition: its text is not our translation' };
  if (ocrContainment >= best.c / 2) return { ...out, reason: 'the words are on the printed page (OCR): not our translation' };
  if (best.c < MIN_CONTAINMENT) return { ...out, reason: 'below containment threshold' };
  return { ...out, ours: true, reason: 'our translation' };
}
