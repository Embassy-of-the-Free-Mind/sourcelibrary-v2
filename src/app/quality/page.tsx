import { Metadata } from 'next';
import type { ReactNode } from 'react';
import ContentPageLayout from '@/components/layout/ContentPageLayout';
import SiteHeader from '@/components/layout/SiteHeader';
import servedDraw from '../../../scripts/eval/confidence-7866/results/score.json';
import servedGrades from '../../../scripts/eval/confidence-7866/results/served-grades.json';
import bookGradesData from '../../../scripts/eval/confidence-7866/results/book-grades.json';
import judgeCal from '../../../scripts/eval/judge-cal-7866bar-7263/results/score.json';
import threeWay from '../../../scripts/eval/judge-cal-7866bar-7263/results/three-way.json';
import { LEAF, leafHref, PROSE_AS_OF, WAYS } from './content';
import zoo from '../../../scripts/eval/error-zoo/site-2026-11-11.json';
import countRules from '../../../scripts/eval/error-zoo/count-rules-2026-11-24.json';
import heatCells from '../../../scripts/eval/error-zoo/heat-cells-2026-11-11.json';
import testSet from '@/data/test-set-264.json';
import pageErrors from '@/data/page-errors.json';
import errorExamples from './error-examples.json';
import ErrorHeatGrid from './ErrorHeatGrid';
import { MIN_BOOKS, MIN_PAGES, DEFECT_STEP_BOUNDS, testSetAnchors } from '@/lib/error-zoo-heat';


// The Quality Center (#5918): one question for a reader — how far can I trust the text on a page here,
// and in my language? — answered from the #7866 check of live books against the page images, re-graded
// on the rubric's grades (#7933), and set beside the same reviewer's reading of the Internet Archive's OCR
// and of human-typed editions of the same pages (#7941 three-way; #7263 human arm). Voice: .claude/docs/quality-statements.md — describe the
// errors, not the work. Everything that audits these figures (the full grade table, the reviewer's measured
// errors, which engine reads which page, every experiment, what readers reported) is on /quality/record.
// Every number here is read at build time from committed files.
export const revalidate = false;

export const metadata: Metadata = {
  title: 'Quality Center | Source Library',
  description:
    'How accurate the transcriptions in Source Library are: errors per 1,000 words beside the Internet Archive’s OCR and human-typed editions of the same pages, page by page and language by language, what goes wrong, and how to check a page yourself.',
  alternates: { canonical: '/quality' },
};

const RECORD = '/quality/record';
const BLOB = 'https://github.com/Embassy-of-the-Free-Mind/sourcelibrary-v2/blob/main/';
const BOOK_GRADES_FILE = 'scripts/eval/confidence-7866/results/book-grades.json';
const pct = (v: number) => `${Math.round(v * 100)}%`;
const n = (v: number) => v.toLocaleString('en-US');
const one = (v: number) => v.toFixed(1);
const longDate = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/* ── data ── */

type Grade = { pages: number; share: number; ci95: number[] };
const g = servedGrades.bands as Record<string, Grade>;
const frameBooks = Object.values(servedDraw.corpus.frame_books).reduce((a, x) => a + x, 0);
const drawDate = servedDraw.generated_at.slice(0, 10);

/** The same judge-flag rate over the library's printed pages, from the #7866 random draw (#7263 `corpus_7866_judge_proxy_per_1k`). */
const corpusPrint = judgeCal.corpus_7866_judge_proxy_per_1k.print;
const printPer1k = corpusPrint.per_1k;

/** #7263's typed-edition rate, on the same un-normalised basis as the by-language rates: the reference line there. */
const humanPer1k = judgeCal.human_arm.flagged_per_1k;
// Heat-map squares -> their router cells (#1354): each cell links to the test-set group that lists it.
const HEAT_CELL_LINKS = new Map([...testSetAnchors(testSet.cells)].map(([cell, a]) => [cell, `/quality/test-set#${a}`]));

/**
 * Three readings of the same pages (#7941): the Internet Archive's OCR, ours, and a human-typed edition, each put
 * through one normaliser and judged blind by the same reviewer against the page image. Set C (pages drawn at random
 * from Archive-sourced books) is the headline for the Archive against ours; sets A + B (pages that have a typed
 * edition) are the three-way.
 */
type Arm = { arm: string; n_pages: number; flagged_per_1k: number; flagged_per_1k_ci95: number[]; judge_bad: number };
const armOf = (rows: Arm[], arm: string) => {
  const r = rows.find(x => x.arm === arm);
  if (!r) throw new Error(`three-way.json: no ${arm} arm`);
  return r;
};
const twRandom = threeWay.archive_vs_ours_random.by_lang as unknown as Record<string, Arm[]>;
const rndArchive = armOf(twRandom.English, 'archive');
const rndOurs = armOf(twRandom.English, 'ours');
const RANDOM_OTHER = (['Latin', 'German'] as const).map(l => ({ lang: l, archive: armOf(twRandom[l], 'archive'), ours: armOf(twRandom[l], 'ours') }));
const randomPaired = threeWay.paired_flags.random;
const twAll = threeWay.three_way.by_lang.ALL as unknown as Arm[];
const twArchive = armOf(twAll, 'archive');
const twOurs = armOf(twAll, 'ours');
const twHuman = armOf(twAll, 'human');
const twSets = threeWay.cuts.set as unknown as Record<'A' | 'B', Arm[]>;
const scholarly = { ours: armOf(twSets.A, 'ours'), human: armOf(twSets.A, 'human') };
const wikisource = { ours: armOf(twSets.B, 'ours'), human: armOf(twSets.B, 'human') };
const twDate = threeWay.generated_at.slice(0, 10);

/**
 * Five bands, each describing what was found on the page. They state findings, not advice (quality-statements.md).
 * The middle two are split by how many errors there are, not by their kind (#7263): a second reading moved many
 * errors from one kind to the other, so "may" is the honest word.
 */
const serious = ['from_elsewhere', 'mostly_wrong', 'not_this_page'].reduce((a, k) => a + g[k].share, 0);
const BANDS = [
  { key: 'clean', label: 'Clean', what: 'No error found, or one or two slips that change nothing.', share: g.fit_to_quote.share, color: 'bg-stone-800' },
  { key: 'slips', label: 'Small slips only', what: 'Several slips, such as a running head out of place; none changes the sense.', share: g.fit_to_read.share, color: 'bg-stone-400' },
  { key: 'some', label: 'Some errors that may change the meaning', what: '1 or 2 on the page: a misread word, a wrong number, a phrase dropped.', share: g.some_errors.share, color: 'bg-amber-300' },
  { key: 'many', label: 'Many errors that may change the meaning', what: '3 or more on the page.', share: g.many_errors.share, color: 'bg-amber-600' },
  { key: 'serious', label: 'Mostly wrong, or another page’s text', what: 'A page found to carry another page’s text is withheld.', share: serious, color: 'bg-amber-900' },
];

/** Languages with at least three books in the draw, fewest errors first. */
const LANGS = servedGrades.by_language
  .filter(r => r.books >= 3)
  .sort((x, y) => x.severe_per_1k - y.severe_per_1k);
const UNIT: Record<string, string> = { words: 'words', 'Han characters': 'characters', syllables: 'syllables' };
const WORD_LANGS = LANGS.filter(r => r.unit === 'words');
const OTHER_LANGS = LANGS.filter(r => r.unit !== 'words');
const RATE_MAX = Math.ceil(Math.max(...LANGS.map(r => r.severe_per_1k)) / 5) * 5;

/** Page shares for a cut of the draw: nothing that changes the sense / 1 or 2 errors that may / 3 or more / the rest. */
type Shares = { says_what_the_page_says: number; some_errors: number; many_errors: number; severe_per_1k?: number };
const periods = (servedGrades as unknown as { by_period: Record<string, Shares & { books: number }> }).by_period;
const PERIOD_ORDER = ['before 1500', '1500–1599', '1600–1699', '1700–1799', '1800–1899', '1900 and later'];
const PERIOD_ROWS = PERIOD_ORDER.filter(k => periods[k]).map(k => ({ key: k, ...periods[k] }));
const PERIOD_UNKNOWN = periods.unknown;
const scripts = servedGrades.by_script as unknown as Record<string, Shares & { books: number }>;
const SCRIPT_ROWS = [['print', 'Print'], ['manuscript', 'Manuscript']]
  .filter(([k]) => scripts[k])
  .map(([k, label]) => ({ key: k, label, ...scripts[k] }));

/* ── what goes wrong, by kind (#811) ──
   The ten-page check since 21 November 2026 grades every difference it notes with the scan open (critical / major /
   minor, sure or unsure; scripts/lib/severity-rubric.mjs). A difference is COUNTED as an error when it is critical and
   sure. Tallies: `classes.v3` in count-rules-2026-11-24.json (scripts/eval/error-zoo/count-rules.py), the uniform
   sample only. Kind names are the taxonomy's own (src/data/page-errors.json); the check files what fits no kind under
   E1/E2 (scripts/lib/review-vocabulary.mjs: "other"). */
type KindTally = { class: string | null; findings: number; sure_critical?: number; minor?: number };
const KIND_NAME: Record<string, string> = Object.fromEntries(pageErrors.classes.map(c => [c.id, c.name]));
const OTHER_KINDS = new Set(['E1', 'E2']);
const KIND_MIN_FINDINGS = 100;
const kindTotals = (() => {
  const by = new Map<string, { found: number; counted: number; minor: number }>();
  for (const c of countRules.classes.v3 as KindTally[]) {
    const k = c.class && KIND_NAME[c.class] && !OTHER_KINDS.has(c.class) ? c.class : 'other';
    const row = by.get(k) ?? { found: 0, counted: 0, minor: 0 };
    row.found += c.findings; row.counted += c.sure_critical ?? 0; row.minor += c.minor ?? 0;
    by.set(k, row);
  }
  return by;
})();
const kindAll = [...kindTotals.values()].reduce((a, r) => ({ found: a.found + r.found, counted: a.counted + r.counted, minor: a.minor + r.minor }), { found: 0, counted: 0, minor: 0 });
const kindRows = [...kindTotals.entries()]
  .filter(([k, r]) => k !== 'other' && r.found >= KIND_MIN_FINDINGS)
  .sort((a, b) => b[1].found - a[1].found)
  .map(([k, r]) => ({ key: k, name: KIND_NAME[k], ...r }));
const kindRest = (() => {
  const shown = kindRows.reduce((a, r) => ({ found: a.found + r.found, counted: a.counted + r.counted }), { found: 0, counted: 0 });
  const other = kindTotals.get('other') ?? { found: 0, counted: 0, minor: 0 };
  return {
    other,
    smaller: { kinds: [...kindTotals.keys()].filter(k => k !== 'other').length - kindRows.length, found: kindAll.found - shown.found - other.found, counted: kindAll.counted - shown.counted - other.counted },
  };
})();
const kindSample = countRules.overall.v3;
/** The same kind of book under the older label and the newer grades (count-rules.py `same_cell`, transcription):
    `either` is critical or major, `now` is critical and sure, the counted error. */
const sameCell = (cell: string) => {
  const c = countRules.same_cell.find(x => x.cell === cell);
  return c ? { old: c.v2.old.transcription, oldBooks: c.v2.books, either: c.v3.critical_major.transcription, now: c.v3.sure_critical.transcription, nowBooks: c.v3.books } : null;
};
const latinPrint = sameCell('Latin/print');
const germanPrint = sameCell('German/print');
const countedExamples = errorExamples.examples.filter(e => e.counted);
const uncountedExamples = errorExamples.examples.filter(e => !e.counted);

/** The blind re-read of the reviewer's `misleads` flags: how many were read again, and how many were not errors. */
const misleadsRow = (servedGrades.reread.note as unknown as { misleads: Record<string, number> }).misleads;
const misleadsReread = { total: Object.values(misleadsRow).reduce((a, x) => a + x, 0), none: misleadsRow.none };

/* ── book grades (#7933) ──
   The same 800 verdicts, five pages a book, graded by meaning-changing errors per 1,000 words rather than by each
   page's worst fault, and cut by print or manuscript, language and date (scripts/eval/confidence-7866/book-grades.mjs).
   Cells with fewer than three books are left out of that file. */

type GradeKey = 'A' | 'B' | 'C' | 'D';
type GradeShare = { books: number; share: number; ci95: [number, number] };
type GradeCell = { books: number } & Record<GradeKey, GradeShare>;
const bookGrades = bookGradesData as unknown as {
  books: number;
  pages: number;
  form_sources: Record<string, number>;
  rule: Record<GradeKey, string>;
  overall: GradeCell;
  by_form: (GradeCell & { form: string })[];
  by_language_form: (GradeCell & { language: string; form: string })[];
  by_year_form: (GradeCell & { years: string; form: string })[];
  book_list: { language: string; form: string; year: number | null }[];
};
const GRADE_KEYS: GradeKey[] = ['A', 'B', 'C', 'D'];
/** Below this many books a cell gives counts, not shares (quality-statements.md: a small sample must not read as a rate). */
const MIN_BOOKS_FOR_SHARE = 10;
const FORM_COLS = ['print', 'manuscript'] as const;
type FormCol = (typeof FORM_COLS)[number];
const formCell = (form: string) => bookGrades.by_form.find(r => r.form === form);
/** Grade A or B: at most five meaning-changing errors per 1,000 words, every page the right page. */
const goodShare = (c: GradeCell | undefined) => (c ? c.A.share + c.B.share : 0);
/** Languages with a print or a manuscript cell, most books first. */
const bookLanguages = [...new Set(bookGrades.by_language_form.map(r => r.language))]
  .map(language => ({
    language,
    cells: Object.fromEntries(
      FORM_COLS.map(f => [f, bookGrades.by_language_form.find(r => r.language === language && r.form === f)]),
    ) as Record<FormCol, GradeCell | undefined>,
  }))
  .sort((a, b) => FORM_COLS.reduce((t, f) => t + (b.cells[f]?.books ?? 0) - (a.cells[f]?.books ?? 0), 0));
const YEAR_ROWS: [string, string][] = [
  ['before 1501', 'Before 1501'],
  ['1501–1600', '1501–1600'],
  ['1601–1800', '1601–1800'],
  ['after 1800', 'After 1800'],
  ['unknown', 'Date not recorded'],
];
const yearCell = (years: string, form: string) => bookGrades.by_year_form.find(r => r.years === years && r.form === form);
const booksWhere = (f: (b: (typeof bookGrades.book_list)[number]) => boolean) => bookGrades.book_list.filter(f).length;
const msBooks = formCell('manuscript')?.books ?? 0;
const msChinese = booksWhere(b => b.form === 'manuscript' && b.language === 'Chinese');
const msUndated = booksWhere(b => b.form === 'manuscript' && b.year == null);

/* ── bits ── */

const LINK = 'text-amber-800 hover:underline underline-offset-2';

function A({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} className={LINK}>{children}</a>;
}

const th = 'text-left font-semibold text-stone-500 text-xs uppercase tracking-wider px-3 py-2 border-b border-stone-300 align-bottom';
const td = 'px-3 py-2 border-b border-stone-200 align-top tabular-nums';

function Sub({ children }: { children: ReactNode }) {
  return <h3 className="font-serif text-xl text-stone-900 mt-8 mb-3">{children}</h3>;
}

function Source({ children }: { children: ReactNode }) {
  return <p className="text-xs text-stone-500 mt-2 mb-4">{children}</p>;
}

/** A weighted share with its 95% interval, as the grade table prints it. */
function ShareCI({ s }: { s: { share: number; ci95: [number, number] } }) {
  const p = (v: number) => (v > 0 && v < 0.05 ? `${(v * 100).toFixed(1)}%` : pct(v));
  return (
    <>
      <b className="text-stone-900">{p(s.share)}</b>{' '}
      <span className="text-stone-500 text-xs whitespace-nowrap">({p(s.ci95[0])}–{p(s.ci95[1])})</span>
    </>
  );
}

/** Grade A or B in a cell, as a share when it holds enough books and as a count when it does not. */
const goodOf = (c: GradeCell | undefined) =>
  !c ? 'too few books to say'
    : c.books >= MIN_BOOKS_FOR_SHARE ? `${pct(goodShare(c))} of the ${c.books} books`
    : `${c.A.books + c.B.books} of the ${c.books} books`;

/**
 * One cell's four book grades on a line, with its number of books. A cell under three books says so; a cell under
 * MIN_BOOKS_FOR_SHARE gives the number of books in each grade, because one book would move a share by ten points or more.
 */
function GradeLine({ c }: { c: GradeCell | undefined }) {
  if (!c) return <span className="text-stone-400">fewer than 3 books</span>;
  if (c.books < MIN_BOOKS_FOR_SHARE) {
    return (
      <>
        {GRADE_KEYS.map((k, i) => (
          <span key={k} className="whitespace-nowrap">
            {i > 0 && ' · '}
            {k} <b className="text-stone-900">{c[k].books}</b>
          </span>
        ))}
        <span className="block text-xs text-stone-500 mt-1">{c.books} books, too few for a share</span>
      </>
    );
  }
  return (
    <>
      {GRADE_KEYS.map((k, i) => (
        <span key={k} className="whitespace-nowrap">
          {i > 0 && ' · '}
          {k} <b className="text-stone-900">{pct(c[k].share)}</b>
        </span>
      ))}
      <span className="block text-xs text-stone-500 mt-1">
        {c.books} books · A or B {pct(goodShare(c))}
      </span>
    </>
  );
}

type ErrorExampleData = (typeof errorExamples.examples)[number];
/** One difference the check noted: what the page says, what we serve, and the kind (#811). Same card as before. */
function ErrorExample({ e }: { e: ErrorExampleData }) {
  return (
    <div className="rounded-sm border border-stone-200 bg-white px-4 py-3">
      <div className="text-xs uppercase tracking-wider text-stone-500 mb-1.5">
        {e.language}{e.year ? `, ${e.year}` : ''} · {KIND_NAME[e.kind] ?? e.kind}
      </div>
      <p className="font-mono text-sm text-stone-900 mb-1 break-words">
        The page: {e.page_says}
        {e.we_serve && <><br />Our transcription: {e.we_serve}</>}
        {e.english && <><br />Our English: {e.english}</>}
      </p>
      <p className="text-[0.95rem] text-stone-700">{e.what}</p>
      <p className="text-xs text-stone-500 mt-1.5">
        <A href={`/book/${e.book}?page=${e.page}`}>{e.title}, page {e.page}</A>
      </p>
    </div>
  );
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="mb-16 scroll-mt-24">
      <h2 className="font-serif text-2xl md:text-3xl text-stone-900 mb-4">{title}</h2>
      {children}
    </section>
  );
}

/** One row of the human-vs-machine comparison: a rate per 1,000 words with its interval, on a shared scale. */
function RateRow({ label, sub, rate, ci, max, color, suffix = '' }: { label: string; sub: string; rate: number; ci: number[]; max: number; color: string; suffix?: string }) {
  return (
    <li className="grid grid-cols-[minmax(0,11rem)_1fr_4.5rem] gap-x-3 items-center py-2">
      <span className="text-sm">
        <span className="font-semibold text-stone-900">{label}</span>
        <span className="block text-xs text-stone-500">{sub}</span>
      </span>
      <div className="relative h-5 bg-stone-200 rounded-sm" aria-hidden>
        <div className={`${color} h-full rounded-sm`} style={{ width: `${(rate / max) * 100}%` }} />
        <div className="absolute top-1/2 h-px bg-stone-900/60" style={{ left: `${(ci[0] / max) * 100}%`, width: `${((ci[1] - ci[0]) / max) * 100}%` }} />
      </div>
      <span className="text-right tabular-nums">
        <span className="font-semibold text-stone-900">{one(rate)}{suffix}</span>
        <span className="block text-xs text-stone-500">{one(ci[0])}–{one(ci[1])}{suffix}</span>
      </span>
    </li>
  );
}

function ChartTitle({ children }: { children: ReactNode }) {
  return <h3 className="text-sm font-semibold text-stone-900 mb-2 mt-2">{children}</h3>;
}

/** Horizontal bars of a rate on one shared scale, with an optional reference line (the typed editions). */
function RateChart({ rows, max, reference }: { rows: { label: string; sub: string; rate: number }[]; max: number; reference?: { value: number; label: string } }) {
  return (
    <div className="relative mb-4">
      <ul className="space-y-1.5">
        {rows.map(r => (
          <li key={r.label} className="grid grid-cols-[7rem_1fr_3rem] md:grid-cols-[9rem_1fr_3rem] gap-x-3 items-center" title={`${r.label}: ${one(r.rate)} per 1,000 (${r.sub})`}>
            <span className="text-sm leading-tight">
              <span className="font-semibold text-stone-900">{r.label}</span>
              <span className="block text-xs text-stone-500">{r.sub}</span>
            </span>
            <div className="relative h-4">
              <div className="absolute inset-y-0 left-0 bg-stone-700 rounded-r-[3px]" style={{ width: `${Math.max(0.6, (r.rate / max) * 100)}%` }} />
              {reference && (
                <div className="absolute inset-y-[-4px] border-l-2 border-dashed border-amber-700" style={{ left: `${(reference.value / max) * 100}%` }} aria-hidden />
              )}
            </div>
            <span className="text-right tabular-nums text-sm font-semibold text-stone-900">{one(r.rate)}</span>
          </li>
        ))}
      </ul>
      {reference && (
        <p className="text-xs text-stone-600 mt-2">
          <span className="inline-block w-3 border-t-2 border-dashed border-amber-700 mr-1.5 align-middle" />
          {reference.label}, {one(reference.value)} per 1,000 words, checked the same way
        </p>
      )}
    </div>
  );
}

type ShareKey = 'says_what_the_page_says' | 'some_errors' | 'many_errors' | 'rest';
const SHARE_PARTS: { key: ShareKey; label: string; color: string }[] = [
  { key: 'says_what_the_page_says', label: 'Nothing that changes the sense', color: 'bg-stone-800' },
  { key: 'some_errors', label: 'Some errors that may change the meaning', color: 'bg-amber-300' },
  { key: 'many_errors', label: 'Many errors that may change the meaning', color: 'bg-amber-600' },
  { key: 'rest', label: 'Mostly wrong, or another page’s text', color: 'bg-amber-900' },
];
/** The fourth part is what the other three leave: from elsewhere, mostly wrong, or not this page. */
const part = (r: Shares, k: ShareKey) =>
  k === 'rest' ? Math.max(0, 1 - r.says_what_the_page_says - r.some_errors - r.many_errors) : r[k];

function ShareLegend() {
  return (
    <p className="text-xs text-stone-600 flex flex-wrap gap-x-4 gap-y-1 mb-3">
      {SHARE_PARTS.map(p => (
        <span key={p.key}><span className={`inline-block w-3 h-3 rounded-sm ${p.color} mr-1.5 align-[-1px]`} />{p.label}</span>
      ))}
    </p>
  );
}

/** One stacked row of page shares, the first segment labelled. */
function ShareRow({ label, sub, r }: { label: string; sub: string; r: Shares }) {
  return (
    <li className="grid grid-cols-[7rem_1fr_3rem] md:grid-cols-[9rem_1fr_3rem] gap-x-3 items-center">
      <span className="text-sm leading-tight">
        <span className="font-semibold text-stone-900">{label}</span>
        <span className="block text-xs text-stone-500">{sub}</span>
      </span>
      <div className="flex h-6 gap-[2px]">
        {SHARE_PARTS.map(p => part(r, p.key) > 0.0001 && (
          <div key={p.key} className={`${p.color} first:rounded-l-[3px] last:rounded-r-[3px]`} style={{ width: `${part(r, p.key) * 100}%` }} title={`${label}: ${p.label}, ${pct(part(r, p.key))}`} />
        ))}
      </div>
      <span className="text-right tabular-nums text-sm font-semibold text-stone-900" title="Pages with nothing that changes the sense">{pct(r.says_what_the_page_says)}</span>
    </li>
  );
}

function Header() {
  return (
    <div className="bg-cream">
      <div className="max-w-[var(--container-standard)] mx-auto px-6 md:px-12 pt-10 md:pt-14 grid gap-8 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] md:gap-12 md:items-end">
        <figure className="order-2 md:order-1">
          <a href={leafHref} className="block">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={LEAF.image} alt={LEAF.alt} width={LEAF.width} height={LEAF.height} fetchPriority="high" className="w-full h-auto border border-stone-200" />
          </a>
          <figcaption className="text-sm text-stone-500 mt-3 leading-snug">
            <span className="italic">{LEAF.title}</span>, {LEAF.date}, <A href={leafHref}>page {LEAF.page}</A>.
          </figcaption>
        </figure>
        <div className="order-1 md:order-2 md:pb-10">
          <p className="text-xs uppercase tracking-wider text-stone-500 mb-3">Quality Center</p>
          <h1 className="font-serif text-4xl md:text-5xl tracking-tight text-stone-900 mb-5">How accurate is the text?</h1>
          <p className="font-body text-lg text-stone-700 leading-relaxed mb-3">
            Every transcription here was made by a machine reading the page image. On printed pages, about{' '}
            {n(Math.round(1000 - printPer1k))} words in every 1,000 carry no error that changes the meaning.
          </p>
          <p className="font-body text-lg text-stone-700 leading-relaxed">
            For most books here nobody has typed the text, and what a reader would otherwise have is the Internet
            Archive&rsquo;s machine reading. On pages drawn at random, the same reviewer found about{' '}
            {Math.round(rndArchive.flagged_per_1k)} such errors per 1,000 words in the Archive&rsquo;s text and about{' '}
            {Math.round(rndOurs.flagged_per_1k)} in ours. Beside scholarly typed editions of the same printing, ours is about
            level: {one(scholarly.ours.flagged_per_1k)} against {one(scholarly.human.flagged_per_1k)}. Every page is shown
            beside its scan, so you can always check.
          </p>
        </div>
      </div>
    </div>
  );
}

/* ── page ── */

export default function QualityCenterPage() {
  const rndMax = Math.ceil(rndArchive.flagged_per_1k_ci95[1] / 5) * 5;
  const twMax = Math.ceil(twArchive.flagged_per_1k_ci95[1] / 5) * 5;
  return (
    <ContentPageLayout header={<><SiteHeader variant="light" /><Header /></>} bg="bg-cream">
      <article className="max-w-3xl font-body text-stone-700 leading-relaxed">
        <Section id="books" title="Book by book">
          <p className="mb-4">
            {pct(goodShare(bookGrades.overall))} of the transcribed books here have at most five errors that change the
            sense in every 1,000 words, and {pct(bookGrades.overall.A.share)} have at most one. Printed books do better than
            manuscripts: {pct(goodShare(formCell('print')))} against {pct(goodShare(formCell('manuscript')))}.
          </p>
          <p className="mb-4">
            The grade is for the whole book, from the five pages we checked in it: the reviewer&rsquo;s errors that change
            the sense, counted per 1,000 words (for Chinese and Korean, one and a half characters to a word; for Tibetan,
            syllables). A book is D when any of its five pages is another page&rsquo;s text or mostly wrong. The reviewer
            errs both ways (see <a href="#trust" className={LINK}>how far to trust these figures</a>), so a book can sit a
            grade too low or a grade too high.
          </p>
          <div className="overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0 mb-1">
            <table className="min-w-[760px] w-full text-sm text-stone-700">
              <caption className="sr-only">Share of books in each grade, weighted back to the library, with 95% intervals</caption>
              <thead>
                <tr>
                  <th className={th}>Grade</th>
                  <th className={th}>What the reviewer found on the book&rsquo;s five pages</th>
                  <th className={th}>All books ({bookGrades.overall.books})</th>
                  {FORM_COLS.map(f => (
                    <th key={f} className={th}>{f === 'print' ? 'Print' : 'Manuscript'} ({formCell(f)?.books ?? 0})</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {GRADE_KEYS.map(k => (
                  <tr key={k}>
                    <td className={`${td} w-[8%]`}>
                      <b className="font-serif text-lg text-stone-900">{k}</b>
                    </td>
                    <td className={`${td} w-[40%]`}>{bookGrades.rule[k].charAt(0).toUpperCase()}{bookGrades.rule[k].slice(1)}</td>
                    <td className={td}><ShareCI s={bookGrades.overall[k]} /></td>
                    {FORM_COLS.map(f => {
                      const c = formCell(f);
                      return <td key={f} className={td}>{c ? <ShareCI s={c[k]} /> : '–'}</td>;
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Source>
            <A href={`${BLOB}${BOOK_GRADES_FILE}`}>book-grades.json</A>, built by{' '}
            <A href={`${BLOB}scripts/eval/confidence-7866/book-grades.mjs`}>book-grades.mjs</A> from the same{' '}
            {n(bookGrades.pages)} verdicts as <A href={RECORD}>the record</A>. Shares are weighted back to the library; the
            interval is a bootstrap over books. Print or manuscript is the reviewer&rsquo;s record of each page&rsquo;s
            script, and, for the {bookGrades.form_sources['by eye']} books it did not record, our reading of one page image (
            <A href={`${BLOB}scripts/eval/confidence-7866/forms-by-eye.json`}>forms-by-eye.json</A>).
          </Source>

          <Sub>Books by language, print and manuscript</Sub>
          <p className="mb-3">
            The same {bookGrades.books} books, by language and by whether the book is printed or written by hand. Most of
            the manuscripts in the draw are Chinese ({msChinese} of {msBooks}), so the manuscript column is largely a
            reading of Chinese manuscripts. A cell with {MIN_BOOKS_FOR_SHARE} or more books gives the share of books in each
            grade. A cell with three to nine gives the number of books in each grade: that is a few books, not a
            language.
          </p>
          <div className="overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0">
            <table className="min-w-[640px] w-full text-sm text-stone-700">
              <caption className="sr-only">Share of books in each grade by language, for printed books and manuscripts</caption>
              <thead>
                <tr>
                  <th className={th}>Language</th>
                  <th className={th}>Print</th>
                  <th className={th}>Manuscript</th>
                </tr>
              </thead>
              <tbody>
                {bookLanguages.map(r => (
                  <tr key={r.language}>
                    <td className={`${td} font-semibold text-stone-900 w-[20%]`}>{r.language}</td>
                    {FORM_COLS.map(f => (
                      <td key={f} className={td}><GradeLine c={r.cells[f]} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Source>
            <code>by_language_form</code> in book-grades.json, with a 95% interval for every share. Counts are books as drawn;
            shares are weighted back to the library. Languages with fewer
            than three books in both columns are left out here and counted in every figure above. The draw was stratified
            by our confidence in each book, not by language or form.
          </Source>

          <Sub>Books by date</Sub>
          <p className="mb-3">
            Among printed books the grade rises with the date. Grade A or B: {goodOf(yearCell('before 1501', 'print'))}{' '}
            printed before 1501, {goodOf(yearCell('1501–1600', 'print'))} printed 1501–1600,{' '}
            {goodOf(yearCell('1601–1800', 'print'))} printed 1601–1800 and {goodOf(yearCell('after 1800', 'print'))}{' '}
            printed after 1800. Our catalogue records no date for {msUndated} of the {msBooks} manuscripts, and {msChinese} of them
            are Chinese, so the manuscripts cannot yet be cut by date or read as more than a reading of Chinese
            manuscripts.
          </p>
          <div className="overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0">
            <table className="min-w-[640px] w-full text-sm text-stone-700">
              <caption className="sr-only">Share of books in each grade by date, for printed books and manuscripts</caption>
              <thead>
                <tr>
                  <th className={th}>Date</th>
                  <th className={th}>Print</th>
                  <th className={th}>Manuscript</th>
                </tr>
              </thead>
              <tbody>
                {YEAR_ROWS.filter(([k]) => FORM_COLS.some(f => yearCell(k, f))).map(([k, label]) => (
                  <tr key={k}>
                    <td className={`${td} font-semibold text-stone-900 w-[20%]`}>{label}</td>
                    {FORM_COLS.map(f => (
                      <td key={f} className={td}><GradeLine c={yearCell(k, f)} /></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Source>
            <code>by_year_form</code> in book-grades.json. The date is the first year in the book&rsquo;s catalogue entry.
            The early printed books fail mostly on gothic letter-forms and the abbreviations early printers used, which the
            reading expands into the wrong whole word; <A href={RECORD}>the record</A> has the instances.
          </Source>
        </Section>

        <Section id="archive" title="Beside the Internet Archive’s OCR">
          <p className="mb-4">
            Many of our books come from the Internet Archive, which publishes its own machine reading with every scan.
            That is what a reader would otherwise have. We drew {rndArchive.n_pages} pages at random from those books,
            English printed between 1800 and 1930, put both readings into the same plain form so the reviewer could not
            tell which was which, and had the same AI reviewer check each against the page image. Meaning-changing errors
            per 1,000 words:
          </p>
          <ul className="mb-3">
            <RateRow label="Internet Archive OCR" sub={`${rndArchive.n_pages} pages, one per book`} rate={rndArchive.flagged_per_1k} ci={rndArchive.flagged_per_1k_ci95} max={rndMax} color="bg-stone-500" />
            <RateRow label="Our transcription" sub="the same pages" rate={rndOurs.flagged_per_1k} ci={rndOurs.flagged_per_1k_ci95} max={rndMax} color="bg-stone-800" />
          </ul>
          <p className="text-sm text-stone-600 mb-2">
            The reviewer found at least one such error on {pct(rndArchive.judge_bad)} of the Archive&rsquo;s pages and{' '}
            {pct(rndOurs.judge_bad)} of ours. Page by page, over these and the {randomPaired.pages - rndArchive.n_pages} older
            pages below ({randomPaired.pages} in all), ours had fewer on {randomPaired.ours_fewer_flags} and the Archive on{' '}
            {randomPaired.archive_fewer_flags}. The gap is wider on older books: on ten random pages each,{' '}
            {RANDOM_OTHER.map((r, i) => (
              <span key={r.lang}>
                {i > 0 && ' and '}
                {r.lang} {one(r.archive.flagged_per_1k)} against {one(r.ours.flagged_per_1k)}
              </span>
            ))}
            , too few pages for a firm figure.
          </p>
          <p className="text-sm text-stone-600">
            The Archive&rsquo;s text was made so that its books can be found and searched; it was never meant to be read as
            the text of the book. Measured {longDate(twDate)}.
          </p>
        </Section>

        <Section id="compared" title="Beside a human-typed edition">
          <p className="mb-4">
            The fairest yardstick for a machine reading is a transcription typed by people. On {twAll[0].n_pages} printed
            pages that also exist in a typed edition, the same reviewer checked all three readings the same way.
            Meaning-changing errors per 1,000 words:
          </p>
          <ul className="mb-3">
            <RateRow label="Internet Archive OCR" sub={`${twArchive.n_pages} pages`} rate={twArchive.flagged_per_1k} ci={twArchive.flagged_per_1k_ci95} max={twMax} color="bg-stone-400" />
            <RateRow label="Typed edition" sub="the same pages, typed by people" rate={twHuman.flagged_per_1k} ci={twHuman.flagged_per_1k_ci95} max={twMax} color="bg-stone-500" />
            <RateRow label="Our transcription" sub="the same pages" rate={twOurs.flagged_per_1k} ci={twOurs.flagged_per_1k_ci95} max={twMax} color="bg-stone-800" />
          </ul>
          <p className="text-sm text-stone-600">
            Typed editions are not free of error either. Beside scholarly editions of the very same printing
            ({scholarly.human.n_pages} pages from DTA, EEBO-TCP and CAMENA) the two are level, {one(scholarly.human.flagged_per_1k)}{' '}
            against our {one(scholarly.ours.flagged_per_1k)}. Wikisource and Project Gutenberg texts often follow another
            printing or tidy the spelling, so they differ from the page more often ({one(wikisource.human.flagged_per_1k)}{' '}
            against our {one(wikisource.ours.flagged_per_1k)}). Books that someone has typed up are often cleaner copies; for
            English of 1800 to 1930 the random pages above were no harder, but early printing is.
          </p>
        </Section>

        <Section id="stands" title="Page by page: the worst fault on each page">
          <p className="mb-4">
            The book grades above are built from page verdicts. A page on its own is counted clean only if nothing on it
            changes the sense, so a single misread word on a page of 300 words moves it down a band. Measured that
            strictly, this is how the library&rsquo;s pages fall:
          </p>
          <div className="flex h-10 w-full overflow-hidden rounded-sm mb-4" role="img" aria-label={BANDS.map(x => `${x.label}: ${pct(x.share)}`).join('; ')}>
            {BANDS.map(x => (
              <div key={x.key} className={`${x.color} flex items-center justify-center text-sm font-semibold ${x.key === 'some' || x.key === 'slips' ? 'text-stone-900' : 'text-white'}`} style={{ width: `${x.share * 100}%` }}>
                {x.share >= 0.07 ? pct(x.share) : ''}
              </div>
            ))}
          </div>
          <ul className="divide-y divide-stone-200 border-y border-stone-200 mb-5">
            {BANDS.map(x => (
              <li key={x.key} className="py-3 grid grid-cols-[1rem_1fr_auto] gap-x-3 items-baseline">
                <span className={`${x.color} inline-block w-3 h-3 rounded-sm translate-y-0.5`} aria-hidden />
                <div>
                  <div className="font-semibold text-stone-900">{x.label}</div>
                  <div className="text-sm text-stone-600">{x.what}</div>
                </div>
                <div className="text-right tabular-nums font-semibold text-stone-900">{pct(x.share)}</div>
              </li>
            ))}
          </ul>
          {/* English figure: major_per_1k_english_words_weighted (0.52) in record/page.tsx englishOn7866, from
              scripts/eval/results/translation-on-7866-draw/summary.json. Per words, not a page share (Derek 2026-12-08:
              the page share read as unfair; feedback rule in .claude/docs/quality-statements.md). */}
          <p className="text-sm text-stone-600">
            On {longDate(drawDate)} we drew {n(servedGrades.books)} books at random from the {n(frameBooks)} with a
            transcription, took five pages from each, and had an AI reviewer compare each of the{' '}
            {n(servedGrades.pages)} pages with its photograph. Shares are weighted back to the whole library; intervals are
            in <A href={RECORD}>the full record</A>. This measures the transcription. On the same pages the reviewer also read the English, and found about one error that may change the meaning in every 2,000 words (0.5 per 1,000); most pages had none (<A href={`${RECORD}`}>the record</A>).
          </p>
        </Section>

        <Section id="by-language" title="Page by page: by language">
          <p className="mb-5">
            The script matters more than anything else. English and Russian print come out below the typed-edition rate
            ({one(humanPer1k.per_1k)} per 1,000 words, on easier pages). Latin, German, French, Chinese and Tibetan sit in between. Greek, Sanskrit and Korean have the
            highest rates: the general-purpose models that read them were not built for those scripts, and they are next
            to be read again.
          </p>
          <ChartTitle>Meaning-changing errors per 1,000 words</ChartTitle>
          <RateChart
            rows={WORD_LANGS.map(r => ({ label: r.language, sub: `${r.books} books`, rate: r.severe_per_1k }))}
            max={RATE_MAX}
            reference={{ value: humanPer1k.per_1k, label: 'typed editions' }}
          />
          <ChartTitle>Per 1,000 characters (Chinese, Korean) or syllables (Tibetan)</ChartTitle>
          <RateChart
            rows={OTHER_LANGS.map(r => ({ label: r.language, sub: `${r.books} books, per ${UNIT[r.unit] ?? r.unit}`, rate: r.severe_per_1k }))}
            max={RATE_MAX}
          />
          <p className="text-sm text-stone-600 mt-3 mb-8">
            These count errors, not pages, so a long page with one slip does not look like a wrecked one. A character or a
            syllable is not a word, so the second chart is not on the same footing as the first. A language with three to
            six books is a rough reading, not a rate; Arabic and smaller languages had too few books to show.
          </p>

          <ChartTitle>Share of pages, by what the reviewer found (the number is the first, dark share)</ChartTitle>
          <ShareLegend />
          <ul className="space-y-2 mb-2">
            {[...LANGS].sort((x, y) => y.says_what_the_page_says - x.says_what_the_page_says).map(r => <ShareRow key={r.language} label={r.language} sub={`${r.books} books`} r={{ ...r, some_errors: r.bands.some_errors.share, many_errors: r.bands.many_errors.share }} />)}
          </ul>
        </Section>

        <Section id="by-period" title="Page by page: by period of printing">
          <p className="mb-5">
            Books printed after 1600 come out alike, with about half to two thirds of pages clean. The earliest books are
            the hardest: on the {PERIOD_ROWS[0]?.books ?? 0} books from before 1500 in the draw, in Greek, Latin, Arabic and
            Chinese, most pages carry three or more errors that may change the meaning, or are mostly wrong. Part of that is handwriting rather than date: in
            Latin, where a larger study checked each book&rsquo;s form on its image, manuscripts carried about four times
            the errors of print in every century, and books printed before 1501 were only a little worse than later ones.
          </p>
          <ShareLegend />
          <ul className="space-y-2 mb-3">
            {PERIOD_ROWS.map(r => <ShareRow key={r.key} label={r.key} sub={`${r.books} books`} r={r} />)}
          </ul>
          <p className="text-sm text-stone-600 mb-8">
            {PERIOD_UNKNOWN ? `${PERIOD_UNKNOWN.books} of the ${n(servedGrades.books)} books, most of them Chinese and Tibetan, carry no date in our catalogue and are left out of this chart. ` : ''}
            Shares here are of the pages drawn, not weighted back to the library.
          </p>

          <ChartTitle>Print and manuscript</ChartTitle>
          <ShareLegend />
          <ul className="space-y-2 mb-3">
            {SCRIPT_ROWS.map(r => <ShareRow key={r.key} label={r.label} sub={`${r.books} books`} r={r} />)}
          </ul>
          <p className="text-sm text-stone-600">
            By pages the two look alike. Counted by errors, manuscripts carry more: {one(scripts.manuscript?.severe_per_1k ?? 0)}{' '}
            against {one(scripts.print?.severe_per_1k ?? 0)} per 1,000 words or characters. Books whose catalogue record does not
            say which they are are left out.
          </p>
        </Section>

        <Section id="language-and-period" title="Language and period together">
          <p className="mb-5">
            The charts above split the library one way at a time. This map crosses the two, in the measure the language
            chart above uses: errors that change the sense, per 1,000 words. Spelling, abbreviations and punctuation are not
            counted. It draws on two more checks, each read by an AI reviewer beside the photograph: a weekly check of
            single pages from books chosen at random, and a check of ten pages a book in which most of the books were
            picked because they are much read or more likely to hold errors. Together they
            are {n(zoo.defects.n_pages)} pages from {n(zoo.defects.n_books)} books, read by {longDate(zoo.built)}.
            Across the map the rate is {one(zoo.defects.per_1k_all)}; typed editions, checked the same way on easier
            pages, carry about {one(humanPer1k.per_1k)}. German and French printed after 1600 mostly come out under 4. Latin before
            1500 comes to about 11, and Greek, Arabic and Hebrew from before 1500 to between 20 and 34.
          </p>
          <ErrorHeatGrid data={zoo.defects.heat} unit="per1k" bounds={DEFECT_STEP_BOUNDS} what="errors that change the sense per 1,000 words"
            squareCells={heatCells.squares} cellLinks={HEAT_CELL_LINKS} closeHref="#language-and-period" />
          <p className="text-sm text-stone-600 mt-3">
            Click a square to see which router cells its pages come from. A router cell is one kind of page (a language,
            print or manuscript, and the engine that read it) that the router sends to one transcription route; each
            links to that cell in <A href="/quality/test-set">the test set</A>. Of the map&rsquo;s{' '}
            {n(zoo.defects.n_pages)} pages, {n(heatCells.in_period)} can be placed so far: the weekly check is not yet
            tied to router cells, and some languages have no cell.
          </p>
          <p className="text-sm text-stone-600 mt-3">
            The two checks count errors on somewhat different scales, so each is brought to the scale of the chart above,
            language by language, before they are combined. Chinese is counted at one and a half characters a word and
            Tibetan by syllable. Squares with fewer than {MIN_PAGES} pages or {MIN_BOOKS} books are too thin for a
            figure and are left grey; rows and periods with no square that size are not shown. Books with no date in our
            catalogue have their own column. Figures are of the pages read, not weighted back to the library.
          </p>
        </Section>

        <Section id="over-time" title="Over time">
          <p>
            This is the first check of its kind, made on {longDate(drawDate)}, and it has run once. A repeat on a fresh
            draw is planned; a chart of how the figures move will appear here once there are two.
          </p>
        </Section>

        <Section id="what-goes-wrong" title="What goes wrong">
          <p className="mb-4">
            Since 21 November 2026 the ten-page check grades every difference it notes between a page and our text, with
            the scan open. On {n(kindSample.pages)} pages of {n(kindSample.books)} books chosen at random it noted{' '}
            {n(kindAll.found)} differences. It counted {n(kindAll.counted)} of them ({pct(kindAll.counted / kindAll.found)}) as
            errors: a reader quoting the page would quote something the book does not say, such as a changed word, name or
            number, a passage left out, or text that is not on the page. {n(kindAll.minor)} ({pct(kindAll.minor / kindAll.found)})
            leave the words a reader would quote right: a spelling brought to the usual form, an abbreviation written
            out, a long s, a running head or catchword out of place. The rest mislead for a sentence, lose a note, or are
            cases the check was not sure of. None of those are counted.
          </p>
          <div className="overflow-x-auto -mx-4 px-4 md:mx-0 md:px-0">
            <table className="min-w-[560px] w-full text-sm text-stone-700">
              <caption className="sr-only">Differences the check noted, by kind, and how many it counted as errors</caption>
              <thead>
                <tr>
                  <th className={th}>Kind of difference</th>
                  <th className={`${th} text-right`}>Noted</th>
                  <th className={`${th} text-right`}>Counted as an error</th>
                </tr>
              </thead>
              <tbody>
                {kindRows.map(r => (
                  <tr key={r.key}>
                    <td className={td}>{r.name}</td>
                    <td className={`${td} text-right`}>{n(r.found)}</td>
                    <td className={`${td} text-right`}>{n(r.counted)}</td>
                  </tr>
                ))}
                <tr>
                  <td className={td}>{kindRest.smaller.kinds} rarer kinds</td>
                  <td className={`${td} text-right`}>{n(kindRest.smaller.found)}</td>
                  <td className={`${td} text-right`}>{n(kindRest.smaller.counted)}</td>
                </tr>
                <tr>
                  <td className={td}>Differences that fit no kind</td>
                  <td className={`${td} text-right`}>{n(kindRest.other.found)}</td>
                  <td className={`${td} text-right`}>{n(kindRest.other.counted)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <Source>
            <code>classes.v3</code> in count-rules-2026-11-24.json: pages checked from 21 to 24 November 2026. The kinds are
            described, with scans, in <A href="/research/page-errors">What goes wrong on a page</A>.
          </Source>

          <Sub>Counted as errors</Sub>
          <p className="mb-3">
            {countedExamples.length} of them, each opened against its scan on {longDate(errorExamples.checked)}. The last two
            show how strict the count is.
          </p>
          <div className="space-y-3">
            {countedExamples.map(e => <ErrorExample key={`${e.book}-${e.page}-${e.kind}`} e={e} />)}
          </div>

          <Sub>Noted, and not counted</Sub>
          <div className="space-y-3">
            {uncountedExamples.map(e => <ErrorExample key={`${e.book}-${e.page}-${e.kind}`} e={e} />)}
          </div>

          {latinPrint && germanPrint && (
            <p className="mt-5">
              The map and the grades above were made under an older label, &ldquo;changes the sense&rdquo;. It took in
              both an error that would put something false in a reader&rsquo;s quotation and one that misleads for a
              sentence. The check now grades the two apart and counts the first. In printed Latin the older label comes
              to {one(latinPrint.old)} per 1,000 words ({latinPrint.oldBooks} books). Under the new grades{' '}
              {one(latinPrint.either)} are of either sort and {one(latinPrint.now)} are counted ({latinPrint.nowBooks}{' '}
              books). In printed German the older label comes to {one(germanPrint.old)} ({germanPrint.oldBooks} books),
              and the new grades to {one(germanPrint.either)} and {one(germanPrint.now)} ({germanPrint.nowBooks} books).
              The books are different; the kind of book is the same. Which languages and periods come out worst is the
              same under either count.
            </p>
          )}
        </Section>

        <Section id="trust" title="How far to trust these figures">
          <ul className="list-disc pl-5 space-y-2">
            <li>
              <b className="text-stone-900">One AI reviewer made every verdict.</b> People have checked only a handful
              of them by eye. It caught every error we planted, but on real pages it both over-flags and misses.
            </li>
            <li>
              <b className="text-stone-900">It over-flags.</b> When a second reviewer re-read its flags, enough fell away to
              raise the share of pages with nothing that changes the sense from{' '}
              {pct(servedGrades.buckets.says_what_the_page_says.share)} to{' '}
              {pct(servedGrades.reread.says_what_the_page_says.share)}. In a blind re-read of {misleadsReread.total} of its &ldquo;changes the
              sense&rdquo; flags, {misleadsReread.none} were not errors. The book grades take its flags as they stand, so a book can sit a
              grade too low.
            </li>
            <li>
              <b className="text-stone-900">It also misses.</b> Against typed editions it caught fewer than half the pages
              with a wrong letter. That is why the comparison above uses the same reviewer for both texts.
            </li>
            <li>
              <b className="text-stone-900">Manuscripts are harder</b> for the reviewer as well as the reader: it agrees with
              human transcribers far less often on handwriting than on print.
            </li>
          </ul>
        </Section>

        <Section id="doing" title="What we are doing">
          <ul className="list-disc pl-5 space-y-2">
            <li>
              Most of the text measured here was read by earlier, cheaper models: our lightest model wrote nearly half of the
              transcriptions you see. The current reading model has re-read about 2% so far. Where it
              has, the Latin pages a reviewer called misleading fell from 41% to 8%.
            </li>
            <li>A second model now re-reads transcriptions against the page image, starting with German and French.</li>
            <li>Greek, Sanskrit, Korean and Arabic are next, with readers chosen for each script.</li>
            <li>A page found to carry another page&rsquo;s text is withheld.</li>
            <li>This check has run once. A repeat on a fresh draw is planned.</li>
          </ul>
        </Section>

        <Section id="take-part" title="Help us improve it">
          <p className="mb-4">
            Readers notice what no measurement catches: a page shifted against its scan, a reversed sentence, a wrong date.
            If a page is wrong, the Feedback button at the foot of that page reaches us.
          </p>
          <ul className="divide-y divide-stone-200 border-y border-stone-200">
            {WAYS.filter(w => !w.planned && w.door).map(w => (
              <li key={w.name} className="py-3 md:grid md:grid-cols-[11rem_1fr] md:gap-x-6">
                <div className="font-semibold text-stone-900">
                  <A href={w.door!.href}>{w.name}</A>
                </div>
                <div className="text-sm text-stone-700">{w.what}</div>
              </li>
            ))}
          </ul>
        </Section>

        <Section id="further" title="The full record">
          <ul className="space-y-2">
            <li><A href={RECORD}>Every measurement</A>: the full grade table, which engine reads which kind of page and why, every experiment, and what readers have reported.</li>
            <li><A href="/quality/pareto">Cost and quality</A>: what it costs to read and translate a page with each engine, and how well.</li>
            <li><A href="/quality/fraktur">Reading Fraktur</A>: German blackletter, engine by engine.</li>
            <li><A href="/quality/handwriting">Reading handwriting</A>: manuscripts by language and century, and what fails.</li>
            <li><A href="/research/quality">How page quality is measured</A>: methods and intervals.</li>
            <li><A href="/research/page-errors">What goes wrong on a page</A>: the 44 kinds of error we look for.</li>
          </ul>
          <p className="text-xs text-stone-500 mt-6">
            Text as of {longDate(PROSE_AS_OF)}. Figures are read from the library&rsquo;s data files each time the site is built.
          </p>
        </Section>
      </article>
    </ContentPageLayout>
  );
}
