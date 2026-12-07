// Every figure on /quality/handwriting (#1761), copied from the experiment record named beside it, or from the
// score file that record names, and checked against that file on 2026-12-03. Change a figure only together with its
// record. Rates are drawn from k and n on the page, never retyped; error rates are stored as measured.
//
// Three kinds of evidence, never mixed in one chart:
//   people  - scored against people's transcriptions of the same page (the strongest);
//   edition - scored against a typed edition of the same text (the edition differs from the manuscript, so a
//             perfect reading still scores above zero: the figure is a floor, not the model's error alone);
//   judge   - judged by a model looking at the page image (weak on handwriting: #7263, below).

const EXP = 'scripts/eval/experiments/';

export const RECORDS = {
  dates1761: `${EXP}2026-12-03-handwriting-dates-by-century-1761.md`,
  mss6544: `${EXP}2026-10-12-manuscripts-thinking-gemini-6544.md`,
  fable92: `${EXP}2026-11-13-fable-manuscripts-92.md`,
  bentham6547: `${EXP}2026-10-12-replicate-published-llm-transcription-6547.md`,
  syriac4746: `${EXP}2026-09-16-syriac-retest-do-the-beth-mardutho-kraken-models-read-4746.md`,
  voc5648: `${EXP}2026-10-02-loghi-vs-gemini-on-voc-handwriting-5648.md`,
  greek6731: `${EXP}2026-10-15-gemini-4-argon-hard-hands-greek-ms-rashi-6731.md`,
  tibetan60: `${EXP}2026-11-12-tibetan-half-leaf-read-60.md`,
  typed1028: `${EXP}2026-11-26-typed-edition-decides-1028.md`,
  siku7263: `${EXP}2026-11-04-zh-siku-route-matrix-7263.md`,
  whish5935: `${EXP}2026-10-21-whish147-malayalam-palm-leaf-opus.md`,
  latinReader7947: `${EXP}2026-11-03-latin-manuscript-reader-test-7947.md`,
  latinStrata7947: `${EXP}2026-11-02-latin-strata-why-latin-struggles-7947.md`,
  latinLite1409: `${EXP}2026-12-02-route-latin-lite-manuscript-1409.md`,
  jabir7341: `${EXP}2026-10-25-arabic-manuscript-ocr-gate-jabir-7341.md`,
  hebrew8632: `${EXP}2026-11-13-hebrew-mss-cell-8632.md`,
  collate734: `${EXP}2026-11-22-collate-734.md`,
  persian851: `${EXP}2026-11-24-persian-cell2-851.md`,
  persianMakhzan851: `${EXP}2026-11-25-persian-makhzan-851.md`,
  whishLines5935: `${EXP}2026-10-22-whish147-line-strips.md`,
  japanese845: `${EXP}2026-11-25-cjk-gpu-opus-845.md`,
  korean1409: `${EXP}2026-12-03-route-korean-lite-manuscript-1409.md`,
  greek1026: `${EXP}2026-11-30-greek-ms-opus-1026.md`,
  judge7263: `${EXP}2026-11-01-judge-calibration-churro-7263.md`,
  hidden5795: `${EXP}2026-10-04-hidden-flash-5795.md`,
  mongol5664: `${EXP}2026-10-16-mongol-kanjur-argon-opus-probe-5664.md`,
  train1734: `${EXP}2026-12-03-train-our-own-ocr-model-1734.md`,
} as const;

/**
 * Records not yet on the public mirror (sourcelibrary-v2 last published 18 November 2026), shown as unlinked text so
 * readers do not meet a 404. Remove a key once its file is on v2 (checked 3 December 2026).
 */
export const NOT_MIRRORED: ReadonlySet<keyof typeof RECORDS> = new Set([
  'dates1761', 'typed1028', 'latinLite1409', 'collate734', 'persian851', 'persianMakhzan851', 'japanese845', 'korean1409', 'greek1026',
  'train1734',
]);

/** Issues in the public tracker (sourcelibrary-v2) are linked; later ones live in a private tracker and are cited as text. */
export const PUBLIC_ISSUES = new Set([
  4743, 4746, 5525, 5648, 5664, 5730, 5795, 5935, 6544, 6547, 6731, 7263, 7341, 7947, 8632,
]);

/** Date of the text and of the newest figure on the page. */
export const AS_OF = '3 December 2026';

// ---------------------------------------------------------------------------------------------------------------
// 1. The overview grid: languages down, periods across. One cell per test and period; the best reader measured
//    there, with its kind of evidence. Column indices follow PERIODS.
// ---------------------------------------------------------------------------------------------------------------

/** Centuries as the records count them (the 14th century is 1301–1400), by the midpoint of the catalogue's date. */
export const PERIODS = ['before 13th', '13th', '14th', '15th', '16th', '17th', '18th', '19th', '20th', 'undated'] as const;

export type Kind = 'people' | 'edition' | 'judge';

/** `err` is a share wrong (0-1), lower is better; `k`/`n` is pages accepted; `text` is a cell that has no number. */
export type GridCell = {
  from: number;
  to: number;
  kind: Kind;
  reader: string;
  err?: number;
  k?: number;
  n: number;
  unit: string;
  /** The second judge, where a test ran two. */
  k2?: number;
  /** A general model on the same pages, where a specialist won. */
  vs?: { reader: string; err: number };
  fails?: boolean;
  text?: string;
  issue: number;
  record: keyof typeof RECORDS;
};

export type GridRow = { language: string; what: string; cells: GridCell[] };

export const GRID: GridRow[] = [
  {
    language: 'English',
    what: 'Jeremy Bentham’s papers, 1772–1825',
    cells: [{ from: 6, to: 7, kind: 'people', reader: 'Fable 5.2', err: 0.0373, n: 20, unit: 'pages', issue: 92, record: 'fable92' }],
  },
  {
    language: 'French',
    what: 'French manuscripts, BnF (HTRomance)',
    cells: [{ from: 4, to: 5, kind: 'people', reader: 'Fable 5.2', err: 0.047, n: 20, unit: 'pages', issue: 92, record: 'fable92' }],
  },
  {
    language: 'Latin',
    what: 'medieval hands, abbreviations kept (CREMMA)',
    cells: [{ from: 0, to: 4, kind: 'people', reader: 'Fable 5.2', err: 0.13646, n: 18, unit: 'pages', issue: 92, record: 'fable92' }],
  },
  {
    language: 'Latin',
    what: 'our own manuscripts',
    cells: [
      { from: 4, to: 4, kind: 'judge', reader: 'Opus 5.5', k: 18, n: 18, unit: 'pages', issue: 7947, record: 'latinReader7947' },
      { from: 5, to: 5, kind: 'judge', reader: 'Opus 5.5', k: 12, n: 12, unit: 'pages', issue: 7947, record: 'latinReader7947' },
      { from: 6, to: 6, kind: 'judge', reader: 'Opus 5.5', k: 17, n: 18, unit: 'pages', issue: 7947, record: 'latinReader7947' },
    ],
  },
  {
    language: 'Arabic',
    what: 'Maghrebi hands, BULAC (RASAM)',
    cells: [{ from: 5, to: 7, kind: 'people', reader: 'Fable 5.2', err: 0.0627, n: 17, unit: 'pages', issue: 92, record: 'fable92' }],
  },
  {
    language: 'Arabic',
    what: 'our own manuscripts (Jabir corpus)',
    cells: [{ from: 2, to: 8, kind: 'judge', reader: 'Opus 5.5', k: 22, n: 26, unit: 'pages', issue: 7341, record: 'jabir7341' }],
  },
  {
    language: 'Dutch',
    what: 'VOC archive hands (GLOBALISE)',
    cells: [{ from: 5, to: 6, kind: 'people', reader: 'Loghi (specialist)', err: 0.161, n: 20, unit: 'pages', vs: { reader: 'Gemini Flash', err: 0.252 }, issue: 5648, record: 'voc5648' }],
  },
  {
    language: 'Syriac',
    what: 'two manuscripts, Jerusalem and Vienna',
    cells: [
      { from: 0, to: 2, kind: 'people', reader: 'Kraken Sophro (specialist)', err: 0.1726, n: 20, unit: 'pages', vs: { reader: 'Gemini 3 Flash', err: 0.877 }, issue: 4746, record: 'syriac4746' },
      { from: 4, to: 4, kind: 'people', reader: 'Kraken Sophro (specialist)', err: 0.2322, n: 20, unit: 'pages', vs: { reader: 'Gemini 3 Flash', err: 0.6247 }, issue: 4746, record: 'syriac4746' },
    ],
  },
  {
    language: 'Greek',
    what: 'Proclus and alchemical codices',
    cells: [
      { from: 2, to: 2, kind: 'edition', reader: 'Gemini 4 Argon', err: 0.1821, n: 30, unit: 'pages', issue: 6731, record: 'greek6731' },
      { from: 3, to: 3, kind: 'edition', reader: 'Gemini 4 Argon', err: 0.2745, n: 15, unit: 'pages', issue: 6731, record: 'greek6731' },
    ],
  },
  {
    language: 'Greek',
    what: 'held manuscripts, read from the image alone',
    cells: [{ from: 0, to: 6, kind: 'judge', reader: 'Opus 5.5', k: 11, n: 30, unit: 'pages', issue: 1026, record: 'greek1026' }],
  },
  {
    language: 'Hebrew',
    what: 'our own manuscripts',
    cells: [{ from: 1, to: 8, kind: 'judge', reader: 'Opus 5.5', k: 20, k2: 9, n: 44, unit: 'pages', issue: 8632, record: 'hebrew8632' }],
  },
  {
    language: 'Persian',
    what: 'our own manuscripts, mostly undated',
    cells: [{ from: 9, to: 9, kind: 'judge', reader: 'Opus 5.5, read twice', k: 25, k2: 2, n: 30, unit: 'pages', issue: 851, record: 'persian851' }],
  },
  {
    language: 'Tibetan',
    what: 'Kangyur leaves, British Library EAP',
    cells: [
      { from: 5, to: 5, kind: 'edition', reader: 'BDRC Yigdzin (specialist)', err: 1 - 0.95, n: 38, unit: 'leaves', issue: 60, record: 'dates1761' },
      { from: 6, to: 6, kind: 'edition', reader: 'BDRC Yigdzin (specialist)', err: 1 - 0.97, n: 60, unit: 'leaves', issue: 60, record: 'dates1761' },
    ],
  },
  {
    language: 'Chinese',
    what: 'Siku Quanshu hand copies',
    cells: [{ from: 6, to: 6, kind: 'edition', reader: 'PaddleOCR-VL, then Opus', err: 0.018, n: 33, unit: 'pages', issue: 7263, record: 'siku7263' }],
  },
  {
    language: 'Japanese',
    what: 'cursive manuscripts, 1450–1649',
    cells: [{ from: 3, to: 5, kind: 'judge', reader: 'NDL Koten OCR, then Opus', k: 15, k2: 4, n: 23, unit: 'leaves', issue: 845, record: 'japanese845' }],
  },
  {
    language: 'Korean',
    what: 'our own manuscripts, mostly hanmun',
    cells: [{ from: 2, to: 7, kind: 'judge', reader: 'Flash-Lite, corrected by Opus', k: 21, n: 29, unit: 'pages', issue: 1409, record: 'korean1409' }],
  },
  {
    language: 'Sanskrit',
    what: 'Malayalam script on palm leaf, 1822',
    cells: [{ from: 7, to: 7, kind: 'edition', reader: 'Opus 5.5, Fable 5.1', n: 1, unit: 'manuscript', fails: true, text: 'both decline the page', issue: 5935, record: 'whish5935' }],
  },
];

// ---------------------------------------------------------------------------------------------------------------
// 2. The lead: 75 expert-transcribed pages (Set A). Mean page character error, 95% interval by work.
//    Pro, Opus and Fable from scripts/eval/results/fable-mss-92/score-setA.json (arms stored-pro, OPUS2-d1,
//    FABLE-d1); Flash-Lite from scripts/eval/results/mss-thinking-6544/score-setA.json (arm lite, October,
//    the same pages plus one). Figures in percent.
// ---------------------------------------------------------------------------------------------------------------

export const COLLECTIONS = [
  { key: 'bentham', name: 'English, 18th–19th c.', source: 'Bentham papers, UCL (Bentham R0)', pages: 20 },
  { key: 'htromance', name: 'French, 16th–17th c.', source: 'BnF manuscripts (HTRomance)', pages: 20 },
  { key: 'rasam', name: 'Arabic, Maghrebi, 17th–19th c.', source: 'BULAC manuscripts (RASAM)', pages: 17 },
  { key: 'cremma', name: 'Latin, 12th–16th c.', source: 'medieval manuscripts (CREMMA Medii Aevi)', pages: 18 },
] as const;

type Ci = [number, number, number];
export const SET_A = {
  pages: 75,
  works: 52,
  dates: 'October and November 2026',
  readers: [
    {
      reader: 'Gemini 3.1 Flash-Lite',
      note: 'the reader most of our pages were first read with; October, 72 of 76 pages read',
      issue: 6544,
      record: 'mss6544' as const,
      all: [16.1, 12.1, 20.3] as Ci,
      by: { bentham: [3.8, 1.9, 5.9], htromance: [8.4, 5.8, 10.7], rasam: [24.0, 18.1, 30.2], cremma: [34.5, 25.9, 45.1] } as Record<string, Ci>,
      /** Pages read per collection (by_group.read in the score file); a page not read is left out of the mean. */
      read: { bentham: 20, htromance: 20, rasam: 18, cremma: 14 } as Record<string, number>,
    },
    {
      reader: 'Gemini 3.1 Pro',
      note: 'October, 72 of 75 pages read',
      issue: 92,
      record: 'fable92' as const,
      all: [14.1, 9.6, 19.2] as Ci,
      by: { bentham: [3.3, 1.3, 5.8], htromance: [6.5, 3.9, 9.0], rasam: [17.4, 10.9, 25.1], cremma: [29.5, 17.7, 44.3] } as Record<string, Ci>,
      /** Pages read per collection (by_group.read in the score file); a page not read is left out of the mean. */
      read: { bentham: 17, htromance: 20, rasam: 17, cremma: 18 } as Record<string, number>,
    },
    {
      reader: 'Opus 5.5',
      note: 'November, medium effort, 73 of 75 pages read',
      issue: 92,
      record: 'fable92' as const,
      all: [9.4, 6.8, 12.5] as Ci,
      by: { bentham: [4.1, 2.2, 6.4], htromance: [5.2, 3.3, 6.9], rasam: [10.6, 7.4, 13.8], cremma: [19.7, 11.3, 30.6] } as Record<string, Ci>,
      /** Pages read per collection (by_group.read in the score file); a page not read is left out of the mean. */
      read: { bentham: 20, htromance: 20, rasam: 17, cremma: 16 } as Record<string, number>,
    },
    {
      reader: 'Fable 5.2',
      note: 'November, high effort, 75 of 75 pages read',
      issue: 92,
      record: 'fable92' as const,
      all: [6.9, 5.2, 9.1] as Ci,
      by: { bentham: [3.7, 1.9, 5.7], htromance: [4.7, 3.0, 6.3], rasam: [6.3, 4.5, 8.1], cremma: [13.6, 8.3, 20.8] } as Record<string, Ci>,
      /** Pages read per collection (by_group.read in the score file); a page not read is left out of the mean. */
      read: { bentham: 20, htromance: 20, rasam: 17, cremma: 18 } as Record<string, number>,
      strong: true,
    },
  ],
  /** Paired, same pages: Fable minus Opus (medium), first draw. */
  fableMinusOpus: { points: -3.2, lo: -5.1, hi: -1.7, n: 73 },
  /** By eye: Fable filled an illegible spot with fluent Latin that is not on the page. */
  fableFills: { k: 3, n: 10 },
  /** 14.6% of CREMMA's characters are abbreviation marks; a reader that expands them is charged for it. */
  cremmaAbbrevShare: 14.6,
} as const;

// ---------------------------------------------------------------------------------------------------------------
// 3. By century, on our own Latin manuscripts (#7947). Judged by Opus against the image, second reader on every
//    serious call. Served text: what readers were shown (Flash-Lite era). Reader test: Opus reading the same kind of
//    pages. Books behind each cell in brackets in the record. Cells under 10 pages are not shown.
// ---------------------------------------------------------------------------------------------------------------

export const LATIN_BY_CENTURY = {
  served: [
    { period: '13th', k: 2, n: 15, books: 5 },
    { period: '14th', k: 3, n: 12, books: 4 },
    { period: '15th', k: 19, n: 33, books: 11 },
    { period: '16th', k: 26, n: 42, books: 14 },
    { period: '17th', k: 13, n: 21, books: 7 },
    { period: '18th', k: 15, n: 18, books: 6 },
  ],
  reader: [
    { period: '16th', opus: 18, stored: 11, n: 18, books: 6 },
    { period: '17th', opus: 12, stored: 5, n: 12, books: 4 },
    { period: '18th', opus: 17, stored: 10, n: 18, books: 6 },
  ],
  /** Whole reader test: 78 pages from 26 books. */
  readerAll: { opus: 77, stored: 38, n: 78, books: 26 },
  /** #1409, 30 Latin manuscript pages first read by Flash-Lite: stored text, and Opus correcting it. */
  lite1409: { stored: 3, opus: 25, n: 30 },
} as const;

// ---------------------------------------------------------------------------------------------------------------
// 4. The judge and its limits (#7263): against people's transcriptions of 60 manuscript pages, 20 each in Latin, Greek and Italian (150 verdicts),
//    the Opus judge agrees with them at kappa 0.29 (0.14 to 0.45), and accepts an Opus-written manuscript read
//    43 points more often than the transcriptions warrant (+0.20 to +0.66).
// ---------------------------------------------------------------------------------------------------------------

export const JUDGE_7263 = { kappa: 0.29, lo: 0.14, hi: 0.45, ownFamily: 43, ownLo: 20, ownHi: 66, verdicts: 150, pages: 60 } as const;

// ---------------------------------------------------------------------------------------------------------------
// 5. Failures. Each is the record's own wording, shortened.
// ---------------------------------------------------------------------------------------------------------------

export const SYRIAC_4746 = {
  pages: 40,
  sophro: 0.188,
  flash: 0.736,
  lite: 0.791,
  liteLoops: 16,
} as const;

export const JAPANESE_845 = {
  leaves: 23,
  ndlAccepted: 0,
  ndlInvented: 9,
  ndlOpus: { opusJudge: 15, geminiJudge: 4 },
} as const;

export const MALAYALAM_5935 = {
  manuscript: 'RAS Whish MS 147, Calicut, 1822',
  tileCer: { fable: 0.51, opus: 0.54 },
  /** Leaves scored of 9; each model declined two. */
  leavesScored: 7,
  leaves: 9,
  /** Row-by-row re-score of 22 October (whishLines5935); its noise floor. The 21 October whole-read scorer under-rated half leaves. */
  noiseFloor: 0.7,
  usableBelow: 0.1,
} as const;

/** Sharada manuscripts (eGangotri uploads): 15 of the 22 Sanskrit pages in #5795; Flash-Lite looped on 7 and invented text on 3 adjudicated pages. */
export const SHARADA_5795 = { pages: 15, loops: 7, invented: 3 } as const;

/** Mongolian Kanjur (a woodblock print, not a hand): 0 of 10 pages match the Derge parallel on 8 reads (#5664). */
export const MONGOLIAN_5664 = { pages: 10, reads: 8, labelled: 516, labelsNeeded: 1000 } as const;

/** Hebrew: pages with text not on the leaf, free read judged with the edition, non-square hands (#734). */
export const HEBREW_734 = { invented: 10, nonSquare: 23 } as const;

// ---------------------------------------------------------------------------------------------------------------
// 6. Holdings (scripts/eval/handwriting-1761/holdings.json, counted 2026-12-03): live books (visible, with pages)
//    whose image-based class is handwritten. Years as catalogued.
// ---------------------------------------------------------------------------------------------------------------

export const HOLDINGS = {
  at: '3 December 2026',
  totals: { books: 15841, pages: 2849456, read: 2459447, translated: 883015 },
  unclassed: 9566,
  rows: [
    { language: 'Chinese', books: 12091, pages: 1831981, read: 1631047, translated: 283553, undated: 10336 },
    { language: 'Tibetan', books: 1343, pages: 450431, read: 378913, translated: 231935, undated: 0 },
    { language: 'Latin', books: 610, pages: 126740, read: 112219, translated: 104942, undated: 13 },
    { language: 'Greek', books: 328, pages: 128853, read: 119662, translated: 111461, undated: 18 },
    { language: 'Arabic', books: 195, pages: 33724, read: 27244, translated: 25149, undated: 58 },
    { language: 'Persian', books: 139, pages: 59794, read: 15315, translated: 5762, undated: 18 },
    { language: 'Hebrew', books: 135, pages: 33702, read: 28508, translated: 6571, undated: 7 },
    { language: 'German', books: 109, pages: 29501, read: 20151, translated: 17765, undated: 1 },
    { language: 'Korean', books: 104, pages: 17724, read: 17589, translated: 16350, undated: 8 },
    { language: 'French', books: 99, pages: 21450, read: 17861, translated: 16582, undated: 0 },
    { language: 'Sanskrit', books: 88, pages: 5702, read: 5492, translated: 4757, undated: 2 },
    { language: 'English', books: 69, pages: 16043, read: 14764, translated: 6986, undated: 2 },
    { language: 'Italian', books: 60, pages: 12138, read: 10906, translated: 10219, undated: 1 },
  ],
} as const;

// ---------------------------------------------------------------------------------------------------------------
// 7. One real leaf per script, each opened by eye on 2026-12-03. Our own pages (images.sourcelibrary.org, the
//    display copy the reader uses). Dates are the catalogue's.
// ---------------------------------------------------------------------------------------------------------------

export type Leaf = {
  script: string;
  bookId: string;
  page: number;
  title: string;
  date: string;
  library: string;
  image: string;
  width: number;
  height: number;
  alt: string;
  result: string;
  issue: number;
};

export const LEAVES: Leaf[] = [
  {
    script: 'Latin',
    bookId: '699065a1726f64800c10bff7',
    page: 98,
    title: 'Texts on Prognostication (MS. Ashmole 304)',
    date: 'c. 1250',
    library: 'Bodleian Library',
    image: 'https://images.sourcelibrary.org/pages/699065a1726f64800c10bff7/0098.jpg',
    width: 1200,
    height: 1424,
    alt: 'A parchment page in a Gothic book hand, two sections headed by red and blue initials, with drawn birds in the margins and a ruler at the left.',
    result: 'Medieval Latin is the hardest hand we score: 13.6% of characters wrong for the best reader.',
    issue: 92,
  },
  {
    script: 'Greek',
    bookId: '69a5e5e385fa13e734e41894',
    page: 192,
    title: 'Proclus, Commentary on the Timaeus (Grec 1839)',
    date: '1350–1375',
    library: 'Bibliothèque nationale de France',
    image: 'https://images.sourcelibrary.org/pages/69a5e5e385fa13e734e41894/0192.jpg',
    width: 2000,
    height: 2808,
    alt: 'A paper page of Greek minuscule in brown ink, one column, with two red initials and marginal notes.',
    result: 'Against the printed edition, 18% of characters differ for the best reader on this codex and one other of the 14th century.',
    issue: 6731,
  },
  {
    script: 'Syriac',
    bookId: '69a5f25a0a8b44a5d9dc961e',
    page: 348,
    title: 'New Testament (Peshitta)',
    date: '894',
    library: 'Bibliothèque nationale de France',
    image: 'https://images.sourcelibrary.org/pages/69a5f25a0a8b44a5d9dc961e/0348.jpg',
    width: 2872,
    height: 4174,
    alt: 'A worn parchment leaf of Syriac script in one column, with a red heading and small red and green ornaments in the margins.',
    result: 'General models get most of a Syriac line wrong; a specialist reader gets 17–23% wrong.',
    issue: 4746,
  },
  {
    script: 'Hebrew',
    bookId: '69b3e677304c1c6b3950b41f',
    page: 172,
    title: 'Zohar on Genesis–Exodus',
    date: '1526–1575',
    library: 'Bodleian Library',
    image: 'https://images.sourcelibrary.org/pages/69b3e677304c1c6b3950b41f/0172.jpg',
    width: 1200,
    height: 1607,
    alt: 'A paper page of Hebrew semi-cursive script, densely written, with notes in the right margin and a ruler at the right.',
    result: 'On semi-cursive hands like this one, a free reading put text that is not on the page on 10 of 23.',
    issue: 734,
  },
  {
    script: 'Arabic',
    bookId: '69c1b7bb8522835be8448e80',
    page: 57,
    title: 'Ijtimāʿ al-shaml fī ṭarīq al-raml (geomancy)',
    date: '1477',
    library: 'Chester Beatty Library',
    image: 'https://images.sourcelibrary.org/pages/69c1b7bb8522835be8448e80/0057.jpg',
    width: 2000,
    height: 2684,
    alt: 'A paper page of large, fully vowelled Arabic naskh, eleven lines inside a ruled red and blue frame, with a water stain at the top.',
    result: 'A clear, vowelled hand. Our own Arabic books are judged page by page; scholars’ transcriptions exist only for the RASAM pages in the test above.',
    issue: 1409,
  },
  {
    script: 'Persian',
    bookId: '69c1b8db8522835be844c047',
    page: 27,
    title: 'Rūmī, Mas̲navī (Persian MS 21)',
    date: '1633–1635',
    library: 'John Rylands Library, Manchester',
    image: 'https://images.sourcelibrary.org/pages/69c1b8db8522835be844c047/0027.jpg',
    width: 1200,
    height: 2092,
    alt: 'A page of Persian verse in nastaʿlīq, four columns in a ruled frame with red headings, and more verse written diagonally in the margins.',
    result: 'Verse in four columns and in the margins, so the order of the lines has to be worked out before the words. Persian manuscripts are judged, and scored against typed editions of the poems, not yet against a transcription of the page.',
    issue: 5525,
  },
  {
    script: 'Tibetan',
    bookId: '69e7aab880b52390feb197a8',
    page: 153,
    title: 'Thadrak Kanjur, rGyud ʾbum, vol. Ka',
    date: '18th century',
    library: 'British Library (EAP310)',
    image: 'https://images.sourcelibrary.org/pages/69e7aab880b52390feb197a8/0153.jpg',
    width: 1200,
    height: 800,
    alt: 'Two long Tibetan manuscript leaves, seven lines of script each, photographed with a colour card and rulers.',
    result: 'A specialist reader matches the printed Kangyur on 97% of syllables (median leaf).',
    issue: 60,
  },
  {
    script: 'Chinese',
    bookId: '6a3cc22ef9474f825c1752e8',
    page: 51,
    title: '易翼宗 (Wings of the I Ching), Siku Quanshu copy',
    date: '1773',
    library: 'Internet Archive',
    image: 'https://images.sourcelibrary.org/pages/6a3cc22ef9474f825c1752e8/0051.jpg',
    width: 1200,
    height: 1579,
    alt: 'A page of regular Chinese script in eight ruled vertical columns, with the title of the Siku Quanshu in the centre fold.',
    result: 'A copyist’s regular hand. On 33 Siku pages of the 18th century, 1.8% of characters differ from the typed text.',
    issue: 7263,
  },
  {
    script: 'Japanese',
    bookId: '69f33b3d876dd827cbc589d4',
    page: 17,
    title: 'Bunshō',
    date: '1600',
    library: 'Harvard Library',
    image: 'https://images.sourcelibrary.org/pages/69f33b3d876dd827cbc589d4/0017.jpg',
    width: 2000,
    height: 727,
    alt: 'An open book of flowing Japanese cursive kana in vertical lines across two pages.',
    result: 'Cursive kana. A specialist reader (NDL Koten OCR) read Edo-period cursive coherently by eye in September; on 23 leaves of 1450–1649 it passed none. The text shown with this leaf is that reader’s draft.',
    issue: 4743,
  },
  {
    script: 'Malayalam',
    bookId: '6ad845ec6037414ddef152af',
    page: 5,
    title: 'Sāṅkhyasaptati with commentaries (Whish MS 147)',
    date: '1822',
    library: 'Royal Asiatic Society',
    image: 'https://images.sourcelibrary.org/pages/6ad845ec6037414ddef152af/sp6ada9a5685108f5f35c9ec0a.jpg',
    width: 2400,
    height: 722,
    alt: 'A palm leaf strung on two cords, with five short lines of Malayalam script incised and inked, and a Royal Asiatic Society stamp.',
    result: 'The contents leaf, in a large Malayalam hand, which Opus could read. On the Sanskrit leaves that follow, whole-leaf reads were declined, and read in pieces about half the characters differ from the edition.',
    issue: 5935,
  },
];

// ---------------------------------------------------------------------------------------------------------------
// 8. Specialist readers. "Have": measured on handwriting, figures from the records named. "Need": candidates
//    checked on the web on 2026-12-03 to exist, be open and have downloadable weights; none is tested by us.
// ---------------------------------------------------------------------------------------------------------------

export const HAVE = [
  { script: 'Tibetan', reader: 'BDRC Yigdzin, then a Gemini correction', result: '2.9% of syllables differ from the Derge Kangyur (median of 29 folios)', state: 'In use', issue: 1028, record: 'typed1028' as const },
  { script: 'Chinese hand copies (Siku Quanshu)', reader: 'PaddleOCR-VL, then an Opus correction', result: '5.8% of characters differ from the typed text on the 40 hardest pages (the edition floor is 5.5%)', state: 'In use as a draft', issue: 1028, record: 'typed1028' as const },
  { script: 'Syriac', reader: 'Kraken, Sophro Mhiro model', result: '18.8% line error on 40 pages, against 74–79% for Gemini', state: 'Lane built; books held', issue: 4746, record: 'syriac4746' as const },
  { script: 'Japanese cursive', reader: 'NDL Koten OCR v3', result: 'Coherent on Edo-period cursive by eye; 0 of 23 leaves of 1450–1649 accepted', state: 'Later hands only', issue: 845, record: 'japanese845' as const },
  { script: 'Persian', reader: 'Our adapter trained on OpenITI MAKHZAN, then Opus', result: '26 of 30 pages by the Opus judge, 12 of 30 by the Gemini judge; alone, 0 of 30', state: 'Waits on a person who reads Persian', issue: 851, record: 'persianMakhzan851' as const },
  { script: 'Dutch, VOC hands', reader: 'Loghi', result: '16.1% line error against 25.2% for Gemini Flash, on its own archive', state: 'Tested, not in use', issue: 5648, record: 'voc5648' as const },
  { script: 'Greek minuscule', reader: 'Kraken, a model trained on print', result: '28% of characters differ from the edition, against 22% for Gemini 4 Argon', state: 'Beaten by a general model', issue: 6731, record: 'greek6731' as const },
];

export const NEED = [
  {
    script: 'German Kurrent and chancery hands',
    why: 'Never tested. We hold 109 handwritten German books.',
    candidate: 'TrOCR Kurrent, a line-by-line model for 19th-century German Kurrent from the University of Bern, MIT licence',
    url: 'https://huggingface.co/dh-unibe/trocr-kurrent',
  },
  {
    script: 'Abbreviated medieval Latin',
    why: 'The hardest hand we score (13.6% for Fable, 19.7% for Opus). A key exists: the CREMMA pages.',
    candidate: 'CATMuS Medieval, a Kraken model for medieval Latin and Romance-language manuscripts, abbreviations kept as written',
    url: 'https://zenodo.org/records/15030337',
  },
  {
    script: 'Hebrew cursive and semi-cursive',
    why: 'Text not on the page on 10 of 23 pages written in semi-cursive or cursive rather than square script. No key of our own.',
    candidate: 'BiblIA, a Kraken model for medieval Hebrew manuscripts in Ashkenazi, Italian and Sephardi book hands (a test would show whether it reaches the cursive ones)',
    url: 'https://zenodo.org/records/5468286',
  },
  {
    script: 'Greek minuscule',
    why: 'Opus alone was accepted on 11 of 30 held pages.',
    candidate: 'GreekHTR, a Kraken model for 9th–12th-century minuscule (a preview; its training data is not yet published)',
    url: 'https://zenodo.org/records/15838142',
  },
  {
    script: 'Arabic manuscripts',
    why: 'Judged only. RASAM gives a key for Maghrebi hands.',
    candidate: 'Kraken models released by BULAC for Maghrebi Arabic manuscripts',
    url: 'https://zenodo.org/records/7810571',
  },
  {
    script: 'Japanese before 1650',
    why: 'NDL Koten OCR fails; Opus over its draft is judged 15 of 23 by one judge and 4 of 23 by the other.',
    candidate: null,
    url: null,
  },
  {
    script: 'Mongolian',
    why: 'No general model we tried reads the script. Training is the only road; it waits on labels (516 of about 1,000 columns).',
    candidate: null,
    url: null,
  },
  {
    script: 'Sharada; Malayalam on palm leaf',
    why: 'Sharada: Flash-Lite looped or invented text. Malayalam palm leaf: whole leaves declined, and read in pieces about half the characters differ from the edition.',
    candidate: null,
    url: null,
  },
];

/** The test of Fable on the manuscript cells still undecided (#1752): no result posted at the time of writing. */
export const FABLE_1752 = { issue: 1752, since: '3 December 2026' } as const;
