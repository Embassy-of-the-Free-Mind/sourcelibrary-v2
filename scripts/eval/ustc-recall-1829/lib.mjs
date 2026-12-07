/**
 * v3 #1829: the USTC candidate search, twice over the same index.
 *
 *   proposeOld(book)          the linker's `propose` stage as it stands (surname + rare
 *                             catalogue-title words, year ±1 on the year field, floor 0.4, top 5),
 *                             reproduced line for line so the two searches differ only where we say.
 *   proposeNew(book, facts)   the same, plus words read off our own title page (`facts`, one Sonnet
 *                             read of the image), name stems in any order, a second year taken from
 *                             the USTC imprint ("1535 [=1635]", "1551 [1552]"), and an author match
 *                             alone allowed at an equal year. Each addition has a switch, so a gained
 *                             record can be credited to the addition it needs (`causeOf`).
 *
 * No writes anywhere. The index is our Postgres copy `ustc_editions`, loaded once.
 *
 * PRIOR ART: scripts/catalog-coverage/ustc-edition-link.mjs `propose` — the search measured here; its
 * helpers (fold, toks, surname) are copied because importing that file runs its stages, and it is owned
 * by job ustc-edition-pass-1804 until #1804 closes (not editable from here).
 */
import { newPgClient } from '../../lib/pg-client.mjs';

export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/ſ/g, 's').replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/œ/g, 'oe').replace(/v/g, 'u').replace(/j/g, 'i').replace(/[^a-z\s]/g, ' ');
const STOP = new Set('cum quae quod qui quibus atque etiam sive item nunc primum nova noua nouum libri liber libro tomus tome pars partes und oder der die das des dem den von vnd auff durch sampt ganz gantz eines einer einem neue neuw newe dans avec pour sont leur leurs plus della delle degli nella sopra libro libri como para nuevamente with from that this which their unto'.split(' ').map(fold));
export const toks = (s) => [...new Set(fold(s).split(/\s+/).filter((w) => w.length >= 4 && !STOP.has(w)))];
const surname = (a) => { const s = fold(String(a ?? '').split(/[,(]/)[0]).trim().split(/\s+/); return s.length ? s[s.length - 1] : ''; };
const surnameOfBook = (a) => { if (!a) return ''; const raw = String(a); return raw.includes(',') ? surname(raw) : (fold(raw).trim().split(/\s+/).filter((w) => w.length > 2).pop() || ''); };

/** Every year an edition can be found under: the year field and any year the imprint gives in brackets. */
export function yearsOf(e) {
  const ys = new Set([e.year]);
  const im = String(e.imprint ?? '');
  for (const m of im.matchAll(/\[\s*=?\s*(1[4-7]\d\d)\s*\??\]/g)) ys.add(+m[1]);
  for (const m of im.matchAll(/\b(1[4-7]\d\d)\s*\[\s*=?\s*(1[4-7]\d\d)/g)) { ys.add(+m[1]); ys.add(+m[2]); }
  return [...ys].filter((y) => y >= 1440 && y <= 1710);
}
/** Author stems: every name word of 4+ letters, cut to 5 letters, in any order ("Quintilian" = "Quintilianus" = "quint"). */
const NAME_STOP = new Set(['saint', 'sanct', 'sancto', 'great', 'magni', 'magnu', 'divi', 'diui', 'beati', 'domin', 'doctor', 'author', 'anony', 'unkno', 'various', 'uario', 'other', 'herau', 'trans', 'trad', 'compi', 'editor', 'hrsg']);
export const stems = (s) => [...new Set(fold(s).split(/\s+/).filter((w) => w.length >= 3 && !PARTICLE.has(w)).map((w) => w.slice(0, 5)).filter((w) => !NAME_STOP.has(w)))];
const PARTICLE = new Set(['the', 'von', 'van', 'der', 'den', 'des', 'del', 'della', 'zum', 'and', 'und', 'dit', 'les']);
/** A USTC heading's SURNAME stems ("Basilius (Caesariensis)" → basil; "Quintilianus, Marcus Fabius" → quint): given names do not retrieve. */
export const surStems = (a) => stems(String(a ?? '').split(/[,(]/)[0]);

export async function loadUstc() {
  const pc = newPgClient(); await pc.connect();
  await pc.query('SET statement_timeout = 0');
  const { rows: E } = await pc.query(`SELECT sn, author_1, title, imprint, place, printer_1, year, format, pagination, language_1, work_cluster_id
    FROM ustc_editions WHERE year BETWEEN 1449 AND 1701 AND sn IS NOT NULL`);
  await pc.end();
  const old = new Map(), neu = new Map(), df = new Map(), sdf = new Map(), bySn = new Map();
  const slot = (M, y) => { let Y = M.get(y); if (!Y) M.set(y, Y = { sur: new Map(), tok: new Map(), stem: new Map() }); return Y; };
  const push = (m, k, i) => { const a = m.get(k); if (a) a.push(i); else m.set(k, [i]); };
  for (let i = 0; i < E.length; i++) {
    const e = E[i]; e._t = toks(e.title); e._s = surname(e.author_1); e._st = surStems(e.author_1); e._y = yearsOf(e);
    bySn.set(e.sn, i);
    const O = slot(old, e.year);
    if (e._s) push(O.sur, e._s, i);
    for (const w of e._t) { push(O.tok, w, i); df.set(w, (df.get(w) || 0) + 1); }
    for (const s of e._st) sdf.set(s, (sdf.get(s) || 0) + 1);
    for (const y of e._y) { const N = slot(neu, y); if (e._s) push(N.sur, e._s, i); for (const w of e._t) push(N.tok, w, i); for (const s of e._st) push(N.stem, s, i); }
  }
  const idf = (w) => Math.log(E.length / (1 + (df.get(w) || 0)));
  const sidf = (s) => Math.log(E.length / (1 + (sdf.get(s) || 0)));
  return { E, old, neu, idf, sidf, bySn };
}
const strip = ({ _t, _s, _st, _y, ...e }, score) => ({ ...e, score: +score.toFixed(3) });

/** The linker's propose, unchanged. `b` = { title, original_title, author, year }. */
export function proposeOld(U, b) {
  const { E, old, idf } = U;
  const y = b.year, sur = surnameOfBook(b.author);
  if (!y) return [];
  const bt = toks([b.original_title, b.title].filter(Boolean).join(' ')).filter((w) => idf(w) > 4);
  const wsum = bt.reduce((a, w) => a + idf(w), 0) || 1;
  const score = new Map();
  for (let yy = y - 1; yy <= y + 1; yy++) {
    const Y = old.get(yy); if (!Y) continue;
    const hit = new Set(sur ? Y.sur.get(sur) || [] : []);
    for (const w of bt) for (const i of Y.tok.get(w) || []) hit.add(i);
    for (const i of hit) {
      const e = E[i]; const shared = e._t.filter((w) => bt.includes(w));
      const t = shared.reduce((a, w) => a + idf(w), 0) / wsum;
      const s = t + (sur && e._s === sur ? 0.35 : 0) - (yy === y ? 0 : 0.05);
      if (s >= 0.4) score.set(i, s);
    }
  }
  return [...score.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 5).map(([i, s]) => strip(E[i], s));
}

export const ALL_ON = { pageTitle: true, pageAuthor: true, stem: true, bracketYear: true, pageYear: true, authorAlone: true, imprintBonus: true };

/**
 * The page-words search. `f` = the page facts (or null: catalogue only). `on` switches each addition.
 * Score = best title share (catalogue words or page words, each against its own weight) + author
 * (0.35 when the USTC heading's surname, cut to five letters, is any word of our author's name)
 * − 0.05 a year off + 0.1 place agrees + 0.1 printer word in the imprint. Floor 0.4; an author
 * match alone at the same year is let through. Top five.
 */
export function proposeNew(U, b, f, on = ALL_ON) {
  const { E, neu, old, idf, sidf } = U;
  const years = new Set();
  if (b.year) years.add(b.year);
  if (on.pageYear && f?.year && f.year >= 1440 && f.year <= 1710) years.add(f.year);
  if (!years.size) return [];
  const catT = toks([b.original_title, b.title].filter(Boolean).join(' ')).filter((w) => idf(w) > 4);
  const pageT = on.pageTitle && f?.title ? toks(f.title).filter((w) => idf(w) > 4) : [];
  const wCat = catT.reduce((a, w) => a + idf(w), 0) || 1, wPage = pageT.reduce((a, w) => a + idf(w), 0) || 1;
  const authorText = [b.author, on.pageAuthor ? f?.author : null, on.pageAuthor ? f?.author_heading : null].filter(Boolean).join(' ');
  const sur = surnameOfBook(b.author);
  const st = on.stem ? stems(authorText) : [];
  const place = on.imprintBonus && f?.place_modern ? fold(f.place_modern).trim() : '';
  const prW = on.imprintBonus && f?.printer ? toks(f.printer).filter((w) => w.length >= 5) : [];
  const score = new Map();
  const visit = (i, d) => {
    const e = E[i];
    const tc = e._t.filter((w) => catT.includes(w)).reduce((a, w) => a + idf(w), 0) / wCat;
    const tp = pageT.length ? e._t.filter((w) => pageT.includes(w)).reduce((a, w) => a + idf(w), 0) / wPage : 0;
    let au = 0;
    if (on.stem) { if (e._st.some((s) => st.includes(s))) au = 0.35; }
    else if (sur && e._s === sur) au = 0.35;
    const pl = place && fold(e.place).trim() === place ? 0.1 : 0;
    const imp = fold(`${e.imprint} ${e.printer_1}`);
    const pr = prW.some((w) => imp.includes(w.slice(0, 5))) ? 0.1 : 0;
    const s = Math.max(tc, tp) + au - 0.05 * d + pl + pr;
    if (s >= 0.4 || (on.authorAlone && au >= 0.35 && d === 0)) { if (!score.has(i) || score.get(i) < s) score.set(i, s); }
  };
  const words = [...new Set([...catT, ...pageT])];
  for (const y0 of years) for (let yy = y0 - 1; yy <= y0 + 1; yy++) {
    const d = Math.abs(yy - y0);
    // With bracket years off, an edition is found under its year field only (the old index).
    const X = on.bracketYear ? neu.get(yy) : old.get(yy);
    if (!X) continue;
    const hit = new Set();
    for (const w of words) for (const i of X.tok.get(w) || []) hit.add(i);
    if (on.stem) for (const s of st) for (const i of (on.bracketYear ? X.stem.get(s) || [] : stemIndexOld(U, yy, s))) hit.add(i);
    else if (sur) for (const i of X.sur.get(sur) || []) hit.add(i);
    for (const i of hit) visit(i, d);
  }
  return [...score.entries()].sort((a, b2) => b2[1] - a[1]).slice(0, 5).map(([i, s]) => strip(E[i], s));
}
/** Stem lookup on the year FIELD only (bracket years switched off): built lazily from the bracket-aware index. */
const _so = new Map();
function stemIndexOld(U, y, s) {
  const k = `${y}|${s}`; if (_so.has(k)) return _so.get(k);
  const out = (U.neu.get(y)?.stem.get(s) || []).filter((i) => U.E[i].year === y);
  _so.set(k, out); return out;
}

/**
 * Which addition does a gained record need? Switch each off in turn; an addition whose absence
 * drops `sn` from the top five is necessary. Returns the list of necessary switches.
 */
export function necessary(U, b, f, sn) {
  const need = [];
  for (const k of Object.keys(ALL_ON)) {
    const c = proposeNew(U, b, f, { ...ALL_ON, [k]: false });
    if (!c.some((x) => x.sn === sn)) need.push(k);
  }
  return need;
}

/** The converse: which additions are each ENOUGH on their own (all others off) to put `sn` in the top five? */
export function sufficient(U, b, f, sn) {
  const none = Object.fromEntries(Object.keys(ALL_ON).map((k) => [k, false]));
  return Object.keys(ALL_ON).filter((k) => proposeNew(U, b, f, { ...none, [k]: true }).some((x) => x.sn === sn));
}

/** The record's years and the page's: is the USTC record within one year of what the page prints? */
export function yearFits(e, pageYear, storedYear) {
  const ys = yearsOf(e); const y = pageYear || storedYear;
  return y ? ys.some((x) => Math.abs(x - y) <= 1) : true;
}
