/**
 * Correct what our published Zenodo records say about themselves (v3#2181).
 *
 * 184 of the first 189 list a language model as an author, 44 list a name twice,
 * and their titles do not match the citation the site gives. Derek approved the
 * repair on 2026-12-11. It changes the DETAILS only: title, additional titles,
 * creators, contributors, description and notes, all from the one builder
 * (`src/lib/zenodo-metadata.ts`). It never makes a version or a DOI, and never
 * changes a file, the licence, the access, the date or anything else: those are
 * sent back exactly as Zenodo returned them and compared again afterwards.
 *
 * Two steps, and the second writes only what the first wrote down (the second
 * independent read, 2026-12-11), one record or one named wave at a time (the third, v3#2273):
 *
 *   npx tsx scripts/maintenance/repair-zenodo-records-2181.ts --report r.json
 *       DRY RUN. Reads Mongo and the public records; writes every before/after, and
 *       every record held and why, to r.json; prints its sha256. Nothing else.
 *   … --apply --report r.json --sha256 <hash> (--only id[,id] | --wave ids.txt)
 *         [--with-partner-credit] [--with-ustc-dropped] [--with-live-imprint]
 *       Writes the "after" of each named entry in r.json, and nothing that is not in it.
 *       There is no bare --apply and no --limit: a run names its records. Three classes
 *       are left out by rule unless a flag names the class (RULED_OUT). No Mongo: the
 *       reviewed file is the whole of what is sent. Refuses a file whose hash is not the
 *       one given, a record that moved since the file was made, and a record with an
 *       edit already open on Zenodo (reported, not touched).
 *   … --restore --before-states <file> [--only id[,id] | --wave ids.txt]
 *       THE UNDO: puts back each record's original details from that run's file.
 *
 * Each --apply run writes its own before-state file in BEFORE_STATES_DIR, outside every
 * scratch directory (scratch is archived and removed after 7 days), named with the UTC
 * time and the report's sha256, and prints the path: copy it off the machine after the
 * run. It is JSONL: one line per record, appended and fsynced before that record is
 * written, never rewritten. A run refuses to start if any earlier run's file holds a
 * record it is about to write with a different original: that is a report made after
 * part of the repair, whose "before" is already our own edit.
 *
 * PRIOR ART: scripts/batch/batch-mint-doi.mjs — creates new records; it cannot edit
 * one. The builder is reused from src/lib.
 *
 * Needs MONGODB_URI (dry run, read only) and, to write, ZENODO_ACCESS_TOKEN. It stops
 * at the first record that does not read back, without our token, as it was written.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { MongoClient } from 'mongodb';
import { authorRecords, pageEngines } from '../../src/lib/deposit-facts';
import { englishPlace, imprintStatement, statedName } from '../../src/lib/imprint-statement';
import { isEnglishBook } from '../../src/lib/translation-pane-state';
import type { Book, Page, TranslationEdition } from '../../src/lib/types';
import { citableUstcId } from '../../src/lib/ustc-citation';
import * as editor from '../../src/lib/zenodo-edit';
import type { InvenioRecord } from '../../src/lib/zenodo-edit';
import type { AuthorRecords } from '../../src/lib/deposit-people';
import { buildMetadata, editionModels } from '../../src/lib/zenodo-metadata';

/** Details the repair rewrites. Everything else must come back untouched. */
export const REPAIRED = ['title', 'additional_titles', 'creators', 'contributors', 'description', 'additional_descriptions'] as const;

/**
 * Where the originals are kept. Fixed, so a run cannot be pointed at a fresh, empty directory
 * and miss an earlier run's originals; one file per run inside it (`beforeStatesFile`).
 */
export const BEFORE_STATES_DIR = path.join(os.homedir(), '.sourcelibrary', 'zenodo-repair-2181');

/** This run's before-state file: the UTC time it started and the sha256 of the report it writes. */
export function beforeStatesFile(startedAt: Date, reportSha256: string, dir = BEFORE_STATES_DIR): string {
  const stamp = startedAt.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return path.join(dir, `before-states-${stamp}-${reportSha256}.jsonl`);
}

type Details = Record<string, unknown>;

/** Zenodo answers with labels beside its ids (`{id, title, icon, props}`); it stores the id. */
export function idsOnly(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(idsOnly);
  if (!value || typeof value !== 'object') return value;
  const { id } = value as { id?: unknown };
  if (typeof id === 'string') return { id };
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, idsOnly(v)]));
}

/**
 * The repaired details of a record. An empty list is the same as no list: Zenodo may answer
 * `contributors: []` for a record whose original had none, and a restore must not read that
 * back as "not as written" (v3#2273).
 */
export const pick = (metadata: Details): Details =>
  Object.fromEntries(REPAIRED
    .filter(k => metadata[k] !== undefined && !(Array.isArray(metadata[k]) && (metadata[k] as unknown[]).length === 0))
    .map(k => [k, idsOnly(metadata[k])]));

function theRest(record: InvenioRecord): Details {
  const metadata = idsOnly(record.metadata) as Details;
  for (const key of REPAIRED) delete metadata[key];
  return metadata;
}

/** The body to send: the record as it stands, with only the repaired details replaced. */
export function editedBody(current: InvenioRecord, details: Details): Omit<InvenioRecord, 'id'> {
  const { enabled, default_preview, order } = current.files;
  return {
    access: current.access,
    files: { enabled, ...(default_preview && { default_preview }), ...(order && { order }) },
    ...(current.media_files && { media_files: { enabled: current.media_files.enabled } }),
    pids: current.pids,
    custom_fields: current.custom_fields ?? {},
    metadata: { ...theRest(current), ...pick(details) } as InvenioRecord['metadata'],
  };
}

/** What must not move: every other detail, the DOI, the access, and each file's checksum and size. */
function untouched(record: InvenioRecord) {
  return {
    metadata: theRest(record),
    files: Object.entries(record.files.entries ?? {}).map(([name, f]) => `${name} ${f.checksum} ${f.size}`).sort(),
    doi: record.pids?.doi?.identifier,
    access: [record.access.record, record.access.files],
    custom_fields: record.custom_fields ?? {},
  };
}

/** Problems found reading a record back; empty when it is as written and nothing else moved. */
export function differences(before: InvenioRecord, after: InvenioRecord, wanted: Details): string[] {
  const got = pick(after.metadata);
  const want = pick(wanted);
  const [a, b] = [untouched(before), untouched(after)];
  return [
    ...REPAIRED.filter(k => !isDeepStrictEqual(got[k], want[k])).map(k => `${k} is not as written`),
    ...(Object.keys(a) as (keyof typeof a)[]).filter(k => !isDeepStrictEqual(a[k], b[k])).map(k => `${k} changed`),
  ];
}

// ─── Which records are held, by rule ────────────────────────────────────────────

const fold = (v?: string | null) => (v || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\band\b/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const firstWord = (v?: string | null) => fold(v).split(' ')[0] || '';

/** One word in two spellings ("Roma", "Rome"; "Londen", "London"): at most two letters apart. */
export function spelledAlike(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 2) return false;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length] <= 2;
}

/**
 * A record left exactly as it is, and why. Each rule reads the book, never a list of ids:
 * - hidden for rights: the book is hidden with a rights reason; Derek's approval leaves them out.
 * - printed in English: the builder would call the text a transcription, but the deposited
 *   file says "Translated by Source Library", so the record cannot be put right alone.
 * - imprint unproven: the book's own record cannot say where it was printed. Its place
 *   fields name two different cities and it names no printer to choose between them; or
 *   it is dated before 1450, so the "place" is a library's city, not a place of printing.
 */
export function holdReason(book: Book): string | null {
  const b = book as Book & Record<string, unknown>;
  if (b.visible === false && /rights/i.test(String(b.hidden_reason ?? ''))) return 'hidden for rights';
  if (isEnglishBook(book.language)) return 'printed in English';
  const places = (['publication_place', 'place_of_publication', 'place_published'] as const)
    .map(field => b[field]).filter((v): v is string => typeof v === 'string' && !!fold(v));
  const twoCities = places.some(a => places.some(b2 => !spelledAlike(firstWord(a), firstWord(b2))));
  if (twoCities && !fold(String(b.publisher ?? ''))) return 'imprint unproven: two cities, no printer';
  const year = Number(String(b.published ?? '').match(/\d{3,4}/)?.[0]);
  if (places.length && year && year < 1450) return 'imprint unproven: a place of printing on a work dated before printing';
  return null;
}

/** "Place", "Publisher" and "USTC" as the live record's description lists them, where it does. */
export function liveImprint(description?: string): { place?: string; publisher?: string; ustc?: string } {
  const item = (label: string) => description?.match(new RegExp(`<li>\\s*${label}:\\s*([^<]*?)\\s*</li>`, 'i'))?.[1] || undefined;
  return { place: item('Place'), publisher: item('Publisher'), ustc: item('USTC') };
}

/** A name, or '' where the live record printed a placeholder ("n.p.", "s.n.", "[S.l. : s.n.]"). */
const stated = (v?: string) => (/^\W*(n\.?\s*p|s\.?\s*l|sine loco)\W*$/i.test(v ?? '') ? '' : statedName(v));

/** One city named two ways: "Frankfurt" and "Frankfurt am Main". */
const sameCity = (a: string, b: string) => `${fold(a)} `.startsWith(`${fold(b)} `) || `${fold(b)} `.startsWith(`${fold(a)} `);

/** One printer, whether or not the live record opened with the place ("Venice : Lucas Dominici"). */
function samePrinter(live: string, now: string) {
  if (fold(live) === fold(now)) return true;
  const rest = live.match(/^[^:]+?\s*:\s+(.+)$/)?.[1];
  return !!rest && fold(rest) === fold(now);
}

/**
 * Where the repair would name another city or another printer than the live record, or
 * another USTC number, the change rests on our stored fields and nobody has read the
 * title page. Until someone does, the record keeps the imprint it has: the book is built
 * with the live record's place, printer and USTC number. Not a change: the same city
 * written longer ("Frankfurt am Main"), the printer without the place in front of it, a
 * placeholder the live record printed ("n.p.", "s.n.") and the builder leaves out, and a
 * USTC number dropped because it was never checked against our title page (#1685, #1804).
 * And nothing is held once the book's imprint carries a title-page reading.
 */
export function imprintChange(book: Book, description?: string): string | null {
  // A live record with no "Original work" list says nothing to compare against.
  if (!/<li>/i.test(description ?? '')) return null;
  // Someone has read the title page and recorded it (setCatalogueFields, source title-page-read).
  if (titlePageRead(book)) return null;
  const live = liveImprint(description);
  // The live record printed the catalogue's Dutch ("Berlijn|Leipzig"); the same city in English is no change.
  const [place, publisher] = [englishPlace(stated(live.place)), stated(live.publisher)];
  const now = imprintStatement(book);
  const ustc = citableUstcId(book) ?? undefined;
  const moved = [
    place && !sameCity(place, now.place) && `place ${place} → ${now.place || '(none)'}`,
    publisher && !samePrinter(publisher, now.publisher) && `printer ${publisher} → ${now.publisher || '(none)'}`,
    live.ustc && ustc && live.ustc !== ustc && `USTC ${live.ustc} → ${ustc}`,
  ].filter(Boolean);
  return moved.length ? moved.join('; ') : null;
}

/** The imprint fields carry a title-page reading (Codex Vaticanus 1859, read on 2026-12-11). */
export function titlePageRead(book: Book): boolean {
  const stamps = (book as Book & { field_provenance?: Record<string, { source?: string } | undefined> }).field_provenance ?? {};
  return ['publisher', 'place_of_publication', 'publication_place', 'place_published'].some(f => stamps[f]?.source === 'title-page-read');
}

/** A USTC number on the live record that the repair leaves out, unchecked against our title page. */
export function ustcDropped(book: Book, description?: string): string | null {
  const { ustc } = liveImprint(description);
  return ustc && !citableUstcId(book) ? ustc : null;
}

/**
 * The book as the live record describes its place and printer, for building a record that
 * keeps them. Not its USTC number: that is printed only where our own record has checked
 * it against the title page (`citableUstcId`), the rule the other records are repaired by.
 * Stamping the live number `ustc_scope: 'edition'` here let 4 records keep an unchecked
 * number the other 46 lose (v3#2264).
 */
export function withLiveImprint(book: Book, description?: string): Book {
  const found = liveImprint(description);
  const live = { place: stated(found.place), publisher: stated(found.publisher) };
  const keep: Record<string, unknown> = {};
  if (live.place) Object.assign(keep, { publication_place: live.place, place_of_publication: null, place_published: null });
  if (live.publisher) keep.publisher = live.publisher; // imprint-write-ok: an in-memory copy for the Zenodo record, never written to books
  return { ...book, ...keep } as Book;
}

type Person = { person_or_org?: { name?: string; type?: string }; role?: unknown };
/**
 * The model and Source Library credits the live records carry, exactly, as read from all 189
 * on 2026-12-11 (v3#2273). Not a pattern: "any name containing claude, gemini or gpt" or
 * "(translator)" also matched "Ficino, Marsilio (translator)", a person the check must see.
 * A credit not on this list counts as a person: it is kept, or the record is held.
 */
export const MODEL_CREDITS = new Set(['google gemini (ai)', 'source library (translator)', 'source library (ai)', 'source library', 'manual (ai)']);
export const isModelOrUs = (name?: string) => MODEL_CREDITS.has((name ?? '').normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase());
/** "Various", "Unknown", "Anonymous": a placeholder for an author, which our record may name another way. */
const NO_AUTHOR = /^(various( authors)?|unknown( authors?)?|anonymous|anon)$/;

const tokens = (name?: string) => fold(name).split(' ').filter(Boolean);
const sameName = (a?: string, b?: string) => tokens(a).sort().join(' ') === tokens(b).sort().join(' ');
/** Every word of the name stands in the text ("scribes, Unknown Aztec" in "Unknown Aztec scribes"). */
const namedIn = (name: string | undefined, text: string) => {
  const words = new Set(tokens(text));
  const own = tokens(name);
  return own.length > 0 && own.every(w => words.has(w));
};

/**
 * The creators to send, and what the live record's people become (v3#2264 D).
 *
 * The builder files an edition's helpers as contributors, and moving a partner's public credit
 * is Derek's call, not a repair's. So the live creators are walked IN ORDER:
 * - a model or Source Library is dropped (that is the repair);
 * - a creator the builder also lists as a creator stays where it stood, in the builder's form;
 * - a creator named in the live record's "Author:" line, or an author placeholder ("Various",
 *   "Unknown"), is an author the builder names from our record; its place is taken by the
 *   builder's authors;
 * - anyone else is a PARTNER (Ancient Wisdom Trust, the Embassy of the Free Mind) and keeps its
 *   live entry exactly, role included, in the same order against every person who stays. It is
 *   taken out of the contributors so it is not credited twice.
 * The builder's authors who were not on the live record go, together, where the first dropped
 * credit stood (the "Source Library (AI)" in front of a partner), or last when nothing was dropped.
 *
 * `missing` lists the live creators who are not models, not Source Library and not placeholders
 * and who appear nowhere in the creators or contributors sent. The report holds any record where
 * it is not empty: a person dropped from a DOI record is not a repair to make unread.
 */
export function keepPartnerCredits(live: Details, wanted: Details, authorLine = ''): { wanted: Details; kept: string[]; missing: string[] } {
  const liveCreators = (live.creators as Person[] | undefined) ?? [];
  const built = (wanted.creators as Person[] | undefined) ?? [];
  const contributors = (wanted.contributors as Person[] | undefined) ?? [];
  const nameOf = (p: Person) => p.person_or_org?.name ?? '';

  const out: (Person | 'SLOT')[] = [];
  const used = new Set<Person>();
  const partners: Person[] = [];
  for (const c of liveCreators) {
    const name = nameOf(c);
    if (isModelOrUs(name)) { out.push('SLOT'); continue; }
    const same = built.find(b => !used.has(b) && sameName(nameOf(b), name));
    if (same) { used.add(same); out.push(same); continue; }
    if (NO_AUTHOR.test(fold(name)) || (authorLine && namedIn(name, authorLine))) { out.push('SLOT'); continue; }
    const entry = idsOnly(c) as Person;
    partners.push(entry);
    out.push(entry);
  }
  const added = built.filter(b => !used.has(b));
  const first = out.indexOf('SLOT');
  const placed = first === -1 ? [...out, ...added] : [...out.slice(0, first), ...added, ...out.slice(first)];
  const creators = placed.filter((p): p is Person => p !== 'SLOT');
  const after = {
    ...wanted,
    creators,
    contributors: contributors.filter(k => !partners.some(p => sameName(nameOf(p), nameOf(k)))),
  };

  return { wanted: after, kept: partners.map(nameOf), missing: creatorsMissing(live, after) };
}

/** Live creators who are not models, Source Library or a placeholder, and are nowhere in the after-state's creators or contributors. */
export function creatorsMissing(before: Details, after: Details): string[] {
  const nameOf = (p: Person) => p.person_or_org?.name ?? '';
  const sent = new Set([...((after.creators as Person[] | undefined) ?? []), ...((after.contributors as Person[] | undefined) ?? [])].flatMap(p => tokens(nameOf(p))));
  // The live records carry names split from a whole author string: "(1463-1494), Pico della Mirandola,
  // Giovanni", "Sprenger, Heinrich Kramer & Jacob", "Cornarius, trans. Janus". A person is accounted for
  // when every word of the name, less dates and qualifiers, stands among the names sent.
  const words = (name: string) => tokens(name).filter(w => !QUALIFIER.test(w));
  return ((before.creators as Person[] | undefined) ?? []).map(nameOf)
    .filter(name => !isModelOrUs(name) && !NO_AUTHOR.test(fold(name)))
    .filter(name => { const own = words(name); return !own.length || !own.every(w => sent.has(w)); });
}
/** Words in a credit that are not part of the name. */
const QUALIFIER = /^(\d+|attrib|attributed|attr|trans|transl|translator|translated|ed|eds|editor|etc|to|by)$/;

// ─── The reviewed report, and the before-state files ────────────────────────────

/** What the book's page records show about who made the text deposited (`pageEngines`, as the mint reads it). */
export interface PageFacts {
  /** Models named on the edition row when it was minted. */
  edition: string[];
  /** Models named on the edition's pages as they stood when it froze (`asDeposited`): what the description names. */
  pages: string[];
  /** Pages with text whose record names no model. */
  unrecorded: number;
  /** Pages typed or corrected by a person, or taken from a published text. */
  by_person: number;
  /**
   * Pages whose text was written again after the edition froze (`asDeposited`). The deposited file
   * holds their earlier text: its model comes from the first later `page_revisions` row, or the page
   * counts as `unrecorded`. Their model now is never named.
   */
  changed_since_deposit: number;
  /** Of those, pages whose model at the deposit was read back from `page_revisions`. */
  restored_from_revisions: number;
}

export interface ReportEntry {
  id: string;
  book: string;
  doi: string;
  /** Why it is left as it is; an entry with a hold is never written. */
  held?: string;
  /** The imprint change that was held back, with the live imprint kept. */
  imprint_kept?: string;
  /** A USTC number on the live record the repair leaves out (never checked against our title page). */
  ustc_dropped?: string;
  /** Partner credits kept as creators, with their live role and order. */
  credits_kept?: string[];
  /** Live creators (not models, not Source Library) the after-state would drop; the entry is held. */
  creators_missing?: string[];
  /** An edit already open on Zenodo when the report was made. */
  open_edit?: boolean;
  /** The page records behind the description's sentence on how the text was made. */
  page_facts?: PageFacts;
  files?: string[];
  before?: Details;
  after?: Details;
}
export interface Report { made_at: string; commit?: string; entries: ReportEntry[] }

/**
 * Classes a run leaves out unless a flag names the class (the third read, v3#2273). Each is a
 * record whose after-state rests on something nobody has checked, or that moves a public credit:
 * - partner credit: a partner (Ancient Wisdom Trust, Derek Lomas) kept as a creator, which is
 *   Derek's call, not a repair's;
 * - USTC dropped: the record would lose a USTC number;
 * - live imprint: the record keeps a live imprint our own record disagrees with, unread on the
 *   title page (18053504 would print Frankfurt; its title page says Geneva).
 */
export const RULED_OUT = {
  'partner credit kept as creator': { flag: '--with-partner-credit', applies: (e: ReportEntry) => !!e.credits_kept?.length },
  'would lose a USTC number': { flag: '--with-ustc-dropped', applies: (e: ReportEntry) => !!e.ustc_dropped },
  'keeps a live imprint': { flag: '--with-live-imprint', applies: (e: ReportEntry) => !!e.imprint_kept },
} as const;
export type RuledOutClass = keyof typeof RULED_OUT;

/** The classes that keep this entry out of a run given these flags; empty when it may be written. */
export function ruledOut(entry: ReportEntry, flags: readonly string[] = []): RuledOutClass[] {
  return (Object.keys(RULED_OUT) as RuledOutClass[])
    .filter(k => RULED_OUT[k].applies(entry) && !flags.includes(RULED_OUT[k].flag));
}

/**
 * The records a run names: `--only id,id` or `--wave <file of ids>` (one per line, `#` comments).
 * There is no other way to choose: a bare --apply wrote every writeable entry, and `--limit 1`
 * wrote whichever came first in the report (v3#2273).
 */
export function namedIds(only: string | undefined, waveFile: string | undefined): string[] {
  if (only && waveFile) throw new Error('give --only or --wave, not both');
  const ids = only
    ? only.split(',')
    : waveFile ? fs.readFileSync(waveFile, 'utf8').split('\n').map(l => l.replace(/#.*/, '')) : [];
  const named = [...new Set(ids.map(s => s.trim()).filter(Boolean))];
  if (!named.length) throw new Error('name the records: --only <id>[,<id>] or --wave <file of ids>. There is no bare --apply.');
  const bad = named.filter(id => !/^\d+$/.test(id));
  if (bad.length) throw new Error(`not Zenodo record ids: ${bad.join(', ')}`);
  return named;
}

/**
 * What a run named comes to: the entries it will try, and every named id it will not,
 * with the reason. A named id the report does not hold is an error, not a skip.
 */
export function chooseEntries(report: Report, ids: string[], flags: readonly string[] = []): { todo: ReportEntry[]; left: string[] } {
  const byId = new Map(report.entries.map(e => [e.id, e]));
  const unknown = ids.filter(id => !byId.has(id));
  if (unknown.length) throw new Error(`not in the report: ${unknown.join(', ')}`);
  const todo: ReportEntry[] = [];
  const left: string[] = [];
  for (const id of ids) {
    const e = byId.get(id)!;
    const classes = ruledOut(e, flags);
    if (e.held) left.push(`${id}: held, ${e.held}`);
    else if (!e.after) left.push(`${id}: no after-state`);
    else if (classes.length) left.push(`${id}: left out by rule (${classes.map(c => `${c}; ${RULED_OUT[c].flag} names it`).join(', ')})`);
    else todo.push(e);
  }
  return { todo, left };
}

export function readReport(file: string): { report: Report; sha256: string } {
  const bytes = fs.readFileSync(file);
  return { report: JSON.parse(bytes.toString('utf8')) as Report, sha256: createHash('sha256').update(bytes).digest('hex') };
}

export interface BeforeState { id: string; doi?: string; saved_at: string; original: InvenioRecord }

/** First line per record: its original. Later lines for the same record are ignored. */
export function readBeforeStates(file: string): Map<string, BeforeState> {
  const states = new Map<string, BeforeState>();
  if (!fs.existsSync(file)) return states;
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const state = JSON.parse(line) as BeforeState; // a torn last line throws: read it by hand, never guess
    if (!states.has(state.id)) states.set(state.id, state);
  }
  return states;
}

/** Every earlier run's originals, oldest file first, so a record's first saved original wins. */
export function readAllBeforeStates(dir = BEFORE_STATES_DIR): Map<string, BeforeState> {
  const states = new Map<string, BeforeState>();
  if (!fs.existsSync(dir)) return states;
  const files = fs.readdirSync(dir).filter(f => /^before-states.*\.jsonl$/.test(f)).sort();
  for (const f of files) for (const [id, s] of readBeforeStates(path.join(dir, f))) if (!states.has(id)) states.set(id, s);
  return states;
}

/** Records the files already hold with an original that is not the "before" the report would write over. */
export function conflictingOriginals(states: Map<string, BeforeState>, entries: ReportEntry[]): string[] {
  return entries.filter(e => !e.held && e.before && states.has(e.id))
    .filter(e => !isDeepStrictEqual(pick(states.get(e.id)!.original.metadata), e.before))
    .map(e => e.id);
}

/** One line, written whole and flushed to disk before the record it saves is touched. */
export function appendBeforeState(file: string, state: BeforeState) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const fd = fs.openSync(file, 'a', 0o600);
  try {
    fs.writeSync(fd, `${JSON.stringify(state)}\n`);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// ─── Zenodo ─────────────────────────────────────────────────────────────────────

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function write(id: string, before: InvenioRecord, wanted: Details) {
  const draft = await editor.openEdit(id);
  // Checked before this call too; this catches an edit opened in between.
  if (!isDeepStrictEqual(idsOnly(draft.metadata), idsOnly(before.metadata))) {
    throw new Error(`${id}: an edit is already open on Zenodo and differs from the published record`);
  }
  const saved = await editor.putEdit(id, editedBody(before, wanted));
  if (saved.errors?.length) {
    await editor.discardEdit(id);
    throw new Error(`${id}: Zenodo refused the edit, which was discarded: ${JSON.stringify(saved.errors)}`);
  }
  await editor.publishEdit(id);

  let problems: string[] = [];
  for (const pause of [2000, 5000, 15000, 30000]) { // the public copy can lag a publish
    await wait(pause);
    const after = await editor.getPublicRecord(id);
    problems = after ? differences(before, after, wanted) : ['the public record is gone'];
    if (!problems.length) return;
  }
  throw new Error(`${id}: ${problems.join('; ')}`);
}

/** An edit left open on Zenodo is reported and passed over: publishing over it would publish it too. */
async function openEditNote(id: string, wanted?: Details): Promise<string | null> {
  const draft = await editor.getOpenEdit(id);
  if (!draft) return null;
  const ours = wanted && !REPAIRED.some(k => !isDeepStrictEqual(pick(draft.metadata)[k], pick(wanted)[k]));
  return ours
    ? 'an edit holding exactly this repair is open and unpublished (a run stopped between saving and publishing): publish or discard it by hand'
    : 'an edit is open on Zenodo that is not this repair: someone else\'s, or a failed run\'s; left alone';
}

/** THE UNDO: the originals in one named run's file, all of them or the ids named. */
async function restore(file: string | undefined, ids: string[] | undefined) {
  if (!file) throw new Error('--restore needs --before-states <file>: the file the run being undone printed');
  if (!fs.existsSync(file)) throw new Error(`${file} does not exist`);
  console.log(`restoring from ${file}`);
  const all = readBeforeStates(file);
  const missing = (ids ?? []).filter(id => !all.has(id));
  if (missing.length) throw new Error(`not in ${file}: ${missing.join(', ')}`);
  const states = [...all.values()].filter(s => !ids || ids.includes(s.id));
  if (!states.length) throw new Error(`Nothing to restore in ${file}`);
  for (const { id, original } of states) {
    const now = await editor.getPublicRecord(id);
    if (!now) throw new Error(`${id}: the public record is gone`);
    const note = await openEditNote(id);
    if (note) { console.log(`NOT restored ${id}: ${note}`); continue; }
    if (differences(now, now, original.metadata).length) await write(id, now, pick(original.metadata));
    console.log(`restored ${id}`);
  }
}

// ─── Step 1: the report ─────────────────────────────────────────────────────────

async function mintedEditions() {
  const client = await new MongoClient(process.env.MONGODB_URI!).connect();
  const db = client.db('bookstore');
  type Minted = Book & { editions: (TranslationEdition & { zenodo_id?: string })[] };
  const books = await db.collection('books')
    .find({ 'editions.doi': { $exists: true } }, { projection: { embedding: 0, index: 0, chapters: 0, reading_summary: 0 } })
    .sort({ id: 1 }).toArray() as unknown as Minted[];
  const editions = [];
  for (const book of books) {
    const authors = await authorRecords(db, book);
    for (const edition of book.editions.filter(e => e.doi)) {
      // The deposit's own pages, as the mint reads them (mint-doi/route.ts): who made their text.
      const pages = await db.collection('pages')
        .find({ book_id: book.id, id: { $in: edition.page_ids ?? [] } }, { projection: { _id: 0, id: 1, translation: 1, 'ocr.model': 1, 'ocr.updated_at': 1 } })
        .toArray() as unknown as (Page & DepositPage)[];
      if (!pages.length) throw new Error(`${book.id}: edition ${edition.doi} names no page we hold; its method sentence cannot be read off the pages`);
      // A page written again after the edition froze: its first later revision row holds the text
      // (and model) the deposited file was made from (page-text-writer stores the PRIOR state).
      if (edition.created_at) {
        const revs = await db.collection('page_revisions')
          .find({ page_id: { $in: pages.map(p => p.id) }, field: /^(translation|ocr)(\.|$)/, created_at: { $gt: new Date(edition.created_at) } },
            { projection: { _id: 0, page_id: 1, field: 1, source: 1, model: 1, prior_state: 1, created_at: 1 } })
          .sort({ created_at: 1 }).toArray();
        const byPage = new Map(pages.map(p => [p.id, p]));
        for (const r of revs) noteRevision(byPage.get(r.page_id), r);
      }
      editions.push({ book, edition, authors, pages, id: String(edition.zenodo_id || edition.doi!.split('.').pop()) });
    }
  }
  await client.close();
  return editions;
}

/**
 * A deposit page, with the model its text had when the edition froze where a later write replaced it
 * (`null`: no model on that revision, or no text then). Read from `page_revisions` by `mintedEditions`.
 */
type DepositPage = Pick<Page, 'translation' | 'ocr'> & {
  id?: string;
  at_deposit?: { translation?: string | null; ocr?: string | null };
  /** Steps whose only later revisions re-parsed the text (`translation.text`, the notes layer): model untouched. */
  reparsed?: ('translation' | 'ocr')[];
};

/**
 * Fold one later `page_revisions` row into the page, oldest first. A `translation` or `ocr` row holds
 * the PRIOR state (page-text-writer), so the first one names the model the deposited text had. A
 * refused write (`health-gate-refused`, `guard-refused`) logs the candidate, never the prior: skipped.
 * A sub-field row (`translation.text`, the notes-layer backfill of 2026-05-31) leaves the model alone.
 */
export function noteRevision(page: DepositPage | undefined, r: { field: string; source?: string; model?: string | null; prior_state?: string }) {
  if (!page || /refused/.test(r.source ?? '')) return;
  const step = r.field.split('.')[0] as 'translation' | 'ocr';
  if (page.at_deposit && step in page.at_deposit) return;
  if (r.field !== step) { if (!page.reparsed?.includes(step)) page.reparsed = [...(page.reparsed ?? []), step]; return; }
  page.at_deposit = { ...page.at_deposit, [step]: r.prior_state === 'absent' ? null : (r.model ?? null) };
}

/**
 * The page as it stood in the deposited file. The edition froze at `created_at`; a field written
 * again since then (a revision row after it, or an `updated_at` after it with no re-parse row to
 * explain it) takes the model from its first later revision row, which holds the prior state, or no
 * model when none is on record
 * (21460068: page 412 re-translated 2026-11-04 by gemini-3.8-flash-low; the 2026-07-20 PDF holds
 * the gemini-3-flash-preview text). Only the steps the sentence names count: the transcription only
 * for an English book (`pageEngines`).
 */
export function asDeposited(edition: Pick<TranslationEdition, 'created_at'>, page: DepositPage, english: boolean): { page: DepositPage; changed: boolean; restored: boolean } {
  const frozen = edition.created_at ? new Date(edition.created_at).getTime() : NaN;
  if (Number.isNaN(frozen)) return { page, changed: false, restored: false };
  const later = (t: unknown) => !!t && new Date(t as string).getTime() > frozen;
  const out: DepositPage = { ...page };
  let changed = false, restored = false;
  for (const field of english ? (['translation', 'ocr'] as const) : (['translation'] as const)) {
    const step = page[field] as { model?: string; updated_at?: unknown } | undefined;
    const fromRevision = page.at_deposit && field in page.at_deposit;
    // Written since only by a re-parse of its text: the model it names is the one it had.
    if (!fromRevision && (!later(step?.updated_at) || page.reparsed?.includes(field))) continue;
    changed = true;
    const model = fromRevision ? page.at_deposit![field] ?? undefined : undefined;
    if (model) restored = true;
    out[field] = { ...(step ?? {}), model } as never;
  }
  return { page: out, changed, restored };
}

/**
 * One record's before and after, from the book, its edition, its author records, the edition's
 * pages and the live record. No database, no network: what the dry run writes for one record.
 */
export function repairEntry({ book, edition, authors, pages, before }: {
  book: Book; edition: TranslationEdition; authors: AuthorRecords; pages: Pick<Page, 'translation' | 'ocr'>[]; before: InvenioRecord;
}): Omit<ReportEntry, 'id' | 'book' | 'doi'> {
  const files = Object.keys(before.files.entries ?? {});
  const description = before.metadata.description;
  const imprint_kept = imprintChange(book, description) ?? undefined;
  const source = imprint_kept ? withLiveImprint(book, description) : book;
  // "With language models" from the page records, as the mint says it (v3#2273), not the edition row.
  // The pages as they stood in the deposited file, not as they stand now (v3#2273).
  const english = isEnglishBook(book.language);
  const deposited = pages.map(p => asDeposited(edition, p, english));
  const { models, unrecorded, byPerson } = pageEngines(book, deposited.map(d => d.page));
  const page_facts: PageFacts = {
    edition: editionModels(edition), pages: models, unrecorded, by_person: byPerson,
    changed_since_deposit: deposited.filter(d => d.changed).length, restored_from_revisions: deposited.filter(d => d.restored).length,
  };
  const built = pick(buildMetadata(source, edition, { files: files.map(filename => ({ filename })), authors, models, unrecorded, byPerson }));
  const authorLine = description?.match(/<li>\s*Authors?:\s*([^<]*?)\s*<\/li>/i)?.[1] ?? '';
  const { wanted: after, kept, missing } = keepPartnerCredits(pick(before.metadata), built, authorLine);
  // A record that keeps its live imprint still loses an unchecked USTC number (v3#2264).
  const ustc_dropped = ustcDropped(book, description) ?? undefined;
  // Held, with its before and after kept for a person to read: never written as it stands.
  const dropsPeople = missing.length ? { held: `a live creator would be dropped: ${missing.join('; ')}`, creators_missing: missing } : {};
  return {
    ...dropsPeople, files, page_facts, before: pick(before.metadata), after,
    ...(imprint_kept && { imprint_kept }), ...(ustc_dropped && { ustc_dropped }), ...(kept.length && { credits_kept: kept }),
  };
}

async function makeReport(file: string) {
  const entries: ReportEntry[] = [];
  const canSeeEdits = !!process.env.ZENODO_ACCESS_TOKEN;
  for (const { book, edition, id, authors, pages } of await mintedEditions()) {
    const base = { id, book: book.id, doi: edition.doi! };
    const held = holdReason(book);
    if (held) { entries.push({ ...base, held }); continue; }

    await wait(700);
    const before = await editor.getPublicRecord(id);
    if (!before) throw new Error(`${id}: no public record for version ${edition.version} of ${book.id}`);
    if (before.pids?.doi?.identifier !== edition.doi) throw new Error(`${id}: carries ${before.pids?.doi?.identifier}, our edition says ${edition.doi}`);
    const files = Object.keys(before.files.entries ?? {});
    if (!files.length) { entries.push({ ...base, held: 'no file to see' }); continue; }

    entries.push({ ...base, ...repairEntry({ book, edition, authors, pages, before }), ...(canSeeEdits && (await editor.getOpenEdit(id)) && { open_edit: true }) });
  }
  const report: Report = { made_at: new Date().toISOString(), commit: process.env.GIT_COMMIT, entries };
  fs.writeFileSync(file, `${JSON.stringify(report, null, 1)}\n`);
  return report;
}

/**
 * The missing-creator check, over EVERY entry with an after-state, held ones included, so it can
 * fire (v3#2273: counted over the unheld only, it read 0 by construction). `held` should equal the
 * entries the report held for it; `unheld` must be empty.
 */
export function missingCreatorCheck(entries: ReportEntry[]): { held: string[]; unheld: string[] } {
  const rows = entries.filter(e => e.before && e.after)
    .flatMap(e => creatorsMissing(e.before!, e.after!).map(n => ({ e, line: `${e.id} [${n}]` })));
  return { held: rows.filter(r => r.e.held).map(r => r.line), unheld: rows.filter(r => !r.e.held).map(r => r.line) };
}

export function summarise(report: Report): string[] {
  const out: string[] = [];
  const groups = new Map<string, string[]>();
  const add = (what: string, id: string) => groups.set(what, [...(groups.get(what) ?? []), id]);
  for (const e of report.entries) {
    if (e.held) { add(`held, ${e.held.startsWith('a live creator') ? 'a live creator would be dropped' : e.held}`, e.creators_missing ? `${e.id} [${e.creators_missing.join('; ')}]` : e.id); continue; }
    add(isDeepStrictEqual(e.before, e.after) ? 'already right' : 'would change', e.id);
    if (e.ustc_dropped) add('USTC number left out (not checked against our title page)', `${e.id} [${e.ustc_dropped}]`);
    if (e.open_edit) add('an edit is open on Zenodo', e.id);
    if (e.page_facts?.by_person) add('pages by a person (said in the description)', `${e.id} [${e.page_facts.by_person}]`);
    if (e.page_facts?.unrecorded) add('pages with no model on record (said in the description)', `${e.id} [${e.page_facts.unrecorded}]`);
    if (e.page_facts?.changed_since_deposit) add('pages written again since the deposit (model at the deposit read from page_revisions, else no model on record)', `${e.id} [${e.page_facts.changed_since_deposit} changed, ${e.page_facts.restored_from_revisions} read back]`);
  }
  const check = missingCreatorCheck(report.entries);
  out.push(`CHECK live creators (not models) missing from the after-state, over every entry: held for it ${check.held.length}; NOT held but missing ${check.unheld.length} (must be 0)`);
  for (const line of [...check.held.map(l => `held   ${l}`), ...check.unheld.map(l => `UNHELD ${l}`)]) out.push(`  ${line}`);
  for (const [what, ids] of groups) out.push(`${what}: ${ids.length}${what === 'would change' || what === 'already right' ? '' : `\n  ${ids.join('\n  ')}`}`);
  // What a run leaves out unless a flag names the class: each class, each record, and why.
  const writeable = report.entries.filter(e => !e.held && e.after);
  for (const k of Object.keys(RULED_OUT) as RuledOutClass[]) {
    const hit = writeable.filter(e => RULED_OUT[k].applies(e));
    const why = (e: ReportEntry) => (k === 'partner credit kept as creator' ? e.credits_kept!.join(', ') : k === 'would lose a USTC number' ? e.ustc_dropped : e.imprint_kept);
    out.push(`left out by rule, ${k} (unless ${RULED_OUT[k].flag}): ${hit.length}${hit.length ? `\n  ${hit.map(e => `${e.id} [${why(e)}]`).join('\n  ')}` : ''}`);
  }
  const free = writeable.filter(e => !ruledOut(e).length && !isDeepStrictEqual(e.before, e.after));
  out.push(`would change and fall in no class left out by rule: ${free.length}`);
  return out;
}

// ─── Step 2: write what the report says ─────────────────────────────────────────

async function applyReport(file: string, sha256: string | undefined, ids: string[], flags: string[]) {
  const { report, sha256: actual } = readReport(file);
  console.log(`report ${file} sha256 ${actual} (made ${report.made_at})`);
  if (!sha256) throw new Error('--apply needs --sha256 <the hash of the report that was reviewed>');
  if (sha256 !== actual) throw new Error(`the report's sha256 is ${actual}, not the reviewed ${sha256}`);
  const dir = path.resolve(BEFORE_STATES_DIR);
  if (dir.startsWith('/data/scratch') || dir.startsWith(os.tmpdir()) || (process.env.JOB_SCRATCH && dir.startsWith(path.resolve(process.env.JOB_SCRATCH)))) {
    throw new Error(`${BEFORE_STATES_DIR} is in a scratch directory`);
  }

  const { todo, left } = chooseEntries(report, ids, flags);
  if (left.length) console.log(`named but not written: ${left.length}\n  ${left.join('\n  ')}`);
  if (!todo.length) { console.log('APPLY: nothing to write'); return; }

  const conflicts = conflictingOriginals(readAllBeforeStates(), todo);
  if (conflicts.length) {
    throw new Error(`${BEFORE_STATES_DIR} already holds a different original for ${conflicts.join(', ')}: this report was made after part of the repair. Nothing written.`);
  }
  const statesFile = beforeStatesFile(new Date(), actual);
  console.log(`before-states for this run: ${statesFile}\n  (copy it off the machine when the run ends; undo with --restore --before-states ${statesFile})`);
  const saved = new Set<string>();

  let changed = 0;
  const passed: string[] = [];
  for (const entry of todo) {
    await wait(700);
    const now = await editor.getPublicRecord(entry.id);
    if (!now) throw new Error(`${entry.id}: the public record is gone`);
    if (now.pids?.doi?.identifier !== entry.doi) throw new Error(`${entry.id}: carries ${now.pids?.doi?.identifier}, the report says ${entry.doi}`);
    const live = pick(now.metadata);
    if (isDeepStrictEqual(live, entry.after)) { console.log(`already right ${entry.id}`); continue; }
    if (!isDeepStrictEqual(live, entry.before)) { passed.push(`${entry.id}: changed on Zenodo since the report was made`); continue; }
    const note = await openEditNote(entry.id, entry.after);
    if (note) { passed.push(`${entry.id}: ${note}`); continue; }

    if (!saved.has(entry.id)) {
      appendBeforeState(statesFile, { id: entry.id, doi: entry.doi, saved_at: new Date().toISOString(), original: now });
      saved.add(entry.id);
    }
    await write(entry.id, now, entry.after!);
    changed += 1;
    console.log(`written and read back ${entry.id}`);
  }
  console.log(`APPLY: ${changed} written and read back; before-states ${statesFile}`);
  if (passed.length) console.log(`passed over, for a person to look at: ${passed.length}\n  ${passed.join('\n  ')}`);
}

/** The flags that name a class left out by rule. */
const CLASS_FLAGS: string[] = Object.values(RULED_OUT).map(c => c.flag);

async function main() {
  const args = process.argv.slice(2);
  const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  if (args.includes('--limit')) throw new Error('--limit is gone: name the records with --only <id> or --wave <file of ids> (v3#2273)');
  const named = (args.includes('--only') || args.includes('--wave')) ? namedIds(option('--only'), option('--wave')) : undefined;
  if (args.includes('--restore')) return restore(option('--before-states'), named);
  const file = option('--report');
  if (!file) throw new Error('--report <file.json> is required: the dry run writes it, --apply reads it');
  if (args.includes('--apply')) {
    if (!named) throw new Error('name the records: --only <id>[,<id>] or --wave <file of ids>. There is no bare --apply.');
    return applyReport(file, option('--sha256'), named, args.filter(a => CLASS_FLAGS.includes(a)));
  }
  if (named) throw new Error('--only and --wave choose what --apply writes; the dry run reports every record');

  const report = await makeReport(file);
  console.log(`DRY RUN: nothing was written to Zenodo. Report ${file} sha256 ${readReport(file).sha256}`);
  for (const line of summarise(report)) console.log(line);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error(`STOPPED: ${error.message}`); process.exit(1); });
}
