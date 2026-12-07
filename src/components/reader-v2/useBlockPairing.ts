'use client';

import { useEffect, type RefObject } from 'react';

// Which transcription block goes with which English block (#1283). A map in
// the Theatrum carries a dozen text boxes, and its transcription and English
// list them in the same order; a reader looking at the fifth English
// paragraph had no way to tell which Latin one it came from.
//
// Pairing is by POSITION, so it is offered only when both panes render the
// same number of blocks: where the counts differ, any pairing would be a
// guess, and nothing is shown. This is the rendered text, not the stored
// markup, so it follows whatever the pane shows (notes on or off included).
// Trace (TraceAlignment) is the phrase-level, model-aligned version; this is
// the cheap structural one, and it stands down while Trace is on.

const BLOCK_SEL = 'p, h1, h2, h3, h4, h5, h6, li, div.text-center';
const LIT = 'data-pair-lit';

/** Text in `el` that is the page's own, i.e. not inside an editorial note or image description. */
function pageText(el: HTMLElement): string {
  let editorial = 0;
  el.querySelectorAll('[data-editorial]').forEach(n => {
    if (!n.parentElement?.closest('[data-editorial]')) editorial += (n.textContent || '').trim().length;
  });
  const own = (el.textContent || '').trim();
  return editorial >= own.length ? '' : own;
}

/**
 * The leaf text blocks of the prose in one pane, in reading order. A block
 * that is only our own note or image description is left out: the model puts
 * those in different places in the two texts (first in the transcription,
 * second in the English, on Ortelius p.32), and they are not the page's text.
 */
export function textBlocks(pane: HTMLElement): HTMLElement[] {
  const root = pane.querySelector('.prose-manuscript');
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(BLOCK_SEL))
    .filter(el => !el.querySelector(BLOCK_SEL) && !el.closest('[data-editorial]') && pageText(el) !== '');
}

/**
 * Names and numbers in a block: words of four letters or more that start with
 * a capital, and numbers of two digits or more. They are what survives
 * translation (ANIAN, AFRICA, 1579), so they show whether two lists of blocks
 * run in the same order. Spelling is folded the way early print varies it
 * (ſ, æ, u/v, i/j), so AMERICA and AMERICA, or VLTRA and Ultra, still meet.
 */
export function anchors(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.match(/[\p{L}\p{N}]+/gu) || []) {
    const isNum = /^\p{N}{2,}$/u.test(w);
    if (!isNum && !(w.length >= 4 && /^\p{Lu}/u.test(w))) continue;
    out.add(w.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
      .replace(/ſ/g, 's').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/v/g, 'u').replace(/j/g, 'i'));
  }
  return out;
}

/**
 * Whether two equal-length lists of block texts run in the same order. Equal
 * counts are not enough: on Ortelius p.12 the English opens with a title the
 * transcription lacks and drops a block later, so every block in between
 * would pair with its neighbour's translation. Each name that occurs in
 * exactly one block on each side votes: same position, or not. A stray vote
 * against is expected (the transcription of a map can carry the model's own
 * English, "Top Right (Near Japan):"), so the order is trusted unless the
 * votes against reach a quarter of the votes for. Measured on six map pages
 * (2026-11-28): aligned pages 6–30 for, 0 against; p.12 1 for, 13 against.
 */
export function orderAgrees(src: string[], dst: string[]): boolean {
  if (src.length !== dst.length) return false;
  const where = (texts: string[]) => {
    const m = new Map<string, number[]>();
    texts.forEach((t, i) => anchors(t).forEach(a => m.set(a, [...(m.get(a) || []), i])));
    return m;
  };
  const wa = where(src);
  const wb = where(dst);
  let agree = 0;
  let against = 0;
  for (const [name, ia] of wa) {
    const ib = wb.get(name);
    if (!ib || ia.length !== 1 || ib.length !== 1) continue;
    if (ia[0] === ib[0]) agree++; else against++;
  }
  return against * 4 <= agree;
}

const orderCache = new WeakMap<HTMLElement, { key: string; ok: boolean }>();

/** The block under `target` in `from` and its partner in `to`, or null when the panes cannot be paired. */
export function pairFor(target: EventTarget | null, from: HTMLElement, to: HTMLElement): [HTMLElement, HTMLElement] | null {
  if (!(target instanceof Element)) return null;
  const src = textBlocks(from);
  if (src.length < 2) return null;
  const i = src.findIndex(el => el.contains(target));
  if (i < 0) return null;
  const dst = textBlocks(to);
  if (dst.length !== src.length) return null;
  // The order check reads every block, so it is kept per pane pair until the text changes.
  const srcText = src.map(pageText);
  const dstText = dst.map(pageText);
  const key = srcText.join('\u0001') + '\u0002' + dstText.join('\u0001');
  const cached = orderCache.get(from);
  const ok = cached && cached.key === key ? cached.ok : orderAgrees(srcText, dstText);
  orderCache.set(from, { key, ok });
  if (!ok) return null;
  return [src[i], dst[i]];
}

/**
 * Hover a block in either pane and it and its partner light up; click one and
 * the partner is also brought into view in its pane if it is off screen.
 * `onJump` runs just before that scroll, so the caller can hold its pane sync.
 */
export function useBlockPairing(
  aRef: RefObject<HTMLElement | null>,
  bRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  pageKey: string,
  onJump?: () => void,
) {
  useEffect(() => {
    const a = aRef.current;
    const b = bRef.current;
    if (!enabled || !a || !b) return;
    let lit: HTMLElement[] = [];
    const clear = () => {
      for (const el of lit) el.removeAttribute(LIT);
      lit = [];
    };
    const light = (pair: HTMLElement[]) => {
      if (lit.length === pair.length && lit.every((el, i) => el === pair[i])) return;
      clear();
      for (const el of pair) el.setAttribute(LIT, '');
      lit = pair;
    };
    const over = (from: HTMLElement, to: HTMLElement) => (e: MouseEvent) => {
      const pair = pairFor(e.target, from, to);
      if (pair) light(pair); else clear();
    };
    const click = (from: HTMLElement, to: HTMLElement) => (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest('a, button, input, textarea, select, [role="button"]')) return;
      // A click that ends a text selection is copying, not asking for the partner.
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed) return;
      const pair = pairFor(e.target, from, to);
      if (!pair) return;
      light(pair);
      const partner = pair[1];
      const box = to.getBoundingClientRect();
      const r = partner.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) {
        onJump?.();
        to.scrollTop += r.top - box.top - Math.min(box.height / 3, 80);
      }
    };
    const overA = over(a, b), overB = over(b, a);
    const clickA = click(a, b), clickB = click(b, a);
    a.addEventListener('mouseover', overA);
    b.addEventListener('mouseover', overB);
    a.addEventListener('click', clickA);
    b.addEventListener('click', clickB);
    a.addEventListener('mouseleave', clear);
    b.addEventListener('mouseleave', clear);
    return () => {
      clear();
      a.removeEventListener('mouseover', overA);
      b.removeEventListener('mouseover', overB);
      a.removeEventListener('click', clickA);
      b.removeEventListener('click', clickB);
      a.removeEventListener('mouseleave', clear);
      b.removeEventListener('mouseleave', clear);
    };
  }, [aRef, bRef, enabled, pageKey, onJump]);
}
