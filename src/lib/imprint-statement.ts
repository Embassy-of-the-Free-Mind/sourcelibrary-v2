/**
 * Where, by whom and when the printing we hold was made, as prose may print it
 * (v3#2181). The one tidier of `publisher`, the four place columns and
 * `published`: the citation builder and the Zenodo deposit both print what this
 * returns, so a book's citation and its DOI record name the printing alike.
 *
 * PRIOR ART: src/lib/imprint.ts — picks WHICH place column to believe and returns
 * it verbatim; used here. src/lib/publication-date.ts — cleans `published`; used here.
 */
import { resolveImprintPlace, type ImprintPlaceFields } from './imprint';
import { citationYear, displayPublished } from './publication-date';

export type ImprintSource = ImprintPlaceFields & {
  publisher?: string | null;
  published?: string | null;
  format?: string | null;
  resource_type?: string | null;
  title?: string | null;
};

export interface ImprintStatement {
  /** "Basel"; empty where the record names none. */
  place: string;
  /** "Conrad Waldkirch"; empty where the record names none. */
  publisher: string;
  /** "Basel: Conrad Waldkirch". */
  pub: string;
  /** "1589", a hedged form ("circa 1600"), or "n.d.". */
  year: string;
  /** "Basel: Conrad Waldkirch, 1589". */
  imprint: string;
  /** As it reads after "from": "the edition Basel: Conrad Waldkirch, 1589". */
  source: string;
}

const tidy = (v?: string | null) => (v || '').replace(/\s+/g, ' ').trim();
/** Drop the separator a catalogue left hanging, keep "..." and abbreviations' own full stops. */
const unhung = (v: string) => v.replace(/[\s,;:]+$/, '');
const fold = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Catalogue placeholders for "nobody is named": not a name to print. */
const NO_NAME = /^[^\p{L}\p{N}]*(unknown|unknown author|author unknown|publisher not identified|null|undefined|[nz]\.?\s*n\.?|s\.?\s*l\.?|s\.?\s*n\.?|s\.?\s*l\.?\s*[:,]?\s*s\.?\s*n\.?)?[^\p{L}\p{N}]*$/iu;

/** A catalogue's name, or nothing where it says nobody is named. */
export function statedName(v?: string | null): string {
  const t = tidy(v);
  // Letters of any script: `\W` matches 張玉書 whole and would call that author unnamed.
  return /\p{L}/u.test(t) && !NO_NAME.test(t.replace(/[^\p{L}\p{N}.,:;\s]/gu, ' ')) ? t : '';
}

/**
 * A title page's own words for "printed at … by …", copied into the place or printer
 * field. Only wording that leaves a plain name behind is cut: after "apud", "typis" or
 * "ex officina" the name stands in another case, so those imprints are kept whole. "Von"
 * and "bei" open real names ("von Zabern", "Bei jing"), so they go only after "gedruckt".
 */
const PRINTED = '(?:(?:ge|im)?[dt]r[uü]c?kt|imprinted|printed|imprim[ée]e?|impress(?:us|um|a|i|o|e))';
const PRINTER_WORDS = new RegExp(`^(?:${PRINTED}\\s+(?:durch|be[iy]|von|by|per|por|par|chez|zu|at|en|à)|durch|bey|by|per|por|par|chez)\\s+`, 'i');
const PLACE_WORDS = new RegExp(`^(?:${PRINTED}\\s+(?:zu|in|at|en|à)|en)\\s+`, 'i');

/** "Place: Printer" without saying the place twice when the printer field already opens with it. */
function placeAndPrinter(place: string, publisher: string): string {
  if (!place || !publisher) return place || publisher;
  return `${fold(publisher)} `.startsWith(`${fold(place)} `) ? publisher : `${place}: ${publisher}`;
}

/**
 * The bare year where there is one, else the catalogue's hedged form ("circa 1600",
 * "15th century"), else n.d. MARC's "17uu" and the long per-gathering datings of
 * composite manuscripts are n.d.
 */
function proseYear(published?: string | null): string {
  const bare = citationYear(published);
  if (bare) return bare;
  const shown = displayPublished(published);
  return shown && shown.length <= 40 && !/\d[u-]{2}/i.test(shown) ? unhung(shown).replace(/\.$/, '') : 'n.d.';
}

/**
 * `publication_place` came with a catalogue match, which may be another printing: the
 * Kassel "Fama" of 1614 carries a Frankfurt one. The other two places sit with
 * `publisher`, so where they name a different city a stated printer takes theirs. The
 * catalogue's fuller name for the same city stays ("Neustadt an der Weinstrasse").
 */
function placeOf(book: ImprintSource) {
  const resolved = resolveImprintPlace(book);
  const { place_of_publication, place_published } = book;
  const beside = statedName(book.publisher) ? resolveImprintPlace({ place_of_publication, place_published }) : null;
  if (!resolved || beside?.shape !== 'asserted') return resolved;
  return `${fold(resolved.display)} `.startsWith(`${fold(beside.display)} `) ? resolved : beside;
}

/**
 * Several printers as prose names them: "M. F., L. Fawne and S. Gellibrand". Where a name
 * holds a comma of its own ("Arentsz, Pieter") the list is set off with semicolons, so the
 * reader can still count the people.
 */
function printers(all: string[]): string {
  if (all.length < 3) return all.join(' and ');
  const sep = all.some(name => name.includes(',')) ? '; ' : ', ';
  return `${all.slice(0, -1).join(sep)} and ${all[all.length - 1]}`;
}

/**
 * The Bibliotheca Philosophica Hermetica catalogue writes cities in Dutch ("Londen" on 48 live
 * books, "Parijs" 16, "Keulen" 9, "Berlijn|Leipzig"). Those are the cataloguer's words, not the
 * title page's, so an English imprint gives the English name (v3#2264 D). Latin and other
 * title-page forms ("Francofurti", "Lugduni") are left as stated.
 */
const DUTCH_CITIES: Record<string, string> = {
  berlijn: 'Berlin', keulen: 'Cologne', londen: 'London', parijs: 'Paris', straatsburg: 'Strasbourg',
  neurenberg: 'Nuremberg', wenen: 'Vienna', venetie: 'Venice', 'venetië': 'Venice', kopenhagen: 'Copenhagen',
  lissabon: 'Lisbon', praag: 'Prague', bazel: 'Basel', aken: 'Aachen', luik: 'Liège',
};
const DUTCH_CITY = new RegExp(`(?<![\\p{L}])(${Object.keys(DUTCH_CITIES).join('|')})(?![\\p{L}])`, 'giu');

/** A place with the Dutch catalogue names put into English, and the Dutch "en" between them with them. */
export function englishPlace(place: string): string {
  if (!DUTCH_CITY.test(place)) return place;
  DUTCH_CITY.lastIndex = 0;
  return place.replace(DUTCH_CITY, w => DUTCH_CITIES[w.toLowerCase()]).replace(/\s+en\s+/g, ' and ');
}

export function imprintStatement(book: ImprintSource): ImprintStatement {
  const resolved = placeOf(book);
  const place = resolved && resolved.shape !== 'stated-absent' ? englishPlace(statedName(unhung(tidy(resolved.display))).replace(PLACE_WORDS, '')) : '';
  // "London : T. Purfoot", "En Burgos. : Por Martin de Victoria": the place, then the printer.
  const [, head, rest] = statedName(book.publisher).match(/^([^:]+?)\s*:\s+(.+)$/) ?? [];
  const repeatsPlace = !!place && !!head && fold(head.replace(PLACE_WORDS, '')) === fold(place);
  const publisher = printers((repeatsPlace ? rest : statedName(book.publisher).replace(/\s+:\s+/g, ': '))
    .split(/\s*\|\s*/)
    .map(v => unhung(v).replace(PRINTER_WORDS, ''))
    .filter(Boolean));
  const pub = placeAndPrinter(place, publisher);
  const year = proseYear(book.published);
  // "Houghton, Mifflin and company, 1892": the year is already there.
  const imprint = !pub ? year : pub.endsWith(year) ? pub : `${pub}, ${year}`;

  const manuscript = book.resource_type === 'manuscript' || /manuscript/i.test(`${book.format ?? ''} ${book.title ?? ''}`);
  const kind = manuscript ? 'manuscript' : 'edition';
  // With no place and no printer the record cannot say it was printed: many of these are
  // codices ("1325", Trinity College MS R.15.36), so only a stated manuscript is named one.
  const undescribed = manuscript
    ? (year === 'n.d.' ? 'an undated manuscript' : `the manuscript of ${year}`)
    : (year === 'n.d.' ? 'an undated source' : `a source dated ${year}`);
  return { place, publisher, pub, year, imprint, source: pub ? `the ${kind} ${imprint}` : undescribed };
}
