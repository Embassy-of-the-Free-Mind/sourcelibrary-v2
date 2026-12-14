// Conceptual histories (#7623). Server-only: the data files are written by
// scripts/maintenance/import-concept-histories.mjs and read here at build time.
// index.json is small and imported directly; the essays and claims of each
// concept are separate files loaded with a dynamic import, so one route never
// bundles the other concepts' megabytes. Never import this from a client component.
import index from './content/index.json';
import picks from './content/picks.json';
import figures from './content/figures.json';
import lanes from './content/lanes.json';
import spotCheck from './content/spot-check.json';
import { getPageImageUrl, type PageImageFields } from '@/lib/page-image-url';

export type ClaimSource = { l: string; loc?: string; q?: string; qo?: string; u?: string; np?: 1 };
export type Claim = { id: string; s: string; d: string; k: string; p?: 1; src: ClaimSource[] };
export type Essay = { slug: string; title: string; md: string };
export type Audit = { n: number; rejected: number; pct: number; lo: number; hi: number; date: string; corrected?: boolean };
export type AuditKinds = { overstates: number; misattributed: number; notOnPage: number; noneContradicted: boolean };
export type KeepTerm = { term: string; translit?: string; lang?: string; gloss?: string; avoid: string[]; evidence?: string };
export type Concept = {
  slug: string; title: string; question: string; map: string | null;
  essays: { slug: string; title: string }[];
  keepTerms: KeepTerm[]; domains: string[];
  counts: { verified: number; partial: number; dropped: number; essays: number };
  audit: Audit | null;
};

export const HISTORIES = index as { generated: string; audit: { all: Audit; kinds: AuditKinds; judge: { caught: number; planted: number; pct: number; lo: number; hi: number } }; concepts: Concept[] };
export const conceptBySlug = (slug: string) => HISTORIES.concepts.find((c) => c.slug === slug);

export async function loadEssays(slug: string): Promise<Essay[]> {
  return (await import(`./content/${slug}-essays.json`)).default as Essay[];
}
export async function loadClaims(slug: string): Promise<Claim[]> {
  return (await import(`./content/${slug}-claims.json`)).default as Claim[];
}

export const fmt = (n: number) => n.toLocaleString('en-US');
export const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
export const claimsHref = (c: string, d: string) => `/explore/histories/${c}/claims/${d}`;
export const domainLabel = (d: string) => d.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** An essay's title without the number it carries in the private repository ("2. Like and unlike"). */
export const plainTitle = (t: string) => t.replace(/^\d+\.\s*/, '').replace(/^./, (x) => x.toUpperCase());

export const SPOT_CHECK = spotCheck;

/** How serious the rejections were, across all audited histories (quality-statements.md: the distribution, the bar named, error in both directions). */
function gradedLine(): string {
  const { date, rejected: r, accepted: a, sawVerdict, outsideLibrary: o, insideLibrary: i } = SPOT_CHECK;
  return `On ${day(date)}, another AI reader (Claude Sonnet, which saw the earlier verdict on ${sawVerdict} of these claims) graded how serious the problems were. Of the ${r.read} rejected claims it could read, ${r.misleading} would give a false impression of what a source says or who said it, ${r.stretch} say somewhat more than the source, ${r.minor} lost only a nuance or carry a clause the quote leaves out, and for ${r.none} it found no problem. Of the ${a.read} accepted claims it read, it graded ${a.minor} as minor and none as more serious. This reader was more lenient than the judge, so these counts may be low. Claims resting on sources outside the library were rejected more often (${o.rejected} of ${o.of}, against ${i.rejected} of ${i.of}), in part because the judge sees only a quote from them.`;
}

/** The quality statement for one concept (quality-statements.md: what was measured, by whom, when, on how much): the result first, then how it was reached. */
export function qualityStatement(c: Concept): { lead: string; paragraphs: string[] } {
  const { all, kinds, judge } = HISTORIES.audit;
  const made = `The claims were drafted by AI (Claude) from the library’s pages, and each quote was matched against its page when the claim was written.`;
  const audited = HISTORIES.concepts.filter((x) => x.audit).length;
  const byKind = `${kinds.overstates} were overstated, ${kinds.misattributed} misattributed and ${kinds.notOnPage} not on the cited page${kinds.noneContradicted ? '; no sampled claim was flatly contradicted by its page' : ''}`;
  const allLine = `Across the ${audited} audited histories, ${all.rejected} of ${all.n} were rejected (${all.pct}%, ${all.lo}–${all.hi}%): ${byKind}. In a test, the reviewer caught ${judge.caught} of ${judge.planted} deliberately planted errors.`;
  const notChecked = `Partly verified claims and the essays themselves were not audited, and no scholar has reviewed them yet.`;
  const a = c.audit;
  const graded = gradedLine();
  if (!a) return { lead: 'This history has not been audited yet.', paragraphs: [made, allLine, graded, notChecked] };
  const outside = 'Claims outside the sample were not individually reviewed.';
  const fixed = a.corrected === false
    ? `The rejected claims have not yet been corrected. ${outside}`
    : `The rejected claims in the sample were corrected or withdrawn before publication. ${outside}`;
  return {
    lead: `Of ${a.n} verified claims sampled at random, AI reviewers upheld ${a.n - a.rejected} and rejected ${a.rejected}.`,
    paragraphs: [
      `${made} On ${day(a.date)}, AI reviewers (Claude Opus as judge, each rejection confirmed by a second Opus reading after a Gemini read) checked the sample against the pages it cites, and rejected claims as overstated, misattributed or not on the cited page (${a.pct}%; 95% interval ${a.lo}–${a.hi}%). A sample of ${a.n} gives a wide interval.`,
      fixed,
      allLine,
      graded,
      notChecked,
    ],
  };
}

// ---- the senses over time (#7623) ------------------------------------------------------------------------------
// content/lanes.json places claims by hand; everything said about a claim comes from its concept's claims file, so
// the chart cannot drift from the record. tests/unit/history-lanes.test.ts fails if a re-import drops a placed claim.
type LaneDot = { c: string; id: string; who: string; date: number; approx?: boolean; label?: boolean | string };
type Lane = { key: string; label: string; gloss: string; apart?: boolean; dots: LaneDot[] };
// `axis`: a chart's own time axis, drawn evenly (bath, whose claims stop at 1700); without it, -350 to 2030 with 1500 as the break
type LaneAxis = { start: number; end: number; ticks: number[]; smallTicks: number[] };
type LaneChart = { title: string; finding: string; axis?: LaneAxis; lanes: Lane[] };
export type ResolvedDot = LaneDot & { href: string; statement: string; partial: boolean };
export type ResolvedLanes = Omit<LaneChart, 'lanes'> & { lanes: (Omit<Lane, 'dots'> & { dots: ResolvedDot[] })[] };

export async function loadLanes(slug: string): Promise<ResolvedLanes | null> {
  const chart = (lanes as unknown as { concepts: Record<string, LaneChart> }).concepts[slug];
  if (!chart) return null;
  const cited = [...new Set(chart.lanes.flatMap((l) => l.dots.map((d) => d.c)))];
  const claims = new Map(await Promise.all(cited.map(async (c) => [c, new Map((await loadClaims(c)).map((x) => [x.id, x]))] as const)));
  return {
    ...chart,
    lanes: chart.lanes.map((lane) => ({
      ...lane,
      dots: lane.dots.flatMap((d) => {
        const claim = claims.get(d.c)?.get(d.id);
        return claim ? [{ ...d, href: `${claimsHref(d.c, claim.d)}#${d.id}`, statement: claim.s, partial: claim.p === 1 }] : [];
      }),
    })),
  };
}

// ---- pictures and quotes (#7623) -------------------------------------------------------------------------------
// content/picks.json is chosen by eye (the card picture, the word, the card quote, the opening excerpt);
// content/figures.json is written from it by scripts/maintenance/concept-history-figures.mjs: every quote the pages
// show, with the printed page it comes from.
export type Pick = {
  word: string; translit: string;
  image: { src: string; book: string; page: number; alt: string; caption: string };
  quote: string;
  /** The concept page's three key quotes, chosen by eye (claim id # source index), when its essays cannot supply them. */
  key?: string[];
  opening: { essay: string; section: string };
  /** The site's own essay on the subject, with its book share page. */
  article?: { href: string; title: string; share?: string };
  /** A sourcebook of the history's key passages, each beside its page (the progress sourcebook, /progress, #2113). */
  sourcebook?: { href: string; title: string };
  /** More pictures from the books, chosen by eye; see Plate.tsx. */
  plates?: PlateImage[];
};
/** A picture from a book: `size` is the image's pixels, `crop` [x, y, w, h] the part shown, as fractions of it. */
export type PlateImage = {
  src: string; book: string; page: number; size: [number, number]; alt: string; caption: string;
  crop?: [number, number, number, number];
};
export type Figure = {
  claim: string; concept: string; q: string; qo?: string; l: string; loc?: string; u: string;
  book: string; page: number; img: PageImageFields;
};
export const PICKS = picks as unknown as { hero: string; concepts: Record<string, Pick> };
const FIGURES = figures as unknown as {
  concepts: Record<string, { card: Figure; key: Figure[] }>;
  essays: Record<string, Record<string, Figure>>;
};
export const pickFor = (slug: string) => PICKS.concepts[slug];
export const cardQuote = (slug: string) => FIGURES.concepts[slug]?.card;
export const keyQuotes = (slug: string) => FIGURES.concepts[slug]?.key ?? [];
/** The library quote shown after each part of an essay split at its ## headings, keyed by the part's index. */
export const essayFigures = (c: string, essay: string) => FIGURES.essays[`${c}/${essay}`] ?? {};
export const pageImage = (f: Figure) => getPageImageUrl(f.img, 'display');
export const readerHref = (book: string, page: number) => `/book/${book}?page=${page}`;

/** "Author, 1901, Title" → its author and year, for a short attribution. */
export function authorYear(label: string): string {
  const m = label.match(/^(.*?),\s*((?:c\.\s*)?\d{3,4}(?:[–-]\d{2,4})?)\b/);
  return m ? `${m[1].replace(/\s*\((?:tr|trans|ed)\.?\)$/i, '')}, ${m[2]}` : label;
}

/** Split an essay at its ## headings; text before the first heading is a part with heading ''. Same split as the figures script. */
export function sections(md: string): { heading: string; md: string }[] {
  return md.split(/^(?=## )/m).map((p) => {
    const h = p.match(/^## (.*)$/m);
    return p.startsWith('## ') && h ? { heading: h[1].trim(), md: p.slice(h[0].length).replace(/^\s+/, '') } : { heading: '', md: p };
  });
}

/** One line about an essay: the first sentence after its opening bold lead ("**Question.** …"). */
export function essayLine(md: string): string {
  const first = md.trim().split(/\n\s*\n/)[0] ?? '';
  const lead = first.match(/^\*\*[^*]+\*\*\s*([\s\S]*)$/);
  const text = (lead ? lead[1] : first).replace(/\[\[(\d+)\]\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').replace(/\s+/g, ' ').trim();
  const s = text.match(/^.+?[.?!](?=\s|$)/);
  return (s ? s[0] : text).replace(/^./, (x) => x.toUpperCase());
}
export const isStub = (md: string) => /\*\*Status\.\*\*\s*Not yet written/i.test(md);
