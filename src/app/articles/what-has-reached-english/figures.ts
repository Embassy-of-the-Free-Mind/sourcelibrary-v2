// Every number on /articles/what-has-reached-english, with where it comes from. Recomputed on 2026-12-10 from the
// private ops repo (Embassy-of-the-Free-Mind/sourcelibrary-ops, research/...) as named per block; aggregates only.
// The experiment files that describe each measurement are linked from the page (EXPERIMENTS below).

const EXP = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/blob/main/scripts/eval/experiments/';
export const EXPERIMENTS = {
  ours: `${EXP}2026-12-10-only-english-translation-2094.md`,
  latin: `${EXP}2026-12-10-latin-second-sample-2121.md`,
  hosts: `${EXP}2026-12-10-free-english-translations-by-host-2102.md`,
  shelves: `${EXP}2026-12-10-untranslated-shelves-by-subject-2110.md`,
  decades: `${EXP}2026-12-10-english-translation-over-time-2111.md`,
};

export const MEASURED = '10 December 2026';

// Our frame: works translated and readable in English, one per work_id, English originals left out (#2094, #2102).
export const OUR_WORKS = 20_526;
export const OUR_WORKS_PRE_1800 = 16_554;

export type Rate = { k: number; n: number; lo: number; hi: number };

// research/translation-coverage-2026-12/weighted.json (#2094) with Latin replaced by #2121's two samples combined
// (latin-2121/: 40 of 265 any English, 27 of 265 free), as Derek asked on #2119. Wilson 95% intervals.
// works = our translated works in that language (weights of weighted.json).
export const BY_LANGUAGE: { label: string; works: number; any: Rate; free: Rate; note?: string }[] = [
  { label: 'Greek', works: 714, any: { k: 29, n: 40, lo: 57.2, hi: 83.9 }, free: { k: 15, n: 40, lo: 24.2, hi: 53.0 } },
  { label: 'French', works: 878, any: { k: 21, n: 40, lo: 37.5, hi: 67.1 }, free: { k: 8, n: 40, lo: 10.5, hi: 34.8 } },
  { label: 'Italian', works: 385, any: { k: 19, n: 40, lo: 32.9, hi: 62.5 }, free: { k: 11, n: 40, lo: 16.1, hi: 42.8 } },
  {
    label: 'Sumerian, Sanskrit, Korean, Arabic and others', works: 1_560,
    any: { k: 21, n: 40, lo: 37.5, hi: 67.1 }, free: { k: 15, n: 40, lo: 24.2, hi: 53.0 },
    note: 'All ten Sumerian texts in this group have a free English translation at ETCSL.',
  },
  { label: 'German', works: 3_388, any: { k: 10, n: 40, lo: 14.2, hi: 40.2 }, free: { k: 4, n: 40, lo: 4.0, hi: 23.1 } },
  { label: 'Dutch', works: 522, any: { k: 10, n: 40, lo: 14.2, hi: 40.2 }, free: { k: 6, n: 40, lo: 7.1, hi: 29.1 } },
  {
    label: 'Tibetan', works: 693, any: { k: 9, n: 40, lo: 12.3, hi: 37.5 }, free: { k: 9, n: 40, lo: 12.3, hi: 37.5 },
    note: 'A Tibetan “work” here is a canon volume of up to 78 texts; 17 of the 40 could not be settled.',
  },
  { label: 'Chinese', works: 790, any: { k: 8, n: 40, lo: 10.5, hi: 34.8 }, free: { k: 1, n: 40, lo: 0.4, hi: 12.9 } },
  { label: 'Latin', works: 11_073, any: { k: 40, n: 265, lo: 11.3, hi: 19.9 }, free: { k: 27, n: 265, lo: 7.1, hi: 14.4 } },
];

// Language-weighted over the 20,524 works of #2094's frame (Latin as above): any other English 25.2% (±3.7),
// free online 14.6% (±3.0). Stratified normal intervals. Sample: 520 works in #2094 plus 150 Latin in #2121.
export const OURS_SPLIT = {
  onlyOurs: 74.8, // no other English found (CI 71.1–78.5)
  onlyOursCi: [71.1, 78.5] as const,
  printOnly: 10.6, // another English exists, but none free online (25.2 - 14.6)
  freeElsewhere: 14.6, // another English free online (CI 11.6–17.7)
  onlyFree: 85.4, // no other English free online (CI 82.3–88.4)
  onlyFreeCi: [82.3, 88.4] as const,
  sampled: 670,
};

// #2102: research/translation-coverage-2026-12/hosts-2102/estimates.json. Distinct pre-1800 works in free English
// translation, corrected for precision and duplicate keys, bootstrap 95% CI. upper = every recall miss a new work.
// Specialists: research/translation-coverage-2026-12/specialist-rivals.md (each site's own unit, checked 2026-12-09).
export type HostRow = { label: string; mid: number; lo?: number; hi?: number; upper?: number; unit: string; kind: 'ours' | 'free' | 'specialist' | 'paid' };
export const HOSTS: HostRow[] = [
  { label: 'Source Library, all translated works', mid: OUR_WORKS, unit: 'works', kind: 'ours' },
  { label: 'Source Library, works with a pre-1800 edition', mid: OUR_WORKS_PRE_1800, unit: 'works', kind: 'ours' },
  { label: 'HathiTrust and Internet Archive together', mid: 10_270, lo: 7_673, hi: 13_060, upper: 18_600, unit: 'works', kind: 'free' },
  { label: 'Internet Archive', mid: 8_096, lo: 5_400, hi: 10_992, upper: 15_660, unit: 'works', kind: 'free' },
  { label: 'HathiTrust', mid: 5_142, lo: 3_463, hi: 6_926, upper: 8_884, unit: 'works', kind: 'free' },
  { label: 'Perseus (Scaife)', mid: 2_699, unit: 'works, all languages', kind: 'specialist' },
  { label: '84000 (Tibetan canon)', mid: 629, unit: 'published translations', kind: 'specialist' },
  { label: 'Loeb Classical Library', mid: 520, unit: 'volumes, about; paid', kind: 'paid' },
  { label: 'Sefaria', mid: 461, unit: 'titles with English', kind: 'specialist' },
];

// #2111: research/translation-over-time-2026-12/est.json first_share_of_works (strict). Share of the old works
// appearing in English in each era that were appearing in English for the first time; bootstrap 95% CI.
export const FIRST_SHARE: { era: string; all: Rate & { share: number }; classics: Rate & { share: number } }[] = [
  { era: 'Before 1700', all: { share: 69, lo: 56, hi: 81, k: 0, n: 229 }, classics: { share: 25, lo: 2, hi: 76, k: 0, n: 14 } },
  { era: '1700–1849', all: { share: 40, lo: 24, hi: 58, k: 0, n: 171 }, classics: { share: 3, lo: 0, hi: 13, k: 0, n: 34 } },
  { era: '1850–1949', all: { share: 35, lo: 20, hi: 55, k: 0, n: 112 }, classics: { share: 1, lo: 0, hi: 8, k: 0, n: 22 } },
  { era: '1950–2029', all: { share: 37, lo: 15, hi: 68, k: 0, n: 47 }, classics: { share: 0, lo: 0, hi: 32, k: 0, n: 8 } }, // bootstrap gives 0–0 on 0 of 8; Wilson upper bound shown
];

// #2110: research/untranslated-shelves-2026-12/gap-table.json cells. any = works with an English translation found
// of n sampled (WorldCat + Open Library); adj = adjusted for the check's measured 10% miss rate. 'Other' pools the
// languages named in `other`. Shares shown are 1 - adj (no English).
export const SHELF_COLUMNS = ['Latin', 'German', 'French', 'Italian', 'Hebrew', 'Other'] as const;
export type Cell = { any: number; n: number; adj: number; other?: string };
export const SHELVES: { subject: string; core: boolean; cells: Partial<Record<(typeof SHELF_COLUMNS)[number], Cell>> }[] = [
  { subject: 'Astrology', core: true, cells: { Latin: { any: 10, n: 30, adj: 0.40 }, German: { any: 0, n: 29, adj: 0.10 }, French: { any: 10, n: 28, adj: 0.42 }, Italian: { any: 1, n: 30, adj: 0.13 }, Other: { any: 6, n: 59, adj: 0.19, other: 'Spanish 3 of 30 (adjusted 18%), others 3 of 29 (19%)' } } },
  { subject: 'Rosicrucians', core: true, cells: { Latin: { any: 5, n: 30, adj: 0.25 }, German: { any: 4, n: 30, adj: 0.22 }, Other: { any: 19, n: 29, adj: 0.69, other: 'French, Dutch and others, many of them versions of the manifestos' } } },
  { subject: 'Cabala', core: true, cells: { Latin: { any: 8, n: 30, adj: 0.34 }, Hebrew: { any: 4, n: 29, adj: 0.22 }, Other: { any: 11, n: 30, adj: 0.43, other: 'German, French, Italian and others pooled' } } },
  { subject: 'Mathematics and astronomy', core: false, cells: { Latin: { any: 8, n: 30, adj: 0.34 }, German: { any: 1, n: 30, adj: 0.13 }, French: { any: 4, n: 29, adj: 0.22 }, Italian: { any: 5, n: 30, adj: 0.24 }, Other: { any: 10, n: 30, adj: 0.40 } } },
  { subject: 'Medicine', core: false, cells: { Latin: { any: 9, n: 30, adj: 0.37 }, German: { any: 4, n: 28, adj: 0.23 }, French: { any: 5, n: 28, adj: 0.26 }, Italian: { any: 4, n: 30, adj: 0.22 }, Other: { any: 10, n: 30, adj: 0.40 } } },
  { subject: 'Botany and natural history', core: false, cells: { Latin: { any: 8, n: 28, adj: 0.35 }, German: { any: 6, n: 30, adj: 0.28 }, French: { any: 8, n: 25, adj: 0.38 }, Italian: { any: 8, n: 30, adj: 0.34 }, Other: { any: 8, n: 30, adj: 0.33 } } },
  { subject: 'Natural philosophy', core: false, cells: { Latin: { any: 9, n: 29, adj: 0.38 }, German: { any: 5, n: 30, adj: 0.25 }, French: { any: 7, n: 29, adj: 0.31 }, Italian: { any: 6, n: 30, adj: 0.28 }, Other: { any: 8, n: 26, adj: 0.37 } } },
  { subject: 'Alchemy', core: true, cells: { Latin: { any: 13, n: 30, adj: 0.49 }, German: { any: 9, n: 30, adj: 0.36 }, French: { any: 9, n: 30, adj: 0.37 }, Italian: { any: 8, n: 29, adj: 0.34 }, Other: { any: 10, n: 30, adj: 0.40 } } },
  { subject: 'Magic and occultism', core: true, cells: { Latin: { any: 14, n: 30, adj: 0.52 }, German: { any: 9, n: 28, adj: 0.39 }, French: { any: 7, n: 28, adj: 0.32 }, Italian: { any: 6, n: 30, adj: 0.28 }, Other: { any: 5, n: 26, adj: 0.27 } } },
  { subject: 'Mysticism and theosophy', core: false, cells: { Latin: { any: 17, n: 30, adj: 0.60 }, German: { any: 12, n: 30, adj: 0.45 }, French: { any: 9, n: 30, adj: 0.37 }, Italian: { any: 22, n: 30, adj: 0.76 }, Other: { any: 10, n: 29, adj: 0.41 } } },
  { subject: 'Hermetism', core: true, cells: { Latin: { any: 18, n: 30, adj: 0.64 }, Other: { any: 11, n: 29, adj: 0.43, other: 'all vernaculars pooled' } } },
];
// Subject rows, works-weighted over the cells (gap-table.json subjects): share with any English, adjusted.
export const SHELF_SUBJECT_ADJ: Record<string, number> = {
  Astrology: 0.27, Rosicrucians: 0.29, Cabala: 0.25, 'Mathematics and astronomy': 0.29, Medicine: 0.33,
  'Botany and natural history': 0.34, 'Natural philosophy': 0.35, Alchemy: 0.42, 'Magic and occultism': 0.42,
  'Mysticism and theosophy': 0.49, Hermetism: 0.57,
};
export const SHELF_SAMPLE = 1_470;

// #2110 gap-table.json centuries: share with any English (plain), works-weighted, by century of printing.
export const BY_CENTURY = [
  { label: '1450–1500', core: { p: 59, n: 11 }, adjacent: { p: 28, n: 17 } },
  { label: '1501–1600', core: { p: 38, n: 167 }, adjacent: { p: 43, n: 128 } },
  { label: '1601–1700', core: { p: 33, n: 302 }, adjacent: { p: 26, n: 207 } },
  { label: '1701–1800', core: { p: 14, n: 182 }, adjacent: { p: 18, n: 358 } },
];
