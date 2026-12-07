/**
 * PRIOR ART: scripts/audit/spare-paired-fifths.mjs poolMarkdown() weights the uniform stratum by each cell's served
 * books, but gives one point figure for a period's comment, with no interval, no domain other than the cell and no time
 * series. scripts/eval/quality-paper-stats.mjs and scripts/eval/lib/ hold paired-test and kappa statistics for arm
 * comparisons, not a stratified design estimate. This is the estimator the continuous sample (v3#550) needs, kept pure
 * so tests/unit/quality-sample.test.ts can pin it.
 *
 * quality-sample — design-weighted rates from the paired-fifths uniform stratum (v3#550).
 *
 * The design: served books are drawn uniformly INSIDE language × print/manuscript cells (spare-paired-fifths.mjs), so a
 * book in cell c, where n_c books of a set were read out of N_c served, stands for w = N_c / n_c books. Every estimate
 * over a set of rows (a language, a hand, an era, a month) is the weighted share Σ w·y / Σ w, with w computed inside
 * that set. A cell no row of the set reads is not covered: the figure stands for the cells read, and `coverage` says
 * what share of served books that is.
 *
 * Intervals:
 *   - a cell (equal weights): Wilson 95% on k of n;
 *   - a domain that spans cells (language, hand, era): Wilson 95% at Kish's effective n, (Σw)² / Σw², the usual
 *     approximation for a weighted proportion; n is the books read, n_eff is what the interval was computed on;
 *   - every domain and the headline (reported): the Rao–Wu rescaled stratified bootstrap over BOOKS within cells, with
 *     the finite-population correction, cells read once collapsed for the variance; the interval is Wilson at the
 *     effective n* = p(1−p)/v from that variance (bootstrapDomains). Seeded, so a snapshot is reproducible.
 *   (weightedShare's Wilson-at-Kish-n interval is the fallback where no bootstrap was run.)
 */
import { catalogYear } from './catalogue-year.mjs';
import { mulberry32 } from './paired-fifths.mjs';

export const ERAS = ['before 1501', '1501–1700', '1701–1900', 'after 1900', 'no date'];
/** A cell, language or domain read on fewer books than this is marked indicative on the page (v3#550). */
export const INDICATIVE_BELOW = 20;
/**
 * The book outcomes estimated. fix (the HEADLINE): the check's book verdict is fix, a page whose transcription it scored
 * 2 or lower out of 5, or another leaf's text. serious: any severe defect on any of the pages read (fix or caveat).
 * ocr / english / break: what kind of finding (transcription, served English, page break or wrong leaf); they overlap.
 */
export const METRICS = ['fix', 'serious', 'ocr', 'english', 'break'];
export const HEADLINE_METRIC = 'fix';
/** The book verdicts (show / caveat / fix), weighted on the headline as one stacked distribution. */
export const VERDICTS = ['show', 'caveat', 'fix'];
const Z = 1.959964;

/** The era post-stratum of a book, from its catalogue date (books.year, else the `published` text). */
export function eraOf(book, now = new Date()) {
  const y = catalogYear(book ?? {}, now);
  if (y == null || !Number.isFinite(y)) return 'no date';
  if (y <= 1500) return 'before 1501';
  if (y <= 1700) return '1501–1700';
  if (y <= 1900) return '1701–1900';
  return 'after 1900';
}

/** Wilson score interval for k of n (n may be fractional, an effective n). [lo, hi] as proportions, or null for n = 0. */
export function wilson(k, n, z = Z) {
  if (!(n > 0)) return null;
  const p = Math.min(1, Math.max(0, k / n)), z2 = z * z;
  const den = 1 + z2 / n, mid = (p + z2 / (2 * n)) / den;
  const half = (z / den) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

/** The latest frozen population of each cell in rows (frame.cell_population), else `current[cell]`. */
export function populationsFor(rows, current = {}) {
  const out = {}, at = {};
  for (const r of rows) {
    if (!(r.population > 0)) continue;
    const t = new Date(r.checked_at).getTime();
    if (at[r.cell] == null || t >= at[r.cell]) { at[r.cell] = t; out[r.cell] = r.population; }
  }
  for (const r of rows) if (out[r.cell] == null && current[r.cell] > 0) out[r.cell] = current[r.cell];
  return out;
}

/** Design weights N_c / n_c for the rows of one set. A row whose cell has no population gets weight 0 (left out). */
export function weightsFor(rows, pop) {
  const n = {};
  for (const r of rows) n[r.cell] = (n[r.cell] ?? 0) + 1;
  return rows.map((r) => (pop[r.cell] > 0 ? pop[r.cell] / n[r.cell] : 0));
}

/** Weighted share of `metric` over rows with weights w: { n, k, est, n_eff, ci }. est and ci are proportions. */
export function weightedShare(rows, w, metric = 'serious') {
  let sw = 0, sw2 = 0, sy = 0, n = 0, k = 0;
  rows.forEach((r, i) => {
    if (!(w[i] > 0)) return;
    n++; if (r[metric]) k++;
    sw += w[i]; sw2 += w[i] * w[i]; if (r[metric]) sy += w[i];
  });
  if (!n) return { n: 0, k: 0, est: null, n_eff: 0, ci: null };
  const est = sy / sw, nEff = (sw * sw) / sw2;
  return { n, k, est, n_eff: Math.round(nEff * 10) / 10, ci: wilson(est * nEff, nEff) };
}

const round4 = (x) => (x == null ? null : Math.round(x * 1e4) / 1e4);
const r4ci = (c) => (c ? [round4(c[0]), round4(c[1])] : null);

/**
 * The variance groups of the rescaled bootstrap. A cell read on 2 or more books is its own group, with its sampling
 * fraction f = n_h / N_h. A cell read once carries no variance information of its own, so cells read once are COLLAPSED
 * for the variance only (the point estimate keeps every cell and weight): with the other single-book cells of the same
 * form, else with all single-book cells, else with the smallest cell of the same form (the standard collapsed-strata
 * estimator, conservative; f = 0 in a collapsed group). Returns [{ cells, idx, f, collapsed }].
 */
export function varianceGroups(rows, pop) {
  const byCell = new Map();
  rows.forEach((r, i) => { if (pop[r.cell] > 0) { if (!byCell.has(r.cell)) byCell.set(r.cell, []); byCell.get(r.cell).push(i); } });
  const groups = [], single = [];
  for (const [c, idx] of [...byCell].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (idx.length >= 2) groups.push({ cells: [c], idx, f: Math.min(1, idx.length / pop[c]), collapsed: false });
    else single.push([c, idx]);
  }
  const formOfCell = (c) => String(c).split('/').pop();
  const byForm = new Map();
  for (const [c, idx] of single) { const f = formOfCell(c); if (!byForm.has(f)) byForm.set(f, []); byForm.get(f).push([c, idx]); }
  const leftover = [];
  for (const list of byForm.values()) {
    if (list.length >= 2) groups.push({ cells: list.map(([c]) => c), idx: list.flatMap(([, i]) => i), f: 0, collapsed: true });
    else leftover.push(...list);
  }
  if (leftover.length >= 2) groups.push({ cells: leftover.map(([c]) => c), idx: leftover.flatMap(([, i]) => i), f: 0, collapsed: true });
  else if (leftover.length === 1) {
    const [c, idx] = leftover[0];
    const host = groups.filter((g) => !g.collapsed).sort((a, b) => (formOfCell(b.cells[0]) === formOfCell(c)) - (formOfCell(a.cells[0]) === formOfCell(c)) || a.idx.length - b.idx.length)[0];
    if (host) { host.cells.push(c); host.idx = [...host.idx, ...idx]; host.f = 0; host.collapsed = true; }
    else groups.push({ cells: [c], idx, f: 0, collapsed: true });
  }
  return groups;
}

/**
 * A 95% interval from a point estimate and its variance: Wilson at the effective n* = p(1−p) / v (Fable review, PR
 * #562 M2: a percentile bootstrap put the lower limit at 0 with fixes observed). p is kept off 0 and 1 by half a book
 * of the domain's n so n* stays finite. With no variance at all (one book, no group to borrow from), plain Wilson on n.
 */
export function intervalFromVariance(p, v, n) {
  if (p == null || !(n > 0)) return null;
  if (!(v > 0)) return wilson(p * n, n);
  const pc = Math.min(1 - 0.5 / n, Math.max(0.5 / n, p));
  const nStar = (pc * (1 - pc)) / v;
  return wilson(p * nStar, nStar);
}

/**
 * The stratified bootstrap for many domains at once (v3#550 requirement 6), as the Rao–Wu RESCALED bootstrap (Fable
 * review, PR #562 M1): each draw resamples n_g − 1 BOOKS with replacement inside each variance group (never pages; a
 * row is one book), and a book picked r times gets weight w·(1 − λ + λ·r·n_g/(n_g − 1)), λ = √(1 − f_g), which carries
 * the finite-population correction and does not shrink the variance of a thin cell by (n−1)/n as a naive resample does.
 * Every domain's ratio estimate Σ w·y / Σ w is recomputed per draw; its variance is the draws' variance PLUS, for each
 * group where the domain's books all agree on the metric (a resample cannot vary there), the smoothed binomial term
 * share² · p̃(1−p̃)(1−f)/n with p̃ = (k + ½)/(n + 1). The interval is intervalFromVariance (Wilson at n*).
 * domains: [{ key, keep(row) }]. Returns { est, se, ci, empty } keyed by domain, then metric.
 */
export function bootstrapDomains(rows, pop, domains, metrics = METRICS, { draws = 1000, seed = 550 } = {}) {
  const w = weightsFor(rows, pop);
  const groups = varianceGroups(rows, pop);
  const member = rows.map((r) => domains.map((d, j) => (d.keep(r) ? j : -1)).filter((j) => j >= 0));
  const ys = rows.map((r) => metrics.map((m) => (r[m] ? 1 : 0)));
  const D = domains.length, M = metrics.length;
  // Point estimates.
  const den0 = new Float64Array(D), num0 = new Float64Array(D * M), nD = new Array(D).fill(0);
  rows.forEach((r, i) => { if (!(w[i] > 0)) return; for (const j of member[i]) { den0[j] += w[i]; nD[j]++; for (let m = 0; m < M; m++) num0[j * M + m] += w[i] * ys[i][m]; } });
  // Replicates: running sums for the variance.
  const s1 = new Float64Array(D * M), s2 = new Float64Array(D * M), cnt = new Array(D).fill(0), empty = new Array(D).fill(0);
  const rnd = mulberry32(seed);
  const wStar = new Float64Array(rows.length);
  for (let d = 0; d < draws; d++) {
    wStar.fill(0);
    for (const g of groups) {
      const n = g.idx.length;
      if (n < 2) { for (const i of g.idx) wStar[i] = w[i]; continue; }
      const m = n - 1, lam = Math.sqrt(1 - g.f), r = new Array(n).fill(0);
      for (let t = 0; t < m; t++) r[Math.floor(rnd() * n)]++;
      g.idx.forEach((i, t) => { wStar[i] = w[i] * (1 - lam + (lam * r[t] * n) / m); });
    }
    const den = new Float64Array(D), num = new Float64Array(D * M);
    for (let i = 0; i < rows.length; i++) {
      if (!(wStar[i] > 0)) continue;
      for (const j of member[i]) { den[j] += wStar[i]; for (let m = 0; m < M; m++) num[j * M + m] += wStar[i] * ys[i][m]; }
    }
    for (let j = 0; j < D; j++) {
      if (!(den[j] > 0)) { empty[j]++; continue; }
      cnt[j]++;
      for (let m = 0; m < M; m++) { const e = num[j * M + m] / den[j]; s1[j * M + m] += e; s2[j * M + m] += e * e; }
    }
  }
  // Groups where a domain's books agree: the smoothed term the resample cannot supply.
  const addOn = new Float64Array(D * M);
  for (const g of groups) {
    const wd = new Float64Array(D), nd = new Array(D).fill(0), kd = new Float64Array(D * M);
    for (const i of g.idx) for (const j of member[i]) { wd[j] += w[i]; nd[j]++; for (let m = 0; m < M; m++) kd[j * M + m] += ys[i][m]; }
    for (let j = 0; j < D; j++) {
      if (!nd[j] || !(den0[j] > 0)) continue;
      const share = wd[j] / den0[j];
      for (let m = 0; m < M; m++) {
        const k = kd[j * M + m];
        if (k !== 0 && k !== nd[j]) continue;
        const pt = (k + 0.5) / (nd[j] + 1);
        addOn[j * M + m] += share * share * pt * (1 - pt) * (1 - g.f) / nd[j];
      }
    }
  }
  const est = {}, se = {}, ci = {};
  domains.forEach((dm, j) => {
    est[dm.key] = {}; se[dm.key] = {}; ci[dm.key] = {};
    metrics.forEach((m, k) => {
      const p = den0[j] > 0 ? num0[j * M + k] / den0[j] : null;
      const c = cnt[j];
      const vBoot = c > 1 ? Math.max(0, (s2[j * M + k] - (s1[j * M + k] * s1[j * M + k]) / c) / (c - 1)) : 0;
      const v = vBoot + addOn[j * M + k];
      est[dm.key][m] = p; se[dm.key][m] = p == null ? null : Math.sqrt(v);
      ci[dm.key][m] = intervalFromVariance(p, v, nD[j]);
    });
  });
  return { est, se, ci, empty: Object.fromEntries(domains.map((dm, j) => [dm.key, empty[j]])) };
}

/**
 * Every metric for one domain of a set, weighted inside the set, with the bootstrap's interval and standard error.
 * Indicative when Kish's effective n is under the floor (Fable review M6: a heavy-weighted era of 100 books can stand on
 * an effective 12).
 */
function domain(rows, w, keep, boot) {
  const idx = rows.map((r, i) => (keep(r) ? i : -1)).filter((i) => i >= 0);
  const rs = idx.map((i) => rows[i]), ws = idx.map((i) => w[i]);
  const m = Object.fromEntries(METRICS.map((k) => {
    const s = weightedShare(rs, ws, k);
    const ci = boot?.ci?.[k] ?? s.ci;
    return [k, { k: s.k, est: round4(s.est), ci: r4ci(ci), se: round4(boot?.se?.[k] ?? null), ci_method: boot?.ci?.[k] ? 'bootstrap' : 'wilson' }];
  }));
  const s = weightedShare(rs, ws, HEADLINE_METRIC);
  return { n: s.n, n_eff: s.n_eff, deff: designEffect(ws), indicative: s.n_eff < INDICATIVE_BELOW, ...m };
}

/** The verdict distribution (stacked bar): weighted point shares over the set; they sum to 1. */
function verdictShares(rows, w) {
  const sw = w.reduce((a, x) => a + (x > 0 ? x : 0), 0);
  return Object.fromEntries(VERDICTS.map((v) => [v, sw ? round4(rows.reduce((a, r, i) => a + (w[i] > 0 && r.verdict === v ? w[i] : 0), 0) / sw) : null]));
}

/** Below this median of books per cell a window's interval is marked thin on the page (Fable review M1). */
export const THIN_BELOW = 5;

/**
 * The headline of a set: Σ W_h p̂_h over the cells read (the weighted share), its rescaled-bootstrap interval, the
 * design effect beside n, the verdict distribution, how many frame books the cells read stand for, and `thin` when
 * the median cell holds fewer than THIN_BELOW books (the interval is then rough, and the page says so).
 */
export function headline(rows, pop, { draws = 1000, seed = 550 } = {}) {
  const w = weightsFor(rows, pop);
  const per = {};
  for (const r of rows) if (pop[r.cell] > 0) per[r.cell] = (per[r.cell] ?? 0) + 1;
  const cells = Object.keys(per);
  const covered = cells.reduce((a, c) => a + pop[c], 0);
  const sizes = Object.values(per).sort((a, b) => a - b);
  const median = sizes.length ? (sizes.length % 2 ? sizes[(sizes.length - 1) / 2] : (sizes[sizes.length / 2 - 1] + sizes[sizes.length / 2]) / 2) : 0;
  const b = bootstrapDomains(rows, pop, [{ key: 'all', keep: () => true }], METRICS, { draws, seed });
  const d = domain(rows, w, () => true, { ci: b.ci.all, se: b.se.all });
  const { indicative, ...rest } = d;
  return { ...rest, cells_read: cells.length, frame_books_covered: covered, median_per_cell: median, thin: median < THIN_BELOW, verdicts: verdictShares(rows, w) };
}

/** A book read twice in a set counts once: its latest row. */
export function latestPerBook(rows) {
  const by = new Map();
  for (const r of rows) { const o = by.get(r.book_id); if (!o || new Date(r.checked_at) >= new Date(o.checked_at)) by.set(r.book_id, r); }
  return [...by.values()];
}

const groupBy = (rows, key) => [...new Set(rows.map(key))].filter((x) => x != null).sort();

/**
 * The per-cell, per-language, per-hand, per-era and hand × era tables of one set of rows. Rows: { cell, language, form,
 * era, serious, ocr, english, population?, checked_at }. `pop` is the population per cell for this set.
 */
export function tables(rows, pop, { draws = 1000, seed = 550 } = {}) {
  const w = weightsFor(rows, pop);
  const defs = [];
  const add = (key, keep) => { defs.push({ key, keep }); return key; };
  const cellK = groupBy(rows, (r) => r.cell).map((cell) => [cell, add(`cell:${cell}`, (r) => r.cell === cell)]);
  const langK = groupBy(rows, (r) => r.language).map((language) => [language, add(`lang:${language}`, (r) => r.language === language)]);
  const handK = groupBy(rows, (r) => r.form).map((form) => [form, add(`form:${form}`, (r) => r.form === form)]);
  const eraK = ERAS.filter((e) => rows.some((r) => r.era === e)).map((era) => [era, add(`era:${era}`, (r) => r.era === era)]);
  const heK = handK.flatMap(([form]) => ERAS.filter((e) => rows.some((r) => r.form === form && r.era === e))
    .map((era) => [form, era, add(`he:${form}|${era}`, (r) => r.form === form && r.era === era)]));
  const langFormK = langK.flatMap(([language]) => groupBy(rows.filter((r) => r.language === language), (r) => r.form)
    .map((form) => [language, form, add(`lf:${language}|${form}`, (r) => r.language === language && r.form === form)]));
  const langEraK = langK.flatMap(([language]) => ERAS.filter((e) => rows.some((r) => r.language === language && r.era === e))
    .map((era) => [language, era, add(`le:${language}|${era}`, (r) => r.language === language && r.era === era)]));
  const { ci, se } = bootstrapDomains(rows, pop, defs, METRICS, { draws, seed });
  const keepOf = new Map(defs.map((d) => [d.key, d.keep]));
  const dom = (key) => domain(rows, w, keepOf.get(key), { ci: ci[key], se: se[key] });
  const cells = cellK.map(([cell, k]) => ({ cell, frame_books: pop[cell] ?? null, ...dom(k) }));
  const languages = langK.map(([language, k]) => ({
    language, ...dom(k),
    // The language's own cuts (the page's drill-down): by hand and by era, weighted the same way.
    by_form: langFormK.filter(([l]) => l === language).map(([, form, kk]) => ({ form, ...dom(kk) })),
    by_era: langEraK.filter(([l]) => l === language).map(([, era, kk]) => ({ era, ...dom(kk) })),
  }));
  const hands = handK.map(([form, k]) => ({ form, ...dom(k) }));
  const eras = eraK.map(([era, k]) => ({ era, ...dom(k) }));
  const hand_era = heK.map(([form, era, k]) => ({ form, era, ...dom(k) }));
  return { cells, languages, hands, eras, hand_era };
}

const monthOf = (d) => new Date(d).toISOString().slice(0, 7);
/** Monday 00:00 UTC on or before d. */
export function weekStart(d) {
  const t = new Date(d); const day = (t.getUTCDay() + 6) % 7;
  return new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate() - day));
}

/**
 * The headline over time: one point per calendar month, a rolling 8-week window ending at each Monday since the
 * first row (the last window ends now), and the cumulative estimate (all rows before each of those ends). Each point is weighted inside its own rows, with its own frozen populations.
 */
export function timeSeries(rows, current = {}, { draws = 500, seed = 550, now = new Date() } = {}) {
  const point = (all) => { const rs = latestPerBook(all); const pop = populationsFor(rs, current); return headline(rs, pop, { draws, seed }); };
  const months = groupBy(rows, (r) => monthOf(r.checked_at)).map((month) => ({ month, ...point(rows.filter((r) => monthOf(r.checked_at) === month)) }));
  const rolling = [], cumulative = [];
  if (rows.length) {
    const first = Math.min(...rows.map((r) => new Date(r.checked_at).getTime()));
    const ends = [];
    for (let e = weekStart(first).getTime() + 7 * 864e5; e < now.getTime(); e += 7 * 864e5) ends.push(e);
    ends.push(now.getTime());
    for (const e of ends) {
      const rs = rows.filter((r) => { const t = new Date(r.checked_at).getTime(); return t < e && t >= e - 56 * 864e5; });
      if (rs.length) rolling.push({ window_end: new Date(e).toISOString(), window_start: new Date(e - 56 * 864e5).toISOString(), ...point(rs) });
      // Everything read up to this week: the interval narrows as books accumulate (v3#550 page, panel 4).
      const cs = rows.filter((r) => new Date(r.checked_at).getTime() < e);
      if (cs.length) cumulative.push({ window_end: new Date(e).toISOString(), ...point(cs) });
    }
  }
  return { months, rolling, cumulative };
}

/** One controls tally from a round's control items: { kind: { planted, caught } } (only kinds that were planted). */
export function controlTally(items = []) {
  const out = {};
  for (const c of items) {
    if (c.caught == null) continue;
    const t = out[c.kind] ?? (out[c.kind] = { planted: 0, caught: 0 });
    t.planted++; if (c.caught) t.caught++;
  }
  return out;
}

// ── The draw's design (v3#550 Stratification requirements, 2026-11-19) ──

/**
 * A book the check can read (the frame, not the served set): at least MIN_OCR_PAGES transcribed pages, and at least
 * MIN_OCR_SHARE of its pages transcribed. The check reads two facing pages from each fifth of the book, so a served
 * book with only a preview transcribed (25 of 400 pages) cannot be read: measured 2026-11-19 on 40 French books, 19
 * failed to pair and every one was a partial transcription; with >= 80% transcribed, 21 of 21 paired.
 */
export const MIN_OCR_PAGES = 10;
export const MIN_OCR_SHARE = 0.8;
/** Books a cell gets over the last 30 days before any is allocated by Neyman (v3#550 requirement 4). */
export const MONTH_FLOOR = 12;
export const eligibleBook = (b) => { const o = Number(b?.pages_ocr) || 0, n = Number(b?.pages_count) || 0; return o >= MIN_OCR_PAGES && o >= MIN_OCR_SHARE * n; };

/** Largest-remainder integer split of n in proportion to share[k] (> 0), each capped at cap[k]. Seeded ties. */
export function apportion(n, share, cap = {}, rng = Math.random) {
  const out = Object.fromEntries(Object.keys(share).map((k) => [k, 0]));
  let left = n;
  for (let pass = 0; pass < 50 && left > 0; pass++) {
    const open = Object.keys(share).filter((k) => share[k] > 0 && out[k] < (cap[k] ?? Infinity));
    const tot = open.reduce((a, k) => a + share[k], 0);
    if (!open.length || !(tot > 0)) break;
    const raw = open.map((k) => [k, Math.min((left * share[k]) / tot, (cap[k] ?? Infinity) - out[k])]);
    let given = 0;
    for (const [k, x] of raw) { const f = Math.floor(x); out[k] += f; given += f; }
    left -= given;
    // The remainder one at a time, largest fraction first (ties in seeded order), within the caps.
    const rem = raw.map(([k, x]) => [k, x - Math.floor(x), rng()]).filter(([k]) => out[k] < (cap[k] ?? Infinity))
      .sort((a, b) => b[1] - a[1] || a[2] - b[2]);
    for (const [k, f] of rem) { if (left <= 0 || f <= 0) break; out[k]++; left--; }
    if (given === 0 && rem.every(([, f]) => f <= 0)) break;
  }
  return out;
}

/** S_h for Neyman: √(p(1−p)) from the cell's recent rows, p smoothed as (k+1)/(n+2); 0.5 when the cell has none. */
export function cellSd(k = 0, n = 0) {
  if (!(n > 0)) return 0.5;
  const p = (k + 1) / (n + 2);
  return Math.sqrt(p * (1 - p));
}

/**
 * Hybrid allocation (requirement 4) of U books over cells. cells: { h: { N, avail } } (eligible books, books the draw
 * can still take). month: { h: books read this month }. recent: { h: { k, n } } (last 8 weeks, for S_h).
 * First each cell's deficit below the monthly floor (all of it when the deficits fit in U, else in proportion to the
 * deficits); the rest n_h ∝ N_h·S_h. Returns { h: n_h, ... } and the split it used.
 */
export function hybridAllocation({ cells, month = {}, recent = {}, U, floor = MONTH_FLOOR, rng = Math.random }) {
  const avail = Object.fromEntries(Object.entries(cells).map(([h, c]) => [h, Math.max(0, c.avail ?? c.N)]));
  const deficit = Object.fromEntries(Object.keys(cells).map((h) => [h, Math.min(avail[h], Math.max(0, floor - (month[h] ?? 0)))]));
  const totalDef = Object.values(deficit).reduce((a, b) => a + b, 0);
  const floorPart = totalDef <= U ? { ...deficit } : apportion(U, deficit, deficit, rng);
  const used = Object.values(floorPart).reduce((a, b) => a + b, 0);
  const cap = Object.fromEntries(Object.keys(cells).map((h) => [h, avail[h] - floorPart[h]]));
  const ney = Object.fromEntries(Object.entries(cells).map(([h, c]) => [h, c.N * cellSd(recent[h]?.k, recent[h]?.n)]));
  const neyPart = apportion(U - used, ney, cap, rng);
  const n = Object.fromEntries(Object.keys(cells).map((h) => [h, floorPart[h] + (neyPart[h] ?? 0)]));
  return { n, floor: floorPart, neyman: neyPart };
}

/**
 * Implicit stratification by date (requirement 3): a cell's books sorted by catalogue year, ties in seeded order,
 * undated books as one block at the end. `yearOf(b)` returns a number or null.
 */
export function yearSorted(books, yearOf, rng = Math.random) {
  const keyed = books.map((b) => ({ b, y: yearOf(b), t: rng() }));
  keyed.sort((a, b) => ((a.y == null) - (b.y == null)) || (a.y ?? 0) - (b.y ?? 0) || a.t - b.t);
  return keyed.map((x) => x.b);
}

/** Systematic sample of n positions out of N with a random start: interval N/n, positions ⌊u + i·N/n⌋. */
export function systematicPositions(N, n, rng = Math.random) {
  if (!(n > 0) || !(N > 0)) return [];
  if (n >= N) return [...Array(N).keys()];
  const k = N / n, u = rng() * k;
  return Array.from({ length: n }, (_, i) => Math.min(N - 1, Math.floor(u + i * k)));
}

/** Kish's design effect from weighting: n / n_eff (1 = no loss). null for an empty set. */
export function designEffect(w) {
  const ws = w.filter((x) => x > 0);
  if (!ws.length) return null;
  const s = ws.reduce((a, b) => a + b, 0), s2 = ws.reduce((a, b) => a + b * b, 0);
  return Math.round((ws.length / ((s * s) / s2)) * 100) / 100;
}

/** Page-count band for the balance check. */
export const pagesBand = (n) => (n < 50 ? 'under 50' : n < 200 ? '50–199' : n < 500 ? '200–499' : '500 or more');

/**
 * Balance (requirement 8): for each dimension, the frame's share of each category beside the sample's design-weighted
 * share. frame: [{ era, provider, pages }] (eligible books, current cells read). sample: same keys plus weight w.
 * Providers past the top `top` of the frame join "other". Returns [{ dim, rows: [{ cat, frame, sample, diff, z }], max_diff }];
 * z is the gap in standard errors of the frame share at the sample's effective n (|z| > 2 is flagged on the page).
 */
export function balance(frame, sample, w, { top = 8 } = {}) {
  const topProv = new Set(Object.entries(frame.reduce((m, b) => ((m[b.provider] = (m[b.provider] ?? 0) + 1), m), {}))
    .sort((a, b) => b[1] - a[1]).slice(0, top).map(([p]) => p));
  const dims = {
    era: (b) => b.era,
    provider: (b) => (topProv.has(b.provider) ? b.provider : 'other'),
    pages: (b) => pagesBand(b.pages ?? 0),
  };
  const sw = w.reduce((a, b) => a + (b > 0 ? b : 0), 0);
  const sw2 = w.reduce((a, b) => a + (b > 0 ? b * b : 0), 0);
  const nEff = sw2 ? (sw * sw) / sw2 : 0;
  return Object.entries(dims).map(([dim, f]) => {
    const fc = {}, sc = {};
    for (const b of frame) fc[f(b)] = (fc[f(b)] ?? 0) + 1;
    sample.forEach((b, i) => { if (w[i] > 0) sc[f(b)] = (sc[f(b)] ?? 0) + w[i]; });
    const cats = [...new Set([...Object.keys(fc), ...Object.keys(sc)])];
    const rows = cats.map((cat) => {
      const fr = frame.length ? (fc[cat] ?? 0) / frame.length : 0, sa = sw ? (sc[cat] ?? 0) / sw : 0;
      // The gap in standard errors of a share at the sample's effective n (Fable review, PR #562): a 5-point gap is
      // noise at n_eff 100 and a hole at n_eff 1,000.
      const se = nEff ? Math.sqrt((fr * (1 - fr)) / nEff) : null;
      return { cat, frame: round4(fr), sample: round4(sa), diff: round4(sa - fr), z: se ? Math.round(((sa - fr) / se) * 10) / 10 : null };
    }).sort((a, b) => b.frame - a.frame);
    return { dim, rows, max_diff: round4(Math.max(0, ...rows.map((r) => Math.abs(r.diff)))) };
  });
}

// ── By model, by processing date and other page factors (v3 #581) ──
//
// Record, don't stratify: the draw stays language × form; what wrote a page is a DOMAIN of the analysis. The unit is a
// judged page with its serious-error outcome, attributed to the model that wrote that page's text (a transcription error
// to the OCR model, an English-only error to the translation model: attributeUnits). Comparisons are made only inside one
// language × form cell; a pooled effect is the cell-adjusted contrast Σ W_c Δ_c / Σ W_c with W_c the cell's readable
// books, never a marginal rate (marginal rates mostly measure language). Intervals come from the Rao–Wu rescaled bootstrap
// over BOOKS inside each cell (pages of one book are not independent). A comparison with fewer than INDICATIVE_BELOW books
// on either side is indicative. Everything here is observational: a gap goes to a paired-arm test, never to a decision.

/**
 * The judged pages of one row as analysis units, attributed (#581 item 3). pages: [{ page, ocr_err, en_err, served, prov }]
 * where prov is the row's frame.page_provenance entry; served is null when the row recorded no exposure. Returns
 * { ocr: [...], translation: [...], unknown: { ocr, translation }, excluded: { wrong_page } }:
 *   - a page carrying another leaf's text (wrong_page) is left out of both lanes: an image or key fault, not a model's;
 *   - ocr: every judged page whose OCR model is known; y = a serious OCR-stage error (an 'other'-stage error, such as a
 *     page break, is neither model's);
 *   - translation: pages whose English is served and whose translation model is known, and whose transcription had no
 *     serious error (an English error on a misread page is the reader's misreading carried over, not the translator's);
 *     y = a serious English error.
 * Each unit: { book_id, cell, y, model, source, written_at, prompt_version, pipeline, correction, provider, script }.
 * A field credited to a model must be known AND not graded human (a person's text is not the model's), and written_at is
 * dropped when it falls after the check (the page's last touch, not when the model wrote what was judged).
 */
export function attributeUnits(row, pages) {
  const out = { ocr: [], translation: [], unknown: { ocr: 0, translation: 0 }, excluded: { wrong_page: 0 } };
  const checked = row.checked_at ? new Date(row.checked_at) : null;
  for (const p of pages) {
    if (p.wrong_page) { out.excluded.wrong_page++; continue; }
    const e = p.prov;
    const base = { book_id: row.book_id, cell: row.cell, page: p.page, provider: e?.image_provider ?? null, script: e?.script ?? null, imported_at: row.imported_at ?? null, checked_at: row.checked_at };
    const lane = (f) => e?.[f];
    const credited = (f) => !!lane(f)?.known && lane(f).grade !== 'human';
    const writtenAt = (f) => { const w = lane(f).written_at; return w && checked && new Date(w) > checked ? null : w ?? null; };
    const passes = (f) => (e?.correction?.passes ?? []).filter((x) => x.startsWith(`${f === 'ocr' ? 'ocr' : 'translation'}:`));
    const unit = (f, y) => ({ ...base, y: y ? 1 : 0, model: lane(f).model, source: lane(f).source ?? null, written_at: writtenAt(f),
      prompt_version: lane(f).prompt_version ?? null, pipeline: lane(f).pipeline ?? null, correction: e?.correction?.touched == null ? null : passes(f).length > 0 });
    if (credited('ocr')) out.ocr.push(unit('ocr', p.ocr_err)); else out.unknown.ocr++;
    // A served page's English: credited when its model is known; unknown when the page has no provenance entry or an
    // unknown one, or the row recorded no exposure (an entry whose translation is null recorded no English, so it is not counted).
    if (p.served === null && !p.ocr_err && (!e || lane('translation'))) out.unknown.translation++;
    else if (p.served && !p.ocr_err && (!e || lane('translation'))) {
      if (credited('translation')) out.translation.push(unit('translation', p.en_err)); else out.unknown.translation++;
    }
  }
  return out;
}

/** A cell of one language (not the other/<form> pool of small languages, nor unknown/<form>). */
export const isLanguageCell = (c) => !/^(other|unknown)\//.test(String(c));

/** A cell enters a pooled contrast only with at least this many books on each side. */
export const POOL_MIN_BOOKS = 3;
/** A pooled contrast is indicative unless cells at the floor on both sides carry at least this share of its weight. */
export const POOLED_FLOOR_WEIGHT = 0.5;

const quarterOf = (d) => { const t = new Date(d); return `${t.getUTCFullYear()}-Q${Math.floor(t.getUTCMonth() / 3) + 1}`; };
/** The processing period of a unit: month (YYYY-MM) or quarter (YYYY-Qn) of written_at, or 'no date'. */
export const periodOf = (d, by = 'month') => (d ? (by === 'quarter' ? quarterOf(d) : new Date(d).toISOString().slice(0, 7)) : 'no date');

/** Age of a book in the library at the check, from its import (books.created_at). */
export function importAgeBand(importedAt, checkedAt) {
  if (!importedAt) return 'import date not recorded';
  const days = (new Date(checkedAt) - new Date(importedAt)) / 864e5;
  return days < 30 ? 'under 1 month' : days < 91 ? '1–3 months' : days < 182 ? '3–6 months' : '6 months or more';
}

/**
 * The within-cell comparison of one factor (#581 item 3). units: [{ book_id, cell, y, ... }]; levelOf(u) → { level, group }
 * (a level, and the group inside which its levels are compared: 'all' for models, the model for processing periods), or
 * null to leave the unit out. pop: cell → readable books (the pooled weights).
 * Returns {
 *   cells: [{ cell, frame_books, books, levels: [{ level, group, books, pages, k, est, se, ci, indicative }],
 *             contrasts: [{ group, a, b, books_a, books_b, est_a, est_b, diff, se, ci, indicative, beyond }] }],
 *   pooled: [{ group, a, b, cells, books_a, books_b, diff, se, ci, indicative, beyond }],
 * }
 * diff is a − b in proportion points; ci the 95% interval diff ± 1.96·SE from the bootstrap; beyond = the interval leaves
 * out 0. A level's rate is its pages with an error over its pages in the cell (page-weighted: Σk/Σn over its books; the
 * bootstrap resamples books, so the interval still reflects book-to-book variation). 'no date' is never an adjacent period.
 * Contrasts are tested one by one at 95% with no multiplicity adjustment: among dozens a few will leave out 0 by chance,
 * which is acceptable only because a flag sends a gap to a paired-arm test, never to a decision.
 */
export function pageFactor(units, pop, levelOf, { draws = 1000, seed = 581, floor = INDICATIVE_BELOW, pairs = 'all', order = null } = {}) {
  // cell → book → level → { n, k }
  const cells = new Map();
  const meta = new Map(); // level → group
  for (const u of units) {
    const lv = levelOf(u);
    // other/<form> pools small languages: a comparison there would mostly measure language, so it is not made.
    if (!lv || !(pop[u.cell] > 0) || !isLanguageCell(u.cell)) continue;
    meta.set(lv.level, lv.group);
    if (!cells.has(u.cell)) cells.set(u.cell, new Map());
    const books = cells.get(u.cell);
    if (!books.has(u.book_id)) books.set(u.book_id, new Map());
    const t = books.get(u.book_id).get(lv.level) ?? { n: 0, k: 0 };
    t.n++; t.k += u.y; books.get(u.book_id).set(lv.level, t);
  }
  const cellList = [...cells.keys()].sort();
  const bookArr = new Map(cellList.map((c) => [c, [...cells.get(c).values()]]));
  const levelsOf = (c) => [...new Set(bookArr.get(c).flatMap((m) => [...m.keys()]))].sort();
  // Pairs compared inside a cell: two levels of the same group, both read there.
  // 'adjacent': only consecutive levels of a group in `order` (processing periods: each month against the one before).
  const pairsOf = (c) => {
    const ls = levelsOf(c); const out = [];
    if (pairs === 'adjacent') {
      const byG = new Map(); for (const l of ls.filter((x) => !(order && order(x) === 'no date'))) { const g = meta.get(l); if (!byG.has(g)) byG.set(g, []); byG.get(g).push(l); }
      for (const g of byG.values()) { const o = order ? [...g].sort((a, b) => order(a).localeCompare(order(b))) : g; for (let i = 0; i + 1 < o.length; i++) out.push([o[i + 1], o[i]]); }
      return out;
    }
    for (let i = 0; i < ls.length; i++) for (let j = i + 1; j < ls.length; j++) if (meta.get(ls[i]) === meta.get(ls[j])) out.push([ls[i], ls[j]]);
    return out;
  };
  const rateOf = (books, mult, level) => { let n = 0, k = 0; books.forEach((m, i) => { const t = m.get(level); if (t) { n += mult[i] * t.n; k += mult[i] * t.k; } }); return n > 0 ? k / n : null; };
  const ones = new Map(cellList.map((c) => [c, bookArr.get(c).map(() => 1)]));
  // Pooled pairs: every pair read together, each side on at least POOL_MIN_BOOKS books, in at least one cell. A cell with
  // one or two books on a side carries no usable variance and would swamp the pooled interval at its full cell weight.
  const pooledKeys = new Map();
  const nWith = (c, l) => bookArr.get(c).filter((m) => m.has(l)).length;
  for (const c of cellList) for (const [a, b] of pairsOf(c).filter(([x, y]) => nWith(c, x) >= POOL_MIN_BOOKS && nWith(c, y) >= POOL_MIN_BOOKS)) { const k = `${a}\u0000${b}`; if (!pooledKeys.has(k)) pooledKeys.set(k, { a, b, cells: [] }); pooledKeys.get(k).cells.push(c); }
  const pooledOf = (rates) => [...pooledKeys.values()].map(({ a, b, cells: cs }) => {
    let sw = 0, sd = 0;
    for (const c of cs) { const ra = rates.get(c).get(a), rb = rates.get(c).get(b); if (ra == null || rb == null) return null; sw += pop[c]; sd += pop[c] * (ra - rb); }
    return sw > 0 ? sd / sw : null;
  });
  const ratesFor = (mults) => new Map(cellList.map((c) => [c, new Map(levelsOf(c).map((l) => [l, rateOf(bookArr.get(c), mults.get(c), l)]))]));
  const point = ratesFor(ones);
  const pointPooled = pooledOf(point);
  // Bootstrap: Rao–Wu rescaled, n_c − 1 books drawn with replacement inside each cell, λ = √(1 − n_c / N_c).
  const acc = new Map(); // key → { s1, s2, c }
  const add = (key, x) => { if (x == null) return; const a = acc.get(key) ?? { s1: 0, s2: 0, c: 0 }; a.s1 += x; a.s2 += x * x; a.c++; acc.set(key, a); };
  const rnd = mulberry32(seed);
  for (let d = 0; d < draws; d++) {
    const mults = new Map();
    for (const c of cellList) {
      const n = bookArr.get(c).length;
      if (n < 2) { mults.set(c, bookArr.get(c).map(() => 1)); continue; }
      const m = n - 1, lam = Math.sqrt(Math.max(0, 1 - n / pop[c])), r = new Array(n).fill(0);
      for (let t = 0; t < m; t++) r[Math.floor(rnd() * n)]++;
      mults.set(c, r.map((x) => 1 - lam + (lam * x * n) / m));
    }
    const rates = ratesFor(mults);
    for (const c of cellList) {
      for (const [l, x] of rates.get(c)) add(`r|${c}|${l}`, x);
      for (const [a, b] of pairsOf(c)) { const ra = rates.get(c).get(a), rb = rates.get(c).get(b); add(`d|${c}|${a}|${b}`, ra == null || rb == null ? null : ra - rb); }
    }
    pooledOf(rates).forEach((x, i) => add(`p|${i}`, x));
  }
  const booksWith = (c, l) => bookArr.get(c).filter((m) => m.has(l)).length;
  const varOf = (key) => { const a = acc.get(key); return a && a.c > 1 ? Math.max(0, (a.s2 - (a.s1 * a.s1) / a.c) / (a.c - 1)) : 0; };
  // Where the resample cannot vary a level's rate (one book, or every book of the level agrees page for page), the smoothed
  // binomial term p̃(1−p̃)/books stands in, p̃ = (k + ½)/(pages + 1), as bootstrapDomains does for a cell whose books agree.
  const tally = (c, l) => { let n = 0, k = 0; for (const m of bookArr.get(c)) { const t = m.get(l); if (t) { n += t.n; k += t.k; } } return { n, k }; };
  const extraVar = (c, l) => {
    if (varOf(`r|${c}|${l}`) > 1e-12) return 0;
    const { n, k } = tally(c, l), b = booksWith(c, l), pt = (k + 0.5) / (n + 1);
    return (pt * (1 - pt)) / Math.max(1, b);
  };
  const diffOut = (diff, v, booksA, booksB) => {
    const se = Math.sqrt(v), half = Z * se;
    return { diff: round4(diff), se: round4(se), ci: diff == null ? null : [round4(Math.max(-1, diff - half)), round4(Math.min(1, diff + half))], indicative: booksA < floor || booksB < floor, beyond: diff != null && se > 0 && Math.abs(diff) > half };
  };
  const outCells = cellList.map((c) => {
    const levels = levelsOf(c).map((l) => {
      const { n, k } = tally(c, l);
      const b = booksWith(c, l), est = point.get(c).get(l), v = varOf(`r|${c}|${l}`) + extraVar(c, l);
      return { level: l, group: meta.get(l), books: b, pages: n, k, est: round4(est), se: round4(Math.sqrt(v)), ci: r4ci(intervalFromVariance(est, v, b)), indicative: b < floor };
    });
    const contrasts = pairsOf(c).map(([a, b]) => {
      const ra = point.get(c).get(a), rb = point.get(c).get(b), ba = booksWith(c, a), bb = booksWith(c, b);
      return { group: meta.get(a), a, b, books_a: ba, books_b: bb, est_a: round4(ra), est_b: round4(rb), ...diffOut(ra - rb, varOf(`d|${c}|${a}|${b}`) + extraVar(c, a) + extraVar(c, b), ba, bb) };
    });
    return { cell: c, frame_books: pop[c], books: bookArr.get(c).length, levels, contrasts };
  });
  const pooled = [...pooledKeys.values()].map(({ a, b, cells: cs }, i) => {
    const ba = cs.reduce((s, c) => s + booksWith(c, a), 0), bb = cs.reduce((s, c) => s + booksWith(c, b), 0);
    const sw = cs.reduce((t, c) => t + pop[c], 0);
    const extra = cs.reduce((t, c) => t + (pop[c] / sw) ** 2 * (extraVar(c, a) + extraVar(c, b)), 0);
    // Indicative unless the cells at the floor on both sides carry at least half the pooled weight: summed books can clear
    // the floor while most of the weight sits on a 3-vs-3 cell (Fable review, #581).
    const atFloor = cs.filter((c) => booksWith(c, a) >= floor && booksWith(c, b) >= floor).reduce((t, c) => t + pop[c], 0);
    const o = diffOut(pointPooled[i], varOf(`p|${i}`) + extra, ba, bb);
    const indicative = o.indicative || atFloor / sw < POOLED_FLOOR_WEIGHT;
    return { group: meta.get(a), a, b, cells: cs, books_a: ba, books_b: bb, ...o, indicative, weight_at_floor: round4(atFloor / sw) };
  });
  return { cells: outCells, pooled };
}

/**
 * The within-cell model gaps worth a paired-arm test (#581 item 4): contrasts inside one cell, at or above the floor on
 * both sides, whose interval leaves out 0. [{ lane, cell, a, b, est_a, est_b, books_a, books_b, diff, ci }], largest first.
 */
export function modelGapFlags(byLane) {
  const out = [];
  for (const [lane, f] of Object.entries(byLane)) for (const c of f?.cells ?? []) for (const k of c.contrasts) if (k.beyond && !k.indicative) out.push({ lane, cell: c.cell, ...k });
  return out.sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff));
}

// ── v3#811: the page-level rate, repeat-read agreement, and the paired comparison across method versions ──

/**
 * The page-level rate (v3#811 item 6): the share of a cell-weighted library's PAGES that carry a counted finding,
 * books as clusters. A book of cell c stands for N_c / n_c books (weightsFor) and for its page count P (pages_count,
 * else the pages read); its pages read estimate its own rate k/m. The estimate is Σ w·P·(k/m) / Σ w·P, and its interval
 * comes from the same Rao–Wu rescaled bootstrap over BOOKS within cells (varianceGroups) as the book-level headline,
 * Wilson at n* over books (intervalFromVariance). rows: { cell, pages_count, pages_read_n, k: { metric: pages } }.
 * Returns { metric: { est, se, ci, pages_read, pages_hit } , books, pages_read }.
 */
export const PAGE_METRICS = ['any', 'transcription', 'english'];
export function pageLevel(rows, pop, { draws = 1000, seed = 811, metrics = PAGE_METRICS } = {}) {
  const w = weightsFor(rows, pop);
  const keep = rows.map((r, i) => w[i] > 0 && r.pages_read_n > 0);
  const mass = rows.map((r, i) => (keep[i] ? w[i] * (r.pages_count > 0 ? r.pages_count : r.pages_read_n) : 0));
  const y = rows.map((r) => metrics.map((m) => (r.pages_read_n > 0 ? (r.k?.[m] ?? 0) / r.pages_read_n : 0)));
  const groups = varianceGroups(rows.filter((_, i) => keep[i]), pop);
  // varianceGroups indexes the kept rows; map back.
  const keptIdx = rows.map((_, i) => i).filter((i) => keep[i]);
  const ratio = (m, mult) => { let num = 0, den = 0; for (const i of keptIdx) { const x = mass[i] * (mult ? mult[i] : 1); num += x * y[i][m]; den += x; } return den > 0 ? num / den : null; };
  const est = metrics.map((_, m) => ratio(m));
  const s1 = new Float64Array(metrics.length), s2 = new Float64Array(metrics.length);
  let c = 0;
  const rnd = mulberry32(seed), mult = new Float64Array(rows.length);
  for (let d = 0; d < draws; d++) {
    mult.fill(1);
    for (const g of groups) {
      const n = g.idx.length;
      if (n < 2) continue;
      const mm = n - 1, lam = Math.sqrt(1 - g.f), r = new Array(n).fill(0);
      for (let t = 0; t < mm; t++) r[Math.floor(rnd() * n)]++;
      g.idx.forEach((j, t) => { mult[keptIdx[j]] = 1 - lam + (lam * r[t] * n) / mm; });
    }
    const e = metrics.map((_, m) => ratio(m, mult));
    if (e.some((x) => x == null)) continue;
    c++; e.forEach((x, m) => { s1[m] += x; s2[m] += x * x; });
  }
  const books = keptIdx.length;
  const out = { books, pages_read: keptIdx.reduce((a, i) => a + rows[i].pages_read_n, 0) };
  metrics.forEach((name, m) => {
    const v = c > 1 ? Math.max(0, (s2[m] - (s1[m] * s1[m]) / c) / (c - 1)) : 0;
    out[name] = { est: round4(est[m]), se: est[m] == null ? null : round4(Math.sqrt(v)), ci: r4ci(intervalFromVariance(est[m], v, books)),
      pages_hit: keptIdx.reduce((a, i) => a + (rows[i].k?.[name] ?? 0), 0) };
  });
  return out;
}

/** Cohen's kappa for two binary ratings: a = both yes, b = first only, c = second only, d = both no. */
export function kappa2(a, b, c, d) {
  const n = a + b + c + d;
  if (!n) return null;
  const po = (a + d) / n, pe = ((a + b) * (a + c) + (c + d) * (b + d)) / (n * n);
  return pe === 1 ? null : round4((po - pe) / (1 - pe));
}

const pagesKey = (r) => [...(r.pages_read ?? [])].sort((x, y) => x - y).join(',');

/**
 * Repeat-read agreement on fix (v3#811 item 7). rows: { book_id, method_version, pages_read, fix, checked_at, stratum }
 * of any stratum. Two reads of the same book on the same pages under the same method version are a pair; a book read k
 * times gives k − 1 pairs (each read against the one before). Returns per version { pairs, books, agree, agreement,
 * kappa, fix_to_not, not_to_fix, deliberate } (deliberate: pairs whose second read is a uniform-repeat row).
 */
export function repeatAgreement(rows) {
  const by = new Map();
  for (const r of rows) {
    if (!(r.pages_read ?? []).length) continue;
    const k = `${r.method_version}|${r.book_id}|${pagesKey(r)}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(r);
  }
  const out = {};
  for (const [k, rs] of by) {
    if (rs.length < 2) continue;
    const v = k.split('|')[0];
    const t = out[v] ?? (out[v] = { pairs: 0, books: 0, a: 0, b: 0, c: 0, d: 0, deliberate: 0 });
    t.books++;
    rs.sort((x, y) => new Date(x.checked_at) - new Date(y.checked_at));
    for (let i = 1; i < rs.length; i++) {
      const p = rs[i - 1].fix, q = rs[i].fix;
      t.pairs++; if (rs[i].stratum === 'uniform-repeat') t.deliberate++;
      if (p && q) t.a++; else if (p) t.b++; else if (q) t.c++; else t.d++;
    }
  }
  return Object.fromEntries(Object.entries(out).map(([v, t]) => [v, {
    pairs: t.pairs, books: t.books, deliberate: t.deliberate, agree: t.a + t.d, agreement: t.pairs ? round4((t.a + t.d) / t.pairs) : null,
    kappa: kappa2(t.a, t.b, t.c, t.d), both_fix: t.a, fix_to_not: t.b, not_to_fix: t.c, neither: t.d,
  }]));
}

/**
 * The paired comparison across two method versions (v3#811 item 9): books read on the same pages under both, the
 * latest read of each version, fix against fix. shift = (fix under `to`) − (fix under `from`), with the paired
 * (McNemar) standard error √((b + c) − (b − c)²/n) / n and a 95% interval. Returns null when no book was read under both.
 */
export function versionPairs(rows, from, to) {
  const latest = new Map();
  for (const r of rows) {
    if (!(r.pages_read ?? []).length || ![from, to].includes(String(r.method_version))) continue;
    const k = `${r.book_id}|${pagesKey(r)}|${r.method_version}`;
    const o = latest.get(k);
    if (!o || new Date(r.checked_at) >= new Date(o.checked_at)) latest.set(k, r);
  }
  let a = 0, b = 0, c = 0, d = 0;
  const books = new Set();
  for (const [k, r] of latest) {
    if (String(r.method_version) !== from) continue;
    const t = latest.get(k.replace(/\|[^|]*$/, `|${to}`));
    if (!t) continue;
    books.add(r.book_id);
    if (r.fix && t.fix) a++; else if (r.fix) b++; else if (t.fix) c++; else d++;
  }
  const n = a + b + c + d;
  if (!n) return null;
  const shift = (c - b) / n, se = Math.sqrt(Math.max(0, (b + c) - ((b - c) ** 2) / n)) / n, half = Z * se;
  return { from, to, books: books.size, pairs: n, both_fix: a, fix_only_from: b, fix_only_to: c, neither: d,
    agreement: round4((a + d) / n), kappa: kappa2(a, b, c, d), shift: round4(shift), se: round4(se), ci: [round4(shift - half), round4(shift + half)] };
}

/**
 * Text coverage of the frame (v3#811 item 8): how much of the transcribed text readers are served the sample can
 * reach. books: served books { pages_ocr, pages_count, cell? }; outCells: cells out of the frame (cellsOutOfFrame), whose
 * books are counted as not covered. Pages are transcribed pages (pages_ocr).
 */
export function textCoverage(books, outCells = new Set(), cellOfBook = () => null) {
  let served = 0, frame = 0, partial = 0, partialPages = 0, noText = 0, outBooks = 0, outPages = 0;
  for (const b of books) {
    const o = Number(b.pages_ocr) || 0;
    served += o;
    if (!o) { noText++; continue; }
    if (!eligibleBook(b)) { partial++; partialPages += o; continue; }
    if (outCells.has(cellOfBook(b))) { outBooks++; outPages += o; continue; }
    frame += o;
  }
  return { served_text_pages: served, frame_text_pages: frame, share: served ? round4(frame / served) : null,
    partial_books: partial, partial_pages: partialPages, no_text_books: noText,
    left_frame: { cells: [...outCells].sort(), books: outBooks, pages: outPages } };
}
