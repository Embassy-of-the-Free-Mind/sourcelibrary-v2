/**
 * Numbers for /admin/router/method (#1384). Every value here is copied from a committed file named beside it;
 * tests/unit/router-method-example.test.ts re-reads those files and fails if a value here drifts from them.
 * Nothing is estimated: where a committed file does not hold a number, the page leaves the sentence out.
 */

export const TABLE = '2026-11-29-correction-cells-1359';
export const TABLE_PATH = `scripts/eval/estimator/router-table/${TABLE}.json`;
export const RULES_PATH = 'scripts/eval/estimator/router-table/rules.json';

/** rules.json decision_rule and hard_floor: the weights the rule uses today. */
export const RULE = {
  misleadsUsd: 0.01,
  misleadsUsdRange: [0.001, 0.1] as const,
  wrongTextWeight: 3,
  wrongTextDeltaPer1k: 0.15,
  acceptFloorPoints: 5,
  minBooks: 10,
  /** The judge's labels deflated by the 80-defect re-check (#6740): misleads x 0.625, wrong text x 0.8. */
  recheck: { misleads: 0.625, wrongText: 0.8 },
  hardFloor: { rate: 0.02, p: 0.9, classes: ['O1', 'O2', 'I1', 'I2', 'I6', 'T14', 'invented'] },
  /** rules.json fees.default_plan_month_usd: the committed table keeps quota shares, not dollars. */
  planMonthUsd: 200,
  /** rules.json stages.agy.agy_share and stages['agy-read'].agy_share: the share of one monthly agy plan that one call uses. */
  agySharePerCall: 4.45e-6,
  /** rules.json typed_edition: where a typed edition exists, measured character error decides. */
  typedEdition: { margin: 0.02, minPages: 10 },
};

export interface ExampleRoute {
  id: string;
  plain: string;
  /**
   * Share of the fleet's free weekly agy capacity one page uses (route.share in the table; build.py: draw / free capacity,
   * so pages x share = weeks to clear). It is a capacity figure, NOT a price: multiplying it by the plan fee overstates the
   * price about six times (the page did that until 2026-11-30). 0 = text already stored.
   */
  share: number;
  /** agy calls per page (route.units). */
  calls: number;
  books: number;
  pages: number;
  /** Raw judge rates per 1,000 words (defects.*_per_1k). */
  cosmeticPer1k: number;
  misleadsPer1k: number;
  wrongTextPer1k: number;
  /** Posterior means the rule uses (defects.*_per_1k_posterior[1]). */
  misleadsPost: number;
  wrongTextPost: number;
  /** Weighted errors a page, as the table prints it (defects_rule.defects_per_page). */
  weightedPerPage: number | null;
  passesGates: boolean | null;
  note: string;
}

/** The cell: Latin print whose stored text is a Flash-Lite read. */
export const CELL = {
  id: 'latin-lite/print',
  plain: 'Latin print, where the text we hold was read by Gemini Flash-Lite',
  pagesWaiting: 835238,
  wordsPerPage: 240,
  bar: 'agy-flash-low-read',
  picks: { '0.001': 'pero>agy-flash-low', '0.01': 'agy-flash-low-read', '0.1': 'agy-flash-low-read' } as Record<string, string>,
  decision: 'switch (Derek 2026-11-03: V4, PR #8000)',
  liveRoute: 'agy-flash-low@4-read',
};

export const ROUTES: ExampleRoute[] = [
  {
    id: 'lite', plain: 'Keep the stored Flash-Lite text', share: 0, calls: 0, books: 30, pages: 68,
    cosmeticPer1k: 10.243, misleadsPer1k: 6.829, wrongTextPer1k: 3.018, misleadsPost: 6.7862, wrongTextPost: 3.0386,
    weightedPerPage: 2.7682, passesGates: false, note: 'costs nothing, fails the wrong-text gate',
  },
  {
    id: 'pero>agy-flash-low', plain: 'A GPU engine (PERO) reads, agy corrects', share: 2.6115008448973322e-05, calls: 1.02, books: 10, pages: 41,
    cosmeticPer1k: 4.519, misleadsPer1k: 1.775, wrongTextPer1k: 0.726, misleadsPost: 1.8799, wrongTextPost: 0.8036,
    weightedPerPage: 0.7449, passesGates: true, note: 'passes both gates',
  },
  {
    id: 'agy-flash-low-read', plain: 'agy reads the page image afresh', share: 2.7651185416559988e-05, calls: 1.08, books: 26, pages: 26,
    cosmeticPer1k: 7.224, misleadsPer1k: 1.993, wrongTextPer1k: 0.623, misleadsPost: 2.0877, wrongTextPost: 0.684,
    weightedPerPage: 0.7071, passesGates: true, note: 'passes both gates; its rate is carried from the 2026-10-30 inventory',
  },
];

/** Routes the cell lists that do not enter the comparison, and why (same table). */
export const LEFT_OUT = {
  opus: { id: 'lite>opus', books: 23, pages: 45, misleadsPer1k: 0, wrongTextPer1k: 0 },
  gpuAgy: { id: 'gpu>agy-flash-low', books: 9, pages: 26, misleadsPer1k: 1.073, wrongTextPer1k: 0.215 },
  read4: { id: 'agy-flash-low@4-read', calls: 0.72, k: 20, n: 30 },
};

/**
 * Dollars a page, as build.py usd_per_page prices an agy route: calls a page x the share of a monthly plan one call uses
 * x the plan fee. A stored text or a GPU draft adds nothing.
 */
export const priceUsd = (r: Pick<ExampleRoute, 'calls'>, planMonthUsd = RULE.planMonthUsd) => r.calls * RULE.agySharePerCall * planMonthUsd;

/** Weighted errors a page, recomputed the way build.py decide_defects does. */
export function weightedPerPage(r: Pick<ExampleRoute, 'misleadsPost' | 'wrongTextPost'>, words = CELL.wordsPerPage) {
  return (words / 1000) * (RULE.recheck.misleads * r.misleadsPost + RULE.wrongTextWeight * RULE.recheck.wrongText * r.wrongTextPost);
}

/** Price plus harm, in dollars a page, at a given price for one misleading error. */
export const totalUsd = (r: ExampleRoute, misleadsUsd: number) => priceUsd(r) + misleadsUsd * weightedPerPage(r);

/** The cheapest route that passes the gates at each weight. */
export function pickAt(misleadsUsd: number, routes = ROUTES): string | null {
  const ok = routes.filter((r) => r.passesGates);
  if (!ok.length) return null;
  return ok.reduce((a, b) => (totalUsd(b, misleadsUsd) < totalUsd(a, misleadsUsd) ? b : a)).id;
}

/** The weight at which two routes cost the same: below it the cheaper one wins, above it the cleaner one. */
export function breakEvenUsd(a: ExampleRoute, b: ExampleRoute) {
  const dHarm = weightedPerPage(a) - weightedPerPage(b);
  return dHarm === 0 ? null : (priceUsd(b) - priceUsd(a)) / dHarm;
}

/** The map of cells: every row of the newest build, by what decided it (classify() in the test). */
export type CellKind = 'rule' | 'edition' | 'person' | 'default' | 'hold';
export const CELL_MAP: Record<CellKind, { cells: number; pages: number; label: string }> = {
  rule: { cells: 10, pages: 1536198, label: 'severity rule' },
  edition: { cells: 4, pages: 1596318, label: 'error against a typed edition' },
  person: { cells: 8, pages: 994693, label: "a person's decision" },
  default: { cells: 74, pages: 760360, label: 'agy by default, untested or thin' },
  hold: { cells: 38, pages: 2477867, label: 'on hold' },
};

/** Judge validity (router-optimization-paper.md "Measurement considerations"; current.json greek-lite/manuscript). */
export const JUDGE = {
  print: { sensitivity: 0.82, specificity: 0.85, kappa: 0.64 },
  manuscript: { kappa: 0.29, selfPreference: 0.43, selfPreferenceCi: [0.2, 0.66] as const },
  /** eval-design.md §10.3: the 80-defect re-check and the planted errors of #6740. */
  recheckWrongText: [32, 40] as const,
  recheckMisleads: [25, 40] as const,
  recheckMisleadsCalledWrong: [17, 40] as const,
  plantedLatinGermanFrench: [158, 160] as const,
  plantedTibetan: [16, 20] as const,
};

/** router-optimization-paper.md: the book's share of variance, the per-page signal, and V3 on the rule. */
export const STATS = {
  icc: 0.38,
  perPageAuc: 0.66,
  v3: { over: 11, of: 13, low: 18, high: 47, date: '2026-11-07' },
};
