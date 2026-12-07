/**
 * The Translation Lag chart's data, sized for a page.
 *
 * PRIOR ART: src/components/analytics/charts/chart-utils.ts — scales and ticks
 * only; nothing there groups points or bounds a payload.
 *
 * The chart plots one dot per book at (year composed, year published). Until
 * 2026-11-25 the page sent the chart one full record per book and drew one
 * `<circle>` per book into the HTML. At 35,216 books that was 13 MB of records
 * and 5.5 MB of circles: the page crossed Vercel's 20 MB limit for a prerendered
 * page and every production build failed for 18 hours (three releases).
 *
 * Books at the same position in the same language draw the same dot, and a
 * reader's pointer can reach only one of them. So the chart is sent one CELL per
 * distinct (composed, published, language): how many works it holds, and one
 * work to name in the tooltip. 35,216 books made 19,417 cells. Nothing a reader
 * could see or reach is lost, and the tooltip now says how many works share a dot.
 *
 * `buildLagCells` also bounds the result: over `maxBytes` it sends the dots
 * without the named works (`detail: false`). A chart without titles is a smaller
 * loss than a release that cannot ship.
 */

/** One book, as the page reads it. */
export interface LagPoint {
  title: string;
  author: string;
  slug: string;
  /** Year this edition was published. */
  year: number;
  language: string;
  /** Year the work was composed. */
  composed: number;
  composed_display: string;
  is_first_translation: boolean;
  /** `isPublishedFirstTranslation`: flagged first translation with translated pages. */
  published_first_translation: boolean;
}

/**
 * One dot, as a tuple because the key names would repeat 19,000 times:
 * [composed, published, index into `languages`, works, first translations,
 *  title, author, slug, composed as displayed (0 = the number itself),
 *  1 when the named work is a published first translation].
 * The named work is a first translation when the cell holds one, so the "first
 * translations only" view names the right book.
 */
export type LagCellTuple = [number, number, number, number, number, string, string, string, string | 0, 0 | 1];

export interface LagCells {
  languages: string[];
  cells: LagCellTuple[];
  /** False when the named works were left out to fit `maxBytes`. */
  detail: boolean;
}

/** One dot, decoded for the chart. */
export interface LagCell {
  composed: number;
  year: number;
  language: string;
  works: number;
  firstTranslations: number;
  title: string;
  author: string;
  slug: string;
  composedDisplay: string;
  publishedFirstTranslation: boolean;
}

/** Tooltip titles are one line in a narrow box; a long title is cut here, not in the browser. */
const MAX_TITLE_LENGTH = 110;
const MAX_AUTHOR_LENGTH = 60;

/**
 * The most the chart's data may weigh as JSON. The page limit is 20 MB and the
 * data is written into the page; 6 MB leaves room for the rest and for growth.
 * Measured 2026-11-25: 3.5 MB.
 */
export const LAG_CELLS_MAX_BYTES = 6_000_000;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

export function buildLagCells(points: LagPoint[], maxBytes = LAG_CELLS_MAX_BYTES): LagCells {
  const languages: string[] = [];
  const languageIndex = new Map<string, number>();
  const byKey = new Map<string, { tuple: LagCellTuple; namedIsFirst: boolean }>();

  for (const p of points) {
    let li = languageIndex.get(p.language);
    if (li === undefined) {
      li = languages.length;
      languages.push(p.language);
      languageIndex.set(p.language, li);
    }
    const key = `${p.composed}|${p.year}|${li}`;
    const named = (): LagCellTuple => [
      p.composed, p.year, li!, 1, p.is_first_translation ? 1 : 0,
      clip(p.title || '', MAX_TITLE_LENGTH), clip(p.author || '', MAX_AUTHOR_LENGTH), p.slug || '',
      p.composed_display === String(p.composed) ? 0 : p.composed_display,
      p.published_first_translation ? 1 : 0,
    ];
    const cell = byKey.get(key);
    if (!cell) {
      byKey.set(key, { tuple: named(), namedIsFirst: p.is_first_translation });
      continue;
    }
    const works = cell.tuple[3] + 1;
    const firsts = cell.tuple[4] + (p.is_first_translation ? 1 : 0);
    // The first first-translation in a cell takes over as the named work.
    if (p.is_first_translation && !cell.namedIsFirst) {
      cell.tuple = named();
      cell.namedIsFirst = true;
    }
    cell.tuple[3] = works;
    cell.tuple[4] = firsts;
  }

  const cells = [...byKey.values()].map((c) => c.tuple);
  const full: LagCells = { languages, cells, detail: true };
  if (JSON.stringify(full).length <= maxBytes) return full;

  console.error(
    `[translation-lag] chart data is over ${maxBytes} bytes with ${cells.length} cells; sending dots without titles`,
  );
  return {
    languages,
    cells: cells.map((c): LagCellTuple => [c[0], c[1], c[2], c[3], c[4], '', '', '', 0, 0]),
    detail: false,
  };
}

export function decodeLagCells(data: LagCells): LagCell[] {
  return data.cells.map((c) => ({
    composed: c[0],
    year: c[1],
    language: data.languages[c[2]] ?? 'Unknown',
    works: c[3],
    firstTranslations: c[4],
    title: c[5],
    author: c[6],
    slug: c[7],
    composedDisplay: c[8] === 0 ? String(c[0]) : c[8],
    publishedFirstTranslation: c[9] === 1,
  }));
}
