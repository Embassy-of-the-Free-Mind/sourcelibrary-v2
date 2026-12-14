/**
 * The public update log at /updates (#568): what changed on the site, written for readers.
 *
 * PRIOR ART: src/app/articles/posts.ts lists articles in one array, and src/data/public-models.ts holds a public
 * page's copy in one module. Neither fits a list that many pull requests add to on the same day: one shared array
 * conflicts on every merge. So each entry is ONE file in src/content/updates/ (the pattern of
 * scripts/eval/experiments/), named `<date>-<slug>.json`, added by the pull request that ships the change. The
 * entry reaches the site in the same release as the change it describes, so the log never announces something
 * that is not live. /new-in-english lists new BOOKS by week; this lists changes to the site.
 *
 * The files are read at build time (both pages are static). checkEntry() is the contract, pinned by
 * tests/unit/site-updates.test.ts over every file.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';

/** Where the entries live, for messages and tests. loadSiteUpdates() spells the path out itself (see there). */
export const UPDATES_DIR = 'src/content/updates';

export const UPDATE_KINDS = ['new', 'improved', 'fixed'] as const;
export type UpdateKind = (typeof UPDATE_KINDS)[number];

export const KIND_LABEL: Record<UpdateKind, string> = { new: 'New', improved: 'Improved', fixed: 'Fixed' };

/**
 * What part of the library an entry is about, for the filter on All updates. Four, on purpose: a reader picks one
 * at a glance, and an author never has to argue which of nine an entry belongs to. New BOOKS are not a topic and
 * not entries: hundreds arrive a week, and /new-in-english lists them.
 */
export const UPDATE_TOPICS = [
  { id: 'explore', label: 'Maps, search and tools' },
  { id: 'reading', label: 'Reading' },
  { id: 'collections', label: 'Collections and articles' },
  { id: 'assistants', label: 'Librarian and AI assistants' },
] as const;
export type UpdateTopic = (typeof UPDATE_TOPICS)[number]['id'];

export function isUpdateTopic(v: unknown): v is UpdateTopic {
  return UPDATE_TOPICS.some((t) => t.id === v);
}

export interface SiteUpdate {
  /** The file's name without `.json`; stable, used as the row's anchor. */
  id: string;
  /** The day the change reached the site, YYYY-MM-DD. */
  date: string;
  kind: UpdateKind;
  topic: UpdateTopic;
  /** Shown on the first view. A highlight is something a returning reader would want to open. */
  highlight: boolean;
  title: string;
  /** One to three plain sentences: what a reader can now do, or what was wrong and is right. */
  text: string;
  /** Where the change can be seen: a path on this site. Required for a highlight. */
  href?: string;
  linkLabel?: string;
  /**
   * A picture of the thing itself, 1200 by 630: a still of the map, the article's opening, the hall. Shown on the
   * highlights and used as the share card when the entry's own page (/updates/<id>) is posted on social media.
   * A file in public/updates/, written as its path on the site: `/updates/<file>.jpg`.
   */
  image?: string;
  /** What the picture shows, for screen readers and the share card. Required with an image. */
  imageAlt?: string;
  /** The pull request that shipped it. Not shown; lets a check find changes that have no entry. */
  pr?: number;
}

const TITLE_MAX = 70;
const TEXT_MIN = 40;
const TEXT_MAX = 320;
/** Pictures live in public/updates/; the test checks each named file is there. */
export const IMAGE_PATH = /^\/updates\/[a-z0-9]+(-[a-z0-9]+)*\.(jpg|png|webp)$/;

/** Every way an entry breaks the contract, in words a pull-request author can act on. Empty when it is sound. */
export function checkEntry(id: string, raw: unknown): string[] {
  const out: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return ['is not a JSON object'];
  const e = raw as Record<string, unknown>;
  const known = new Set(['date', 'kind', 'topic', 'highlight', 'title', 'text', 'href', 'linkLabel', 'image', 'imageAlt', 'pr']);
  for (const k of Object.keys(e)) if (!known.has(k)) out.push(`has an unknown field "${k}"`);

  if (typeof e.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date) || Number.isNaN(Date.parse(`${e.date}T00:00:00Z`))) {
    out.push('date must be YYYY-MM-DD');
  } else if (!id.startsWith(`${e.date}-`)) {
    out.push(`the file name must start with its date (${e.date}-)`);
  }
  if (!/^\d{4}-\d{2}-\d{2}-[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) out.push('the file name must be <date>-<lowercase-words>.json');
  if (!UPDATE_KINDS.includes(e.kind as UpdateKind)) out.push(`kind must be one of ${UPDATE_KINDS.join(', ')}`);
  if (!isUpdateTopic(e.topic)) out.push(`topic must be one of ${UPDATE_TOPICS.map((t) => t.id).join(', ')}`);
  if (typeof e.highlight !== 'boolean') out.push('highlight must be true or false');
  // A fix restores what should have worked. It belongs in All updates, never on the first view.
  if (e.highlight === true && e.kind === 'fixed') out.push('a fix cannot be a highlight');

  if (typeof e.title !== 'string' || !e.title.trim()) out.push('title is missing');
  else if (e.title.length > TITLE_MAX) out.push(`title is over ${TITLE_MAX} characters`);
  if (typeof e.text !== 'string' || e.text.trim().length < TEXT_MIN) out.push(`text is missing or under ${TEXT_MIN} characters`);
  else if (e.text.length > TEXT_MAX) out.push(`text is over ${TEXT_MAX} characters`);

  // This is public copy. Issue numbers, file paths and code names are for the pull request, not the reader.
  for (const field of ['title', 'text', 'linkLabel', 'imageAlt'] as const) {
    const v = e[field];
    if (typeof v !== 'string') continue;
    if (/#\d+/.test(v)) out.push(`${field} carries an issue reference`);
    if (/\bsrc\/|\.tsx?\b|\.mjs\b|`/.test(v)) out.push(`${field} names a file or carries code formatting`);
    if (v.includes('—')) out.push(`${field} uses an em dash; write two sentences`);
  }

  if (e.href !== undefined) {
    if (typeof e.href !== 'string' || !/^\/[a-z0-9]/i.test(e.href) || /\s/.test(e.href)) out.push('href must be a path on this site, starting with /');
    if (typeof e.linkLabel !== 'string' || !e.linkLabel.trim()) out.push('an entry with a href needs a linkLabel');
  } else if (e.linkLabel !== undefined) {
    out.push('linkLabel without a href');
  }
  if (e.image !== undefined) {
    if (typeof e.image !== 'string' || !IMAGE_PATH.test(e.image)) out.push('image must be a file in public/updates/, written /updates/<name>.jpg (or .png, .webp)');
    if (typeof e.imageAlt !== 'string' || e.imageAlt.trim().length < 10) out.push('an entry with an image needs an imageAlt saying what it shows');
  } else if (e.imageAlt !== undefined) {
    out.push('imageAlt without an image');
  }
  if (e.highlight === true && e.href === undefined) out.push('a highlight needs a href: somewhere to open');
  if (e.pr !== undefined && !(Number.isInteger(e.pr) && (e.pr as number) > 0)) out.push('pr must be a pull request number');
  return out;
}

/** Every entry, newest first; a new thing before an improvement before a fix within a day. Throws on a bad file. */
export function loadSiteUpdates(): SiteUpdate[] {
  const entries: SiteUpdate[] = [];
  // Both paths are spelled out as literals under process.cwd() on purpose. The file tracer can narrow that to
  // this one folder; given a variable (a parameter, a constant) it ships the whole repository with every page
  // that imports this file: 1.35 GB per page on the first build of #573, as with /quality in #7318.
  const files = readdirSync(join(process.cwd(), 'src', 'content', 'updates'));
  for (const file of files.filter((f) => f.endsWith('.json')).sort()) {
    const id = file.replace(/\.json$/, '');
    const raw = JSON.parse(readFileSync(join(process.cwd(), 'src', 'content', 'updates', file), 'utf8'));
    const problems = checkEntry(id, raw);
    // A build that drops a bad entry would publish a log with a silent hole in it.
    if (problems.length) throw new Error(`${UPDATES_DIR}/${file}: ${problems.join('; ')}`);
    entries.push({ id, ...(raw as Omit<SiteUpdate, 'id'>) });
  }
  return sortUpdates(entries);
}

/** The address of an entry's own page: the link to post, whose share card is the entry's picture. */
export function updatePath(e: Pick<SiteUpdate, 'id'>): string {
  return `/updates/${e.id}`;
}

/** One entry by its id, for the entry's own page. */
export function findSiteUpdate(id: string): SiteUpdate | undefined {
  return loadSiteUpdates().find((e) => e.id === id);
}

export function sortUpdates(entries: SiteUpdate[]): SiteUpdate[] {
  return [...entries].sort((a, b) =>
    (a.date < b.date ? 1 : a.date > b.date ? -1 : 0)
    || Number(b.highlight) - Number(a.highlight)
    || UPDATE_KINDS.indexOf(a.kind) - UPDATE_KINDS.indexOf(b.kind)
    || a.id.localeCompare(b.id));
}

export interface UpdateDay { date: string; entries: SiteUpdate[] }

/** Consecutive entries of one day, in the order given. */
export function groupUpdatesByDay(entries: SiteUpdate[]): UpdateDay[] {
  const days: UpdateDay[] = [];
  for (const e of entries) {
    const last = days[days.length - 1];
    if (last && last.date === e.date) last.entries.push(e);
    else days.push({ date: e.date, entries: [e] });
  }
  return days;
}

/** The Monday of a date's week, YYYY-MM-DD. */
export function weekStart(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/** Consecutive entries of one week (Monday to Sunday); `date` is the week's Monday. Highlights read by week. */
export function groupUpdatesByWeek(entries: SiteUpdate[]): UpdateDay[] {
  const weeks: UpdateDay[] = [];
  for (const e of entries) {
    const monday = weekStart(e.date);
    const last = weeks[weeks.length - 1];
    if (last && last.date === monday) last.entries.push(e);
    else weeks.push({ date: monday, entries: [e] });
  }
  return weeks;
}

/**
 * How many weeks of highlights the first view shows in full, with their pictures. The log reaches back to December
 * 2025 (#2073), about fifty weeks; older weeks are listed by month as titles, each linking to the entry's own page.
 */
export const RECENT_WEEKS = 8;

/**
 * The day the log began listing every change, fixes included. Weeks before it were written later (#2073) and hold
 * only their highlights, so All updates says both dates rather than claiming a full record back to the first entry.
 */
export const FULL_LOG_SINCE = '2026-11-13';

/** Consecutive entries of one calendar month; `date` is the month, YYYY-MM. For the older part of Highlights. */
export function groupUpdatesByMonth(entries: SiteUpdate[]): UpdateDay[] {
  const months: UpdateDay[] = [];
  for (const e of entries) {
    const month = e.date.slice(0, 7);
    const last = months[months.length - 1];
    if (last && last.date === month) last.entries.push(e);
    else months.push({ date: month, entries: [e] });
  }
  return months;
}

/** "October 2026", for a month heading. `month` is YYYY-MM. */
export function formatUpdateMonth(month: string): string {
  return new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${month}-01T00:00:00Z`));
}

/** "13 November 2026", for the day the log begins. */
export function formatUpdateLong(date: string): string {
  return `${formatUpdateShort(date)} ${date.slice(0, 4)}`;
}

/** "19 November", for a date shown beside an entry inside a week. */
export function formatUpdateShort(date: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' })
    .formatToParts(new Date(`${date}T00:00:00Z`));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('day')} ${part('month')}`;
}

/**
 * How much work went into one week (scripts/maintenance/update-log-stats.mjs writes src/content/update-stats.json,
 * where each figure's method is described). Only `commits` is known for every week; sessions, prompts and hours
 * only from May 2026, when transcripts began to be kept.
 */
export interface WeekStats {
  commits: number; sessions?: number; prompts?: number; hours?: number;
  books_added?: number; books_total?: number; collections_added?: number; collections_total?: number;
  /** Books readable in English at the end of the week, and the change since the week before (from 28 Oct 2026). */
  readable_total?: number; readable_added?: number;
}

/** Week (its Monday) → numbers. Empty when the file is missing, so the log still builds without it. */
export function loadUpdateStats(): Record<string, WeekStats> {
  try {
    // Literal path under process.cwd(), for the file tracer (see loadSiteUpdates).
    const doc = JSON.parse(readFileSync(join(process.cwd(), 'src', 'content', 'update-stats.json'), 'utf8'));
    return (doc?.weeks ?? {}) as Record<string, WeekStats>;
  } catch {
    return {};
  }
}

/** Every week's Monday from `from` to `to` inclusive, newest first. */
export function weeksBetween(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(`${weekStart(to)}T00:00:00Z`);
  const stop = weekStart(from);
  while (d.toISOString().slice(0, 10) >= stop) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() - 7);
  }
  return out;
}

const count = (v: number, one: string) => `${v.toLocaleString('en-US')} ${one}${v === 1 ? '' : 's'}`;

/** What the library gained that week: books newly readable in English, books added, new collections and articles, each with its running total where one is kept. */
export function formatWeekGrowth(s: WeekStats | undefined, articles = 0): string {
  const parts: string[] = [];
  if (s?.readable_total) {
    const total = s.readable_total.toLocaleString('en-US');
    const d = s.readable_added;
    if (d === undefined) parts.push(`${total} books readable in English`);
    else if (d > 0) parts.push(`${count(d, 'more book')} readable in English (${total} in all)`);
    else if (d < 0) parts.push(`${total} books readable in English (${(-d).toLocaleString('en-US')} fewer)`);
    else parts.push(`${total} books readable in English (no change)`);
  }
  if (s?.books_added) parts.push(`${count(s.books_added, 'book')} added (${(s.books_total ?? 0).toLocaleString('en-US')} in all)`);
  if (s?.collections_added) parts.push(count(s.collections_added, 'new collection'));
  if (articles) parts.push(count(articles, 'new article'));
  return parts.join(' · ');
}

/** "384 commits · 82 sessions · 613 prompts · 36 hours"; figures that were not measured are left out. */
export function formatWeekStats(s: WeekStats | undefined): string {
  if (!s?.commits) return '';
  const parts = [count(s.commits, 'commit')];
  if (s.sessions) parts.push(count(s.sessions, 'session'));
  if (s.prompts) parts.push(count(s.prompts, 'prompt'));
  if (s.hours) parts.push(count(s.hours, 'hour'));
  return parts.join(' · ');
}

/** "Thursday 19 November 2026". The date is a calendar day, so it is formatted in UTC and never shifts. */
export function formatUpdateDay(date: string): string {
  // Built from parts: whether en-GB puts a comma after the weekday depends on the runtime's ICU version.
  const parts = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  }).formatToParts(new Date(`${date}T00:00:00Z`));
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${part('weekday')} ${part('day')} ${part('month')} ${part('year')}`;
}
