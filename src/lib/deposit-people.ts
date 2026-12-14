/**
 * Who `books.author` names, as a DOI record states it (v3#2181): the creators and
 * contributors Zenodo files, and the "by …" the description prints. Pure.
 *
 * The field is one free-text slot holding lists, roles, life dates, hedges and
 * placeholders. Where it does not say how to read it, it is left as written: a
 * name is turned round, or a bare comma read as "and", only on the evidence of our
 * own author records, passed in by the caller (`deposit-facts.ts`).
 *
 * PRIOR ART: scripts/lib/variant-shape.mjs — splits the string on its explicit
 * separators and reads the roles; used here. It keeps life dates and hedges, and
 * cannot see a bare comma between two people.
 */
import { classifyVariant, splitContributors } from '../../scripts/lib/variant-shape.mjs';
import { institutionalByline } from './corporate-bylines';
import { statedName } from './imprint-statement';

export interface Agent {
  person_or_org:
    | { name: string; type: 'personal'; family_name: string; given_name?: string }
    | { name: string; type: 'organizational' };
  role?: { id: string };
}

export interface AuthorRecords {
  /** The forms of the author's name our author record holds ("Libavius, Andreas"). */
  headings?: string[];
  /** Author record id by name, for the names in `namesToLookUp(author)` that have one. */
  known?: Record<string, string>;
}

const squash = (v?: string | null) => (v ?? '').replace(/\s+/g, ' ').trim();
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', apos: "'", quot: '"' };
/** German union catalogues write "Karl &lt;VI., Heiliges Römisches Reich, Kaiser&gt;": Karl VI. */
const readable = (v?: string | null) => squash(v)
  .replace(/&(lt|gt|amp|apos|quot);/g, (_, name: string) => ENTITIES[name])
  .replace(/<([IVX]+)\.,[^>]*>/g, '$1')
  .replace(/<((?:von|van|de) [^>,]*)>/g, '$1')
  .replace(/<([^>]*)>/g, '($1)');
export const foldName = (v: string) =>
  v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/* ── One name ── */

const DATE_WORDS = /\b(active|flourished|fl|born|died|approximately|circa|ca|century|cent|or|between|and|before|after|about|bce?|ce|ad|b|d|c|jh|sec)\b/gi;
/** "1493-1541", "ca. 1520-1590", "-1684", "1437?-1541", "active 16th century". */
const isDates = (part: string) =>
  /^\s*sec\. [IVX]+\b/.test(part) ||
  /\d/.test(part) && !/\p{L}/u.test(part.replace(/(\d)(st|nd|rd|th)\b/gi, '$1').replace(/\bv(\d)/g, '$1').replace(DATE_WORDS, ''));

function withoutDates(name: string): string {
  return name
    .split(',').filter(part => !isDates(part)).join(',')
    .replace(/\s+\d{3,4}\??\s*[-–—]\s*(\d{3,4}\??)?\s*$/, '');
}

/** "Folkes, Martin [Adressat]", "Anna Christiane [Gefeierte Pers.]": what the person was to the book. */
const QUALIFIER = /(?<=\S\s*)\s\[[^\]]*\]\s*$/;

/**
 * "Aristotle (pseudo)" and "Aristotle, pseudo" are the catalogue's way of writing
 * Pseudo-Aristotle: the hedge is part of the name, so it is put where it stays.
 *
 * A name stored "Family, Given" is turned round first: "Lull, Ramon (pseudo)" is
 * "Pseudo-Ramon Lull", one name, as "Ramon Lull (pseudo)" is and as "Pseudo-Thomas
 * Aquinas" already stands on the live records (v3#2273). Not "Pseudo-Lull, Ramon": split
 * into surname and given name, a citation that prints "Family, G." or "G. Family" gives
 * "Ramon Pseudo-Lull", a person by that surname; filed whole, the hedge cannot be cut off.
 */
const pseudonymous = (v: string) => v
  .replace(/^(.+?)\s*(?:\(\s*pseudo-?\s*\)|,\s*pseudo-?\s*$)/i, (_, name: string) => {
    const split = familyGiven(withoutDates(name.trim()));
    return `Pseudo-${split ? `${split[1]} ${split[0]}` : name.trim()}`;
  });

/**
 * A catalogue's name with its brackets, dates, glosses and hedges off. A gloss that says
 * the name is borrowed ("Anonymous (pseudo-Solomonic)") stays: it is what the reader needs.
 */
function bareName(raw: string): string {
  return withoutDates(pseudonymous(squash(raw)).replace(/\s*\(([^)]*)\)/g, (m, inner: string) => (/pseudo/i.test(inner) ? m : '')).replace(QUALIFIER, '').replace(/[[\]]/g, ''))
    .replace(/^(attributed to|attr(ib)?\.?( to)?|after)\s+/i, '')
    .replace(/[\s,]+(attributed|attr(ib)?\.)\s*$/i, '')
    .replace(/,\s*(saint|st\.?|sir)\s*$/i, '')
    .replace(/\?/g, '')
    .replace(/^[\s,;:]+|[\s,;:]+$/g, '');
}

/**
 * The catalogue doubts the name. A name that says "pseudo" says so itself, and keeps it
 * (`bareName`): "Pseudo-Aristotle", never "Aristotle".
 */
function isAttributed(raw: string): boolean {
  const undated = withoutDates(squash(raw).replace(/\(([^)]*)\)/g, (m, inner) => (isDates(inner) ? '' : m)));
  return !/pseudo/i.test(raw) && (/\battr(ib)?\.|\b(attributed|spurious|dubious|doubtful|supposed)\b/i.test(undated) || undated.includes('?'));
}

/** After the comma these are a title or a byname, not a given name: "Innocent III, Pope". */
const NOT_GIVEN = /^(of|the|pope|king|queen|emperor|empress|bishop|archbishop|abbot|cardinal|jr|sr|junior|senior)\b/i;

function familyGiven(v: string): [string, string] | null {
  const parts = v.split(',').map(squash).filter(Boolean);
  return parts.length === 2 && /\p{L}/u.test(parts[1]) && !NOT_GIVEN.test(parts[1]) ? [parts[0], parts[1]] : null;
}

/**
 * `name` as a person, split into surname and given name only on evidence: the name
 * stored as "Family, Given", or an author-record heading in that form that matches it.
 * Never on capitalisation alone (v3#2264): "Zhu Xi", "Murasaki Shikibu", "Swami
 * Vivekananda", "Kanze School" and "Not Known" all have the shape of "Max Weber", and a
 * deposit cannot be withdrawn. A name with no such evidence stays whole.
 */
export function person(name: string, headings: string[] = [], role?: string): Agent {
  const key = foldName(name);
  const own = familyGiven(name);
  // "Hermes, Trismegistus" beside a heading "Hermes Trismegistus" is a byname set off by a comma.
  const byname = own && headings.some(h => !withoutDates(h).includes(',') && foldName(bareName(h)) === key);
  const split = byname ? null : own
    ?? headings.map(h => familyGiven(bareName(h))).find(h => h && foldName(`${h[1]} ${h[0]}`) === key);
  const plain = byname ? own.join(' ') : name;
  return {
    person_or_org: split
      ? { name: split.join(', '), type: 'personal', family_name: split[0], given_name: split[1] }
      : { name: plain, type: 'personal', family_name: plain },
    ...(role && { role: { id: role } }),
  };
}

export const organisation = (name: string, role?: string): Agent => ({
  person_or_org: { name, type: 'organizational' },
  ...(role && { role: { id: role } }),
});

/** "Valentin Weigel", as prose prints it. */
function natural({ person_or_org: p }: Agent): string {
  return p.type === 'personal' && p.given_name ? `${p.given_name} ${p.family_name}` : p.name;
}

/** One entry per agent, whichever way round the name was written. */
export function once(agents: Agent[], seen = new Set<string>()): Agent[] {
  return agents.filter(agent => {
    const key = foldName(natural(agent));
    return !!key && !seen.has(key) && !!seen.add(key);
  });
}

/* ── The whole field ── */

const PLACEHOLDER = /^(anonymous|anon\.?|various\b.*)$/i;
/** "(German trans.)" names a language, not a translator. */
const LANGUAGE = /^(latin|greek|german|french|italian|spanish|dutch|english|arabic|hebrew|persian|sanskrit|chinese|russian|tibetan|syriac|welsh)$/i;

interface Named { raw: string; name: string; role: string | null }

/** "A, B, C, et al." is a list: there the commas stand between people. */
function listed(author: string): { text: string; others: boolean } {
  const text = author.replace(/,?\s*\b(et al\.?|and others)$/i, '');
  const others = text !== author;
  return { others, text: others && author.split(',').length > 2 ? text.replace(/,/g, ';') : text };
}

function fragments(author: string): Named[] {
  return (splitContributors(listed(author).text) as { name: string; role: string | null }[])
    .map(p => ({ raw: p.name, name: bareName(p.name), role: p.role ?? (QUALIFIER.test(p.name) ? 'ctb' : null) }))
    .filter(p => statedName(p.name) && !PLACEHOLDER.test(p.name) && !(p.role && LANGUAGE.test(p.name)));
}

/**
 * "Karl Marx, Friedrich Engels" is two people; "Agrippa von Nettesheim, Heinrich
 * Cornelius" is one. Both sides have two words, so only the author records can tell.
 */
function commaParts(name: string): string[] {
  const parts = name.split(',').map(squash);
  return parts.length > 1 && parts.every(p => /\S\s+\S/.test(p)) ? parts : [];
}

/** The names whose author records decide whether a bare comma separates people. */
export const namesToLookUp = (author?: string | null): string[] =>
  [...new Set(fragments(readable(author)).flatMap(p => commaParts(p.name)))];

function separated(p: Named, known: Record<string, string>): Named[] {
  const parts = commaParts(p.name);
  const ids = parts.map(part => (Object.hasOwn(known, part) ? known[part] : undefined));
  return parts.length && ids.every(Boolean) && new Set(ids).size === parts.length
    ? parts.map(name => ({ ...p, name }))
    : [p];
}

const series = (names: string[], others = false) => {
  const all = others ? [...names, 'others'] : names;
  return all.length < 2 ? all.join('') : `${all.slice(0, -1).join(', ')} and ${all[all.length - 1]}`;
};

const ROLE_NAMES: Record<string, string> = {
  trl: 'translator', edt: 'editor', cmm: 'commentator', ill: 'illustrator', prt: 'printer', pbl: 'publisher',
};

export interface AuthorStatement {
  creators: Agent[];
  contributors: Agent[];
  /** As it reads after the title: " by John Dee"; empty where the catalogue names nobody. */
  byline: string;
}

/**
 * Writers are the creators. An editor or translator of the original stands as a
 * contributor, and as the creator only where the catalogue names nobody else. A book
 * with no named author is filed under "Anonymous", because Zenodo refuses a record
 * with no creator, and its description says "by" nobody.
 */
export function authorStatement(rawAuthor?: string | null, { headings = [], known = {} }: AuthorRecords = {}): AuthorStatement {
  const author = readable(rawAuthor);
  const nobody = { creators: [person('Anonymous')], contributors: [], byline: '' };
  const institution = institutionalByline(author);
  const shape = classifyVariant(author);
  if (institution?.role === 'corporate-author' || (!institution && shape.shape === 'institutional')) {
    return { creators: [organisation(author)], contributors: [], byline: ` by ${author}` };
  }
  if (institution) return nobody;

  // One person written in two scripts ("Zhang, Jiebin, 1563-1640; 張介賓, 1563-1640").
  const single = shape.shape === 'script_pair' ? author.split(';')[0] : author;
  const { others: andOthers } = listed(single);
  const named = fragments(single).flatMap(p => separated(p, known));
  const agents = named.map(p => ({
    ...p,
    attributed: isAttributed(p.raw),
    agent: person(p.name, headings, p.role && p.role !== 'aut' ? (p.role === 'edt' ? 'editor' : 'other') : undefined),
  }));
  const writers = agents.filter(p => !p.agent.role);
  const others = agents.filter(p => p.agent.role);

  // A role the catalogue does not name in words we know is filed, not printed.
  const inRoles = others.filter(p => ROLE_NAMES[p.role ?? '']).map(p => `${ROLE_NAMES[p.role ?? '']}: ${natural(p.agent)}`).join('; ');
  if (writers.length) {
    const doubted = writers.filter(p => p.attributed).length;
    const all = doubted === writers.length;
    const names = [...new Set(writers.map(p => `${natural(p.agent)}${p.attributed && !all ? ' (attributed)' : ''}`))];
    return {
      creators: once(writers.map(p => p.agent)),
      contributors: others.map(p => p.agent),
      byline: `${all ? ', attributed to' : ' by'} ${series(names, andOthers)}${inRoles && ` (${inRoles})`}`,
    };
  }
  if (others.length) {
    return {
      creators: once(others.map(p => p.agent)),
      contributors: [],
      byline: others.every(p => p.role === 'edt')
        ? `, edited by ${series(others.map(p => natural(p.agent)), andOthers)}`
        : inRoles && ` (${inRoles})`,
    };
  }
  return /\bvarious\b/i.test(author)
    ? { creators: [person('Various authors')], contributors: [], byline: ' by various authors' }
    : nobody;
}

/**
 * The author as a reference list files them, "Comenius, Jan Amos", with the surname
 * alone for an author-date parenthesis. Null where the field is not one plainly named
 * writer (attributed, several, with roles) or nothing shows how to turn the name round:
 * the caller then prints it as written. The same reading as the deposit's. Without our
 * author records (`records`), only a name stored as "Family, Given" can be turned round.
 */
export function referenceName(rawAuthor?: string | null, records: AuthorRecords = {}): { inverted: string; family: string } | null {
  const { creators, contributors, byline } = authorStatement(rawAuthor, records);
  if (creators.length !== 1 || contributors.length) return null;
  const p = creators[0].person_or_org;
  if (p.type !== 'personal' || !p.given_name) return null;
  if (byline !== ` by ${p.given_name} ${p.family_name}`) return null;
  return { inverted: `${p.family_name}, ${p.given_name}`, family: p.family_name };
}
