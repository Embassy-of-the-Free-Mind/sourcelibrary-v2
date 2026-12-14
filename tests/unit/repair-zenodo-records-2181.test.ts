import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  appendBeforeState, asDeposited, noteRevision, beforeStatesFile, chooseEntries, conflictingOriginals, creatorsMissing, differences, editedBody, holdReason,
  imprintChange, isModelOrUs, keepPartnerCredits, liveImprint, missingCreatorCheck, namedIds, pick, readAllBeforeStates,
  readBeforeStates, readReport, repairEntry, ruledOut, summarise, withLiveImprint, type Report, type ReportEntry,
} from '../../scripts/maintenance/repair-zenodo-records-2181';
import type { TranslationEdition } from '@/lib/types';
import { englishPlace, imprintStatement } from '@/lib/imprint-statement';
import type { Book } from '@/lib/types';
import type { InvenioRecord } from '@/lib/zenodo-edit';

/**
 * The repair edits live DOI records (v3#2181), and a PUT drops whatever its body leaves
 * out. Shape copied from a live record read on 2026-12-11.
 */
const record = (): InvenioRecord => ({
  id: '21460051',
  access: { record: 'public', files: 'public', embargo: { active: false, reason: null } },
  files: { enabled: true, order: [], entries: { 'atalanta.pdf': { checksum: 'md5:aa', size: 10 } } },
  media_files: { enabled: true },
  pids: { doi: { identifier: '10.5281/zenodo.21460051', provider: 'datacite', client: 'datacite' }, oai: { identifier: 'oai:zenodo.org:21460051', provider: 'oai' } },
  custom_fields: {},
  metadata: {
    resource_type: { id: 'publication-book', title: { en: 'Book' } },
    creators: [
      { person_or_org: { type: 'personal', name: 'Maier, Michael', family_name: 'Maier', given_name: 'Michael' } },
      { person_or_org: { type: 'organizational', name: 'Google Gemini (AI)' }, role: { id: 'other', title: { en: 'Other' } } },
    ],
    title: 'English Translation of Atalanta Fleeing',
    publisher: 'Source Library',
    publication_date: '2026-07-20',
    version: '1.0.0',
    languages: [{ id: 'eng', title: { en: 'English' } }],
    rights: [{ id: 'cc-by-sa-4.0', title: { en: 'CC BY-SA' }, props: { url: 'https://creativecommons.org/' } }],
    related_identifiers: [{ identifier: 'https://sourcelibrary.org/book/atalanta', scheme: 'url', relation_type: { id: 'issupplementedby', title: { en: 'Is supplemented by' } } }],
    description: '<p>old</p>',
  },
} as unknown as InvenioRecord);

const WANTED = {
  title: 'Atalanta Fleeing',
  additional_titles: [{ title: 'Atalanta fugiens', type: { id: 'alternative-title' }, lang: { id: 'lat' } }],
  creators: [{ person_or_org: { type: 'personal', name: 'Maier, Michael', family_name: 'Maier', given_name: 'Michael' } }],
  contributors: [{ person_or_org: { type: 'organizational', name: 'Source Library' }, role: { id: 'other' } }],
  description: '<p>new</p>',
  // The builder also returns these; the repair must not send them.
  rights: [{ id: 'cc-by-nc-sa-4.0' }],
  publication_date: '2026-12-11',
};

/** What Zenodo would serve once the body is published. */
const published = (): InvenioRecord => {
  const before = record();
  const body = editedBody(before, WANTED);
  return { ...before, ...body, files: before.files };
};

describe('repairing a published record', () => {
  it('sends the whole record back with only the approved details replaced', () => {
    const { metadata, pids, access, files } = editedBody(record(), WANTED);
    expect(metadata).toEqual({
      ...pick(WANTED),
      resource_type: { id: 'publication-book' },
      publisher: 'Source Library',
      publication_date: '2026-07-20',
      version: '1.0.0',
      languages: [{ id: 'eng' }],
      rights: [{ id: 'cc-by-sa-4.0' }],
      related_identifiers: [{ identifier: 'https://sourcelibrary.org/book/atalanta', scheme: 'url', relation_type: { id: 'issupplementedby' } }],
    });
    expect(pids).toEqual(record().pids);
    expect(access).toEqual(record().access);
    expect(files).toEqual({ enabled: true, order: [] });
  });

  it('passes a record that reads back as written', () => {
    expect(differences(record(), published(), WANTED)).toEqual([]);
    expect(differences(record(), record(), WANTED)).toContain('creators is not as written');
  });

  it.each([
    ['a file', (r: InvenioRecord) => { r.files.entries!['atalanta.pdf'].checksum = 'md5:bb'; }, 'files changed'],
    ['the licence', (r: InvenioRecord) => { r.metadata.rights = [{ id: 'cc-by-4.0' }]; }, 'metadata changed'],
    ['a dropped detail', (r: InvenioRecord) => { delete r.metadata.version; }, 'metadata changed'],
    ['the DOI', (r: InvenioRecord) => { r.pids.doi.identifier = '10.5281/zenodo.1'; }, 'doi changed'],
    ['the access', (r: InvenioRecord) => { r.access.files = 'restricted'; }, 'access changed'],
  ])('reports %s that moved', (_what, move, problem) => {
    const after = structuredClone(published());
    move(after);
    expect(differences(record(), after, WANTED)).toEqual([problem]);
  });

  it('restoring the saved details gives the record it started as', () => {
    const back = { ...published(), ...editedBody(published(), pick(record().metadata)), files: record().files };
    expect(differences(record(), back, pick(record().metadata))).toEqual([]);
  });
});

const book = (fields: Record<string, unknown>) => ({ id: 'b1', title: 'T', language: 'Latin', visible: true, ...fields }) as unknown as Book;

describe('records held by rule, not by list', () => {
  it.each([
    [{ visible: false, hidden_reason: 'rights_review_4809' }, 'hidden for rights'],
    [{ language: 'English' }, 'printed in English'],
    [{ language: 'English, Latin' }, 'printed in English'],
    // Pseudo-Agrippa 1559: London in one field, Marburg in another, no printer to choose.
    [{ publication_place: 'London', place_of_publication: 'Marburg', published: '1559' }, 'imprint unproven: two cities, no printer'],
    // Cambridge MS Ii.3.17: the library's city stored as a place of printing.
    [{ place_of_publication: 'Cambridge', published: '1400' }, 'imprint unproven: a place of printing on a work dated before printing'],
  ])('%j is held: %s', (fields, reason) => {
    expect(holdReason(book(fields))).toBe(reason);
  });

  it.each([
    [{ visible: false, hidden_reason: 'duplicate' }],
    [{ language: 'Middle English' }],
    [{ publication_place: 'Kassel', place_of_publication: 'Frankfurt', publisher: 'Wilhelm Wessel', published: '1614' }],
    [{ publication_place: 'Basel', published: '1589' }],
    // Olaus Magnus 1555: one city in two spellings.
    [{ publication_place: 'Roma', place_of_publication: 'Rome', printer: 'Nelle case di Santa Brigida', published: '1555' }],
  ])('%j is not held', fields => {
    expect(holdReason(book(fields))).toBeNull();
  });
});

// The Drebbel, zenodo.18053504, as it reads live.
const DREBBEL_LIVE = '<ul>\n<li>Title: Tractatus duo</li>\n<li>Place: Frankfurt am Main</li>\n<li>Publisher: William Fitzer / Kaspar Rötel</li>\n<li>USTC: 2020434</li>\n</ul>';

describe('a city change nobody has read on a title page keeps the live imprint', () => {
  const drebbel = book({ publication_place: 'Frankfurt am Main', place_of_publication: 'Geneva', publisher: 'Jean de Tournes', published: '1628', ustc_id: 2020434 });

  it('reads the live imprint', () => {
    expect(liveImprint(DREBBEL_LIVE)).toEqual({ place: 'Frankfurt am Main', publisher: 'William Fitzer / Kaspar Rötel', ustc: '2020434' });
    expect(liveImprint('<p>no list</p>')).toEqual({ place: undefined, publisher: undefined, ustc: undefined });
  });

  it('names what would move, and builds from the live imprint instead', () => {
    expect(imprintChange(drebbel, DREBBEL_LIVE)).toBe('place Frankfurt am Main → Geneva; printer William Fitzer / Kaspar Rötel → Jean de Tournes');
    const kept = withLiveImprint(drebbel, DREBBEL_LIVE);
    expect(imprintStatement(kept).imprint).toBe('Frankfurt am Main: William Fitzer / Kaspar Rötel, 1628');
    expect(imprintChange(kept, DREBBEL_LIVE)).toBeNull();
  });

  it.each([
    ['the same city written longer', '<li>Place: Frankfurt</li>', { publication_place: 'Frankfurt am Main' }],
    ['the printer without its place', '<li>Place: Venice</li><li>Publisher: Venice : Lucas Dominici</li>', { publication_place: 'Venice', publisher: 'Venice : Lucas Dominici' }],
    ['a placeholder left out', '<li>Place: n.p.</li><li>Publisher: [S.l. : s.n.]</li>', {}],
    ['an unchecked USTC number left out', '<li>Place: Rome</li><li>USTC: 992049</li>', { publication_place: 'Rome', ustc_id: 992049 }],
  ])('is not a change: %s', (_what, live, fields) => {
    expect(imprintChange(book({ published: '1600', ...fields }), live)).toBeNull();
  });

  it('a change backed by a title-page reading goes through (Codex Vaticanus, zenodo.21472707)', () => {
    const live = '<li>Published: 1859</li><li>Publisher: Department of Overseas Trade</li>';
    const fields = { place_of_publication: 'London', publisher: 'Williams & Norgate and D. Nutt', published: '1859' };
    expect(imprintChange(book(fields), live)).toBe('printer Department of Overseas Trade → Williams & Norgate and D. Nutt');
    expect(imprintChange(book({ ...fields, field_provenance: { publisher: { source: 'title-page-read', page: 7 } } }), live)).toBeNull();
  });

  it('a different USTC number is a change', () => {
    const checked = book({ publication_place: 'Rome', published: '1486', ustc_id: 1, edition_external_ids: { ustc: 1, ustc_scope: 'edition' } });
    expect(imprintChange(checked, '<li>Place: Rome</li><li>USTC: 992049</li>')).toBe('USTC 992049 → 1');
  });

  it('lets an unchanged imprint through, and one the live record never stated', () => {
    const pico = book({ publication_place: 'Rome', publisher: 'Eucharius Silber', published: '1486' });
    expect(imprintChange(pico, '<li>Place: Rome</li><li>Publisher: Eucharius Silber</li>')).toBeNull();
    expect(imprintChange(pico, '<p>English translation of …</p>')).toBeNull();
  });
});

describe('a partner credited as creator keeps that credit', () => {
  const AWT = { person_or_org: { type: 'personal', name: 'Ancient Wisdom Trust', family_name: 'Ancient Wisdom Trust' } };
  const live = { creators: [
    { person_or_org: { type: 'personal', name: 'Source Library (AI)', family_name: 'Source Library (AI)' } },
    AWT,
    { person_or_org: { type: 'personal', name: 'Google Gemini (AI)', family_name: 'Google Gemini (AI)' } },
  ] };
  const built = {
    creators: [{ person_or_org: { type: 'personal', name: 'Drebbel, Cornelius', family_name: 'Drebbel', given_name: 'Cornelius' } }],
    contributors: [
      { person_or_org: { type: 'organizational', name: 'Source Library' }, role: { id: 'other' } },
      { person_or_org: { type: 'personal', name: 'Ancient Wisdom Trust' }, role: { id: 'editor' } },
    ],
  };

  it('keeps the live entry exactly, and does not also list it as a contributor', () => {
    const { wanted, kept } = keepPartnerCredits(live, built);
    expect(kept).toEqual(['Ancient Wisdom Trust']);
    expect(wanted.creators).toEqual([built.creators[0], AWT]);
    expect(wanted.contributors).toEqual([built.contributors[0]]);
  });

  it('keeps a partner the builder does not list at all, and keeps no model and not Source Library', () => {
    const { wanted, kept, missing } = keepPartnerCredits(live, { ...built, contributors: [built.contributors[0]] });
    expect(kept).toEqual(['Ancient Wisdom Trust']);
    expect(wanted.creators).toEqual([built.creators[0], AWT]);
    expect(missing).toEqual([]);
  });
});

describe('partner credits keep their role and position (v3#2264 D)', () => {
  const person = (name: string, role?: string) => ({ person_or_org: { type: 'personal', name }, ...(role && { role: { id: role, title: { en: 'Other' } } }) });
  const fludd = { person_or_org: { type: 'personal', name: 'Fludd, Robert', family_name: 'Fludd', given_name: 'Robert' } };

  it('20488476 shape: the Embassy keeps its role, after Fludd, and leaves the contributors', () => {
    const live = { creators: [person('Fludd, Robert'), person('Source Library (Translator)', 'other'), person('Embassy of the Free Mind', 'other'), person('Google Gemini (AI)', 'other')] };
    const built = { creators: [fludd], contributors: [person('Source Library', 'other'), person('Embassy of the Free Mind', 'sponsor')] };
    const { wanted, kept, missing } = keepPartnerCredits(live, built, 'Robert Fludd');
    expect(kept).toEqual(['Embassy of the Free Mind']);
    expect(wanted.creators).toEqual([fludd, { person_or_org: { type: 'personal', name: 'Embassy of the Free Mind' }, role: { id: 'other' } }]);
    expect(wanted.contributors).toEqual([{ person_or_org: { type: 'personal', name: 'Source Library' }, role: { id: 'other', title: { en: 'Other' } } }]);
    expect(missing).toEqual([]);
  });

  it('a partner standing before the author on the live record is not put behind a second new author split around it', () => {
    const live = { creators: [person('Source Library (AI)'), person('Ancient Wisdom Trust'), person('Google Gemini (AI)')] };
    const a = person('Kramer, Heinrich'), b = person('Sprenger, Jacob');
    expect(keepPartnerCredits(live, { creators: [a, b], contributors: [] }).wanted.creators).toEqual([a, b, person('Ancient Wisdom Trust')]);
  });

  it('an author replaced from our record is not a partner, and is reported missing (21472238 shape)', () => {
    const live = { creators: [person('scribes, Unknown Aztec'), person('Source Library (Translator)', 'other'), person('Google Gemini (AI)', 'other')] };
    const built = { creators: [person('Anonimo Fiorentino')], contributors: [person('Source Library', 'other'), person('Frey, Karl', 'editor')] };
    const { wanted, kept, missing } = keepPartnerCredits(live, built, 'Unknown Aztec scribes');
    expect(kept).toEqual([]);
    expect(wanted.creators).toEqual([person('Anonimo Fiorentino')]);
    expect(missing).toEqual(['scribes, Unknown Aztec']);
  });

  it('an author placeholder and a spelling are not missing', () => {
    const live = { creators: [person('Various'), person('Gödelmann, Johann Georg')] };
    const built = { creators: [person('Various authors'), person('Godelmann, Johann Georg')], contributors: [] };
    expect(creatorsMissing(live, keepPartnerCredits(live, built, 'Various; Godelmann').wanted)).toEqual([]);
  });
});

describe('the BPH catalogue\'s Dutch city names (v3#2264 D)', () => {
  it('print in English, and the live record\'s Dutch form is not an imprint change', () => {
    const boehme = { language: 'German', published: '1780', place_published: 'Berlijn|Leipzig', publisher: 'Ringmacher, Christian Ulrich' } as unknown as Book;
    expect(imprintStatement(boehme).imprint).toBe('Berlin and Leipzig: Ringmacher, Christian Ulrich, 1780');
    expect(imprintChange(boehme, '<ul><li>Place: Berlijn|Leipzig</li><li>Publisher: Ringmacher, Christian Ulrich</li></ul>')).toBeNull();
  });
  it('leaves Latin and other title-page forms alone', () => {
    expect(englishPlace('Francofurti')).toBe('Francofurti');
    expect(englishPlace('Lugduni Batavorum')).toBe('Lugduni Batavorum');
    expect(englishPlace('Londen|Cambridge')).toBe('London|Cambridge');
    expect(englishPlace('Berlijn en Goettingen')).toBe('Berlin and Goettingen');
  });
});

describe('the reviewed report and the before-state file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-2181-'));

  it('hashes the report bytes that were reviewed', () => {
    const file = path.join(dir, 'r.json');
    const text = '{"made_at":"x","entries":[]}\n';
    fs.writeFileSync(file, text);
    expect(readReport(file).sha256).toBe(createHash('sha256').update(text).digest('hex'));
    fs.appendFileSync(file, ' ');
    expect(readReport(file).sha256).not.toBe(createHash('sha256').update(text).digest('hex'));
  });

  it('keeps the first original per record, appends, and refuses a report made after part of the repair', () => {
    const file = path.join(dir, 'before.jsonl');
    const original = record();
    appendBeforeState(file, { id: '21460051', saved_at: 't1', original });
    // A second save of the same record (e.g. after our edit) never replaces the original.
    appendBeforeState(file, { id: '21460051', saved_at: 't2', original: published() });
    const states = readBeforeStates(file);
    expect(states.get('21460051')!.saved_at).toBe('t1');
    expect(fs.readFileSync(file, 'utf8').trim().split('\n')).toHaveLength(2);

    expect(conflictingOriginals(states, [{ id: '21460051', book: 'b', doi: 'd', before: pick(original.metadata), after: WANTED }])).toEqual([]);
    expect(conflictingOriginals(states, [{ id: '21460051', book: 'b', doi: 'd', before: pick(published().metadata), after: WANTED }])).toEqual(['21460051']);
    expect(conflictingOriginals(states, [{ id: '21460051', book: 'b', doi: 'd', held: 'printed in English' }])).toEqual([]);
  });
});

describe('creatorsMissing reads the live records\' split name strings (v3#2264 D)', () => {
  const people = (...names: string[]) => names.map(name => ({ person_or_org: { name } }));
  it.each([
    ['(1463-1494), Pico della Mirandola, Giovanni', ['Pico della Mirandola, Giovanni']],
    ['Sprenger, Heinrich Kramer & Jacob', ['Heinrich Kramer', 'Jacob Sprenger']],
    ['Cornarius, trans. Janus', ['Artemidorus Daldianus', 'Janus Cornarius']],
    ['Zavattari, Attributed to Francesco', ['Francesco Zavattari']],
    ['al-Majriti (attrib.)', ['al-Majriti']],
  ])('%s is accounted for', (live, sent) => {
    expect(creatorsMissing({ creators: people(live) }, { creators: people(...sent) })).toEqual([]);
  });
  it.each([
    ['scribes, Unknown Aztec', ['Anonimo Fiorentino']],
    ['etc.), Various (Sendivogius, Philalethes,', ['Various authors']],
    ['Ancient Wisdom Trust', ['Drebbel, Cornelius']],
  ])('%s is missing', (live, sent) => {
    expect(creatorsMissing({ creators: people(live) }, { creators: people(...sent) })).toEqual([live]);
  });
});

// ─── The third read's conditions (v3#2273) ──────────────────────────────────────

const entry = (id: string, extra: Partial<ReportEntry> = {}): ReportEntry =>
  ({ id, book: `b${id}`, doi: `10.5281/zenodo.${id}`, before: { title: 'old' }, after: { title: 'new' }, ...extra });

describe('a run names its records: no bare --apply, no --limit (v3#2273)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-2273-'));

  it('refuses to choose when nothing is named', () => {
    expect(() => namedIds(undefined, undefined)).toThrow(/no bare --apply/);
    expect(() => namedIds('', undefined)).toThrow(/no bare --apply/);
    expect(() => namedIds('1', path.join(dir, 'x'))).toThrow(/not both/);
    expect(() => namedIds('21460068,limit', undefined)).toThrow(/not Zenodo record ids/);
  });

  it('reads --only and a wave file of ids, comments and blank lines skipped', () => {
    expect(namedIds('21460068', undefined)).toEqual(['21460068']);
    const wave = path.join(dir, 'wave1.txt');
    fs.writeFileSync(wave, '# wave 1\n21460068\n\n21460051  # Atalanta\n21460068\n');
    expect(namedIds(undefined, wave)).toEqual(['21460068', '21460051']);
  });

  it('writes only what was named, and says why each other named record is not written', () => {
    const report: Report = { made_at: 't', entries: [entry('1'), entry('2'), entry('3', { held: 'printed in English' }), entry('4', { ustc_dropped: '2020434' })] };
    const { todo, left } = chooseEntries(report, ['2', '3', '4']);
    expect(todo.map(e => e.id)).toEqual(['2']);
    expect(left).toEqual(['3: held, printed in English', '4: left out by rule (would lose a USTC number; --with-ustc-dropped names it)']);
    expect(() => chooseEntries(report, ['9'])).toThrow(/not in the report: 9/);
  });
});

describe('three classes are left out by rule unless a flag names the class (v3#2273)', () => {
  // 18053504 as the dry run builds it: a partner kept, a USTC number lost, a live imprint kept.
  const drebbel = entry('18053504', { credits_kept: ['Ancient Wisdom Trust'], ustc_dropped: '2020434', imprint_kept: 'place Frankfurt am Main → Geneva' });

  it('names every class the record falls in', () => {
    expect(ruledOut(drebbel)).toEqual(['partner credit kept as creator', 'would lose a USTC number', 'keeps a live imprint']);
    expect(ruledOut(entry('21460068'))).toEqual([]);
  });

  it('a flag releases its own class and no other', () => {
    expect(ruledOut(drebbel, ['--with-ustc-dropped'])).toEqual(['partner credit kept as creator', 'keeps a live imprint']);
    expect(ruledOut(drebbel, ['--with-partner-credit', '--with-ustc-dropped', '--with-live-imprint'])).toEqual([]);
  });

  it('the report lists each class with its records', () => {
    const lines = summarise({ made_at: 't', entries: [drebbel, entry('21460068')] }).join('\n');
    expect(lines).toContain('left out by rule, partner credit kept as creator (unless --with-partner-credit): 1\n  18053504 [Ancient Wisdom Trust]');
    expect(lines).toContain('left out by rule, would lose a USTC number (unless --with-ustc-dropped): 1\n  18053504 [2020434]');
    expect(lines).toContain('left out by rule, keeps a live imprint (unless --with-live-imprint): 1\n  18053504 [place Frankfurt am Main → Geneva]');
    expect(lines).toContain('would change and fall in no class left out by rule: 1');
  });
});

describe('the missing-creator check counts held records too, so it can fire (v3#2273)', () => {
  const people = (...names: string[]) => names.map(name => ({ person_or_org: { name } }));
  const aztec = entry('21472238', {
    held: 'a live creator would be dropped: scribes, Unknown Aztec', creators_missing: ['scribes, Unknown Aztec'],
    before: { creators: people('scribes, Unknown Aztec') }, after: { creators: people('Anonimo Fiorentino') },
  });
  const fine = entry('21460068', { before: { creators: people('Copernicus, Nicolaus', 'Google Gemini (AI)') }, after: { creators: people('Copernicus, Nicolaus') } });

  it('counts a held record as held for it', () => {
    expect(missingCreatorCheck([aztec, fine])).toEqual({ held: ['21472238 [scribes, Unknown Aztec]'], unheld: [] });
  });

  it('fires on a record that would drop a person and is not held', () => {
    const slipped = { ...aztec, held: undefined, creators_missing: undefined };
    expect(missingCreatorCheck([slipped, fine])).toEqual({ held: [], unheld: ['21472238 [scribes, Unknown Aztec]'] });
    expect(summarise({ made_at: 't', entries: [slipped] })[0]).toBe(
      'CHECK live creators (not models) missing from the after-state, over every entry: held for it 0; NOT held but missing 1 (must be 0)');
  });
});

describe('model credits are matched exactly, not by a word in the name (v3#2273)', () => {
  it.each(['Google Gemini (AI)', 'Source Library (Translator)', 'Source Library (AI)', 'Source Library', 'manual (AI)', ' google  gemini (ai) '])('%s is a model or us', name => {
    expect(isModelOrUs(name)).toBe(true);
  });
  it.each(['Ficino, Marsilio (translator)', '(translator), Johannes Trithemius | Gabriel de Collange', 'Claude, Jean', 'Gemini, Paolo', 'Gptson, Ann', 'Claude 3 Opus (AI)'])('%s is a person (or an unknown credit) the check must see', name => {
    expect(isModelOrUs(name)).toBe(false);
  });
  it('a person whose name holds "claude" is reported missing, not dropped silently', () => {
    const live = { creators: [{ person_or_org: { name: 'Claude, Jean' } }, { person_or_org: { name: 'Google Gemini (AI)' } }] };
    expect(creatorsMissing(live, { creators: [{ person_or_org: { name: 'Copernicus, Nicolaus' } }] })).toEqual(['Claude, Jean']);
  });
});

describe('the method sentence is read off the deposit\'s pages, as the mint reads it (v3#2273)', () => {
  const live = (): InvenioRecord => ({
    ...record(),
    metadata: { ...record().metadata, description: '<p>English translation of <em>Atalanta fugiens</em></p><ul><li>Author: Michael Maier</li></ul>' },
  } as InvenioRecord);
  const maier = book({ title: 'Atalanta fugiens', display_title: 'Atalanta Fleeing', author: 'Maier, Michael', published: '1618', slug: 'atalanta' });
  const edition = { id: 'e1', version: '1.0.0', doi: '10.5281/zenodo.21460051', license: 'CC-BY-SA-4.0', page_ids: ['p1', 'p2', 'p3'], contributors: [{ name: 'Gemini', type: 'ai', model: 'gemini-2.0-flash' }] } as unknown as TranslationEdition;
  const page = (model: string, ocr = 'gemini-2.5-flash') => ({ translation: { data: 'Text.', model }, ocr: { model: ocr } });
  const sentence = (description: unknown) => String(description).match(/<p>Source Library transcribed[^]*?<\/p>/)?.[0] ?? '';

  it('names the models on the pages now, not the edition row', () => {
    const e = repairEntry({ book: maier, edition, authors: {}, pages: [page('gemini-3-flash-preview'), page('gemini-3-flash-preview')], before: live() });
    expect(e.page_facts).toEqual({ edition: ['gemini-2.0-flash'], pages: ['gemini-3-flash-preview'], unrecorded: 0, by_person: 0, changed_since_deposit: 0, restored_from_revisions: 0 });
    expect(sentence(e.after!.description)).toContain('with language models (for the English text: gemini-3-flash-preview)');
  });

  it('says so where a person made pages, and where a page names no model', () => {
    const e = repairEntry({ book: maier, edition, authors: {}, pages: [page('gemini-3-flash-preview'), page('human'), { translation: { data: 'Text.' }, ocr: {} }], before: live() });
    expect(e.page_facts).toMatchObject({ by_person: 1, unrecorded: 1 });
    expect(sentence(e.after!.description)).toContain('1 page was transcribed or translated by a person, or taken from a published text.');
    expect(sentence(e.after!.description)).toContain('1 page carries no record of the model');
  });

  const frozen = { ...edition, created_at: new Date('2026-07-20T17:25:55Z') } as TranslationEdition;
  const old = { translation: { data: 'Text.', model: 'gemini-3-flash-preview', updated_at: new Date('2026-02-15T15:20:22Z') }, ocr: { model: 'gemini-2.5-flash' } };
  const redone = { translation: { data: 'Text.', model: 'gemini-3.8-flash-low', updated_at: new Date('2026-11-04T10:45:42Z') }, ocr: { model: 'gemini-2.5-flash' } };

  it('names the model a re-translated page had when the edition froze, read from its revision (21460068)', () => {
    const e = repairEntry({ book: maier, edition: frozen, authors: {}, pages: [old, { ...redone, at_deposit: { translation: 'gemini-3-flash-preview' } }] as never, before: live() });
    expect(e.page_facts).toMatchObject({ pages: ['gemini-3-flash-preview'], unrecorded: 0, changed_since_deposit: 1, restored_from_revisions: 1 });
    expect(sentence(e.after!.description)).toContain('(for the English text: gemini-3-flash-preview)');
    expect(sentence(e.after!.description)).not.toContain('gemini-3.8-flash-low');
  });

  it('a page written again with no revision row is no model on record, never its model now', () => {
    const e = repairEntry({ book: maier, edition: frozen, authors: {}, pages: [old, old, redone] as never, before: live() });
    expect(e.page_facts).toMatchObject({ pages: ['gemini-3-flash-preview'], unrecorded: 1, changed_since_deposit: 1, restored_from_revisions: 0 });
    expect(sentence(e.after!.description)).not.toContain('gemini-3.8-flash-low');
    expect(sentence(e.after!.description)).toContain('1 page carries no record of the model');
  });

  it('a revision found with no model counts as no model on record, even where updated_at is old', () => {
    const e = repairEntry({ book: maier, edition: frozen, authors: {}, pages: [old, { ...old, at_deposit: { translation: null } }] as never, before: live() });
    expect(e.page_facts).toMatchObject({ unrecorded: 1, changed_since_deposit: 1, restored_from_revisions: 0 });
  });

  it('a later updated_at explained by a notes-layer re-parse keeps the model (19055951)', () => {
    const p: Record<string, unknown> = { ...redone, translation: { ...redone.translation, model: 'gemini-3-flash-preview' } };
    noteRevision(p as never, { field: 'translation.text', source: 'notes-layer-backfill-5942' });
    const d = asDeposited(frozen, p as never, false);
    expect(d).toMatchObject({ changed: false, restored: false });
    expect(d.page.translation?.model).toBe('gemini-3-flash-preview');
  });

  it('a refused write is the candidate, not the prior: it never names the model at the deposit', () => {
    const p: Record<string, unknown> = { ...old };
    noteRevision(p as never, { field: 'translation', source: 'health-gate-refused', model: 'gemini-3.8-flash-low' });
    noteRevision(p as never, { field: 'translation', source: 'ai', model: 'gemini-3-flash-preview', prior_state: 'object' });
    noteRevision(p as never, { field: 'translation', source: 'ai', model: 'gemini-2.0-flash' });
    expect(p.at_deposit).toEqual({ translation: 'gemini-3-flash-preview' });
  });

  it('a transcription redone since counts only for an English book, where the sentence names it', () => {
    const p = { ...old, ocr: { model: 'gemini-3.8-flash-low', updated_at: new Date('2026-10-28T03:00:34Z') }, at_deposit: { ocr: 'gemini-3-flash-preview' } };
    expect(asDeposited(frozen, p as never, false).changed).toBe(false);
    const en = asDeposited(frozen, p as never, true);
    expect(en).toMatchObject({ changed: true, restored: true });
    expect(en.page.ocr?.model).toBe('gemini-3-flash-preview');
  });

  it('does not say "with language models" where no page names one', () => {
    const e = repairEntry({ book: maier, edition, authors: {}, pages: [page('human', 'human')], before: live() });
    expect(sentence(e.after!.description)).not.toContain('with language models');
  });
});

describe('before-states: one file per run, and a restore that reads an emptied list as none (v3#2273)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-2273-states-'));

  it('names the file with the UTC time and the report sha256', () => {
    expect(beforeStatesFile(new Date('2026-12-11T15:04:05.123Z'), 'ab'.repeat(32), dir))
      .toBe(path.join(dir, `before-states-20261211T150405Z-${'ab'.repeat(32)}.jsonl`));
  });

  it('a later run sees an earlier run\'s originals; the first saved one wins', () => {
    const first = beforeStatesFile(new Date('2026-12-11T15:00:00Z'), 'a'.repeat(64), dir);
    const second = beforeStatesFile(new Date('2026-12-12T09:00:00Z'), 'b'.repeat(64), dir);
    appendBeforeState(second, { id: '21460051', saved_at: 'later', original: published() });
    appendBeforeState(first, { id: '21460051', saved_at: 'earlier', original: record() });
    expect(readAllBeforeStates(dir).get('21460051')!.saved_at).toBe('earlier');
    expect(readBeforeStates(second).get('21460051')!.saved_at).toBe('later');
  });

  it('Zenodo answering contributors: [] after a restore is not "not as written"', () => {
    const original = record(); // no contributors
    const restored = { ...published(), ...editedBody(published(), pick(original.metadata)), files: original.files } as InvenioRecord;
    restored.metadata = { ...restored.metadata, contributors: [] };
    expect(differences(original, restored, pick(original.metadata))).toEqual([]);
    expect(pick({ contributors: [], title: 'x' })).toEqual({ title: 'x' });
  });
});
