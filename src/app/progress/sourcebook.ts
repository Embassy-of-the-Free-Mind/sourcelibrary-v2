// The progress sourcebook's data (#2113), read at build time. Server-only.
import data from '@/content/progress-sourcebook.json';
import type { PageImageFields } from '@/lib/page-image-url';

export type Passage = {
  q: number; author: string; work: string; year: string; sort: number; edition: string; against: boolean; context: string;
  /** What the passage says, in one line: the card's heading. `lead` is the sentence of narration before it. `order` places it in its section. */
  claim: string; lead?: string; order: number;
  english: string; original?: string; english_original?: boolean; verse?: boolean;
  book_id: string; reader: string; page: number; printed: string | null; short: string; img: PageImageFields;
  checked: { by_eye: boolean; date: string; by: string };
};
export type ShownPassage = Passage & { slug: string };
export type Question = { id: string; q: number; title: string; intro: string };
/** `readable`: a shortlink to the cited page, once the work can be read here but has no passage on this page yet. */
export type NotYet = { q: number; work: string; author: string; year: string; held: boolean; line: string; readable?: string };

const DATA = data as unknown as { intro: string[]; questions: Question[]; passages: Passage[]; notYet: NotYet[] };

/** Only passages read against their page image are shown. */
export const PASSAGES = DATA.passages.filter((p) => p.checked?.by_eye);
export const INTRO = DATA.intro;
export const QUESTIONS = DATA.questions;
const byQ = (a: NotYet, b: NotYet) => a.q - b.q;
export const NOT_YET = DATA.notYet.filter((n) => !n.readable).sort(byQ);
export const NOW_READABLE = DATA.notYet.filter((n) => n.readable).sort(byQ);

/** The book slug, from the reader link the data file carries (`/book/<slug>?page=N`). */
const slugOf = (p: Passage) => p.reader.match(/^\/book\/([^?]+)\?page=\d+$/)![1];
export const passagesFor = (q: number): ShownPassage[] =>
  PASSAGES.filter((p) => p.q === q).sort((a, b) => a.order - b.order).map((p) => ({ ...p, slug: slugOf(p) }));
export const passageAnchor = (p: Passage) => `${p.author}-${p.page}`.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-');

const dates = PASSAGES.map((p) => p.checked.date).sort();
const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });

/** The title plate of Stradanus, Nova reperta (c. 1590): hero and share image. */
export const PLATE = {
  src: 'https://images.sourcelibrary.org/pages/69a5d8cda63a00aaae8aaae5/0003.jpg',
  book: 'nova-reperta-straet',
  page: 3,
  alt: 'Engraved title plate of Nova reperta: a map of the Americas, a compass rose, a printing press, a cannon, a clock, a still, stirrups, guaiac wood and silkworms laid out on the ground, with a young and an old figure at either side.',
  caption: 'Stradanus, Nova reperta, title plate, published by Philips Galle (Antwerp, c. 1590)',
  /** When the passages were checked: one date, or the range. */
  checked: dates.length && dates[0] !== dates[dates.length - 1] ? `${day(dates[0])} to ${day(dates[dates.length - 1])}` : day(dates[0] ?? '2026-12-10'),
};
