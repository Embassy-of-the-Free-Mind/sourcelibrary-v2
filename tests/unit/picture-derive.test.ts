/**
 * The derived layer of a picture (#1358): what the categorizer may store, and the topic filter that reads it.
 *
 * The categorizer is a model reading text; these pin what is kept of its answer. A topic id that is not one of the 127
 * terms, a thing with no type from the list, or a kind not on the list must never reach `gallery_images.derived`:
 * that is how free text became 48,509 subject strings (#1353).
 */
import { describe, it, expect } from 'vitest';
import vocabulary from '@/data/image-subjects.json';
import { termIdsForTopic } from '@/lib/image-subjects';
import { parseGalleryNarrowing, narrowingMatch, subjectMatch } from '@/lib/gallery-query';
import {
  buildPrompt, parseBatch, validateDerived, termIdSet, toStored, foldName, textNames, derivedNames,
  KINDS, NOT_PICTURE_KINDS, isPictureKind, DERIVE_VERSION, nameVariants, applyEntityMatches,
// @ts-expect-error — plain .mjs helper, no types
} from '../../scripts/lib/picture-derive.mjs';

const ids = termIdSet(vocabulary);

describe('validateDerived keeps only what is on the lists', () => {
  it('drops unknown topic ids and thing types, and neutralises an unknown kind and technique', () => {
    const v = validateDerived({
      topics: ['alchemy.general', 'alchemy.nonsense', 'iconclass:49E', 'alchemy.general'],
      things: [{ name: 'Ouroboros', type: 'motif' }, { name: 'Paracelsus', type: 'author' }, { name: '  ', type: 'motif' }, { name: 'ouroboros', type: 'motif' }],
      kind: 'masterpiece',
      technique: 'aquatint',
      thin: 'yes',
    }, ids);
    expect(v.topics).toEqual(['alchemy.general']);
    expect(v.things).toEqual([{ name: 'Ouroboros', type: 'motif' }]);
    expect(v.kind).toBe('other');
    expect(v.technique).toBeNull();
    expect(v.thin).toBe(false);
    expect(v.dropped).toEqual({ topics: 2, things: 2 });
  });

  it('returns null for a reply that is not an object, so the picture is retried, never stored empty', () => {
    expect(validateDerived(null, ids)).toBeNull();
    expect(validateDerived(['alchemy.general'], ids)).toBeNull();
  });

  it('adds the zodiac when a sign is named as a motif, but not for a person called Leo', () => {
    expect(validateDerived({ things: [{ name: 'Capricornus', type: 'motif' }], kind: 'diagram' }, ids).things.map((t: { name: string }) => t.name)).toEqual(['zodiac', 'Capricornus']);
    expect(validateDerived({ things: [{ name: 'Leo', type: 'person' }], kind: 'portrait' }, ids).things.map((t: { name: string }) => t.name)).toEqual(['Leo']);
  });

  it('marks the not-a-picture kinds', () => {
    for (const k of NOT_PICTURE_KINDS) { expect(KINDS).toContain(k); expect(isPictureKind(k)).toBe(false); }
    expect(isPictureKind('emblem')).toBe(true);
  });
});

describe('parseBatch', () => {
  it('reads a reply wrapped in prose and leaves out keys it did not answer', () => {
    const reply = 'Here you go:\n{"p1": {"topics": ["astronomy.instruments"], "things": [{"name": "armillary sphere", "type": "object"}], "kind": "scientific", "technique": "woodcut", "thin": false}}\nDone.';
    const m = parseBatch(reply, ['p1', 'p2'], ids);
    expect([...m.keys()]).toEqual(['p1']);
    expect(m.get('p1').technique).toBe('woodcut');
  });

  it('returns nothing for an unparseable reply', () => {
    expect(parseBatch('I cannot help with that.', ['p1'], ids).size).toBe(0);
  });
});

describe('the prompt', () => {
  it('lists every term id, carries the picture text and never asks for Iconclass', () => {
    const p = buildPrompt([{ key: 'p1', type: 'woodcut', book_title: 'Atalanta fugiens', description: 'A dragon eating its tail.', museum_description: null }], vocabulary);
    for (const id of ids) expect(p).toContain(id);
    expect(p).toContain('A dragon eating its tail.');
    expect(p.toLowerCase()).not.toContain('iconclass');
  });
});

describe('toStored', () => {
  it('writes the versioned shape, with an entity id only where one was matched', () => {
    const v = validateDerived({ topics: ['esoteric.hermeticism'], things: [{ name: 'Hermes Trismegistus', type: 'person' }, { name: 'caduceus', type: 'motif' }], kind: 'emblem', technique: null, thin: false }, ids);
    const matched = applyEntityMatches(v, new Map([['person:hermes trismegistus', 'e1']]));
    const s = toStored(matched, { model: 'claude-haiku-5-5', at: new Date('2026-11-29T00:00:00Z') });
    expect(s).toEqual({
      version: DERIVE_VERSION, model: 'claude-haiku-5-5', derived_at: new Date('2026-11-29T00:00:00Z'),
      topics: ['esoteric.hermeticism'],
      things: [{ name: 'Hermes Trismegistus', type: 'person', entity_id: 'e1' }, { name: 'caduceus', type: 'motif' }],
      kind: 'emblem', technique: null, thin: false,
    });
  });
});

describe('name matching is Unicode-safe and abstains on nothing comparable', () => {
  it('folds marks and case in every script', () => {
    expect(foldName('Pálowahtiwa')).toBe('palowahtiwa');
    expect(foldName('С. А. Соболевскій')).toBe('с а соболевскіи');
    expect(foldName('薛己')).toBe('薛己');
    expect(foldName('عبد الرحمن')).not.toBe('');
  });

  it('matches the #1353 plain-string rule, and returns null (unjudgeable) for an empty term', () => {
    expect(textNames('a winged caduceus', 'caduceus')).toBe(true);
    expect(textNames('Hermès Trismégiste', 'Hermes')).toBe(true);
    expect(textNames('a skullcap', 'skull')).toBe(true); // the plain rule's known false hit, reported in #1358
    expect(textNames('anything', '…')).toBeNull();
    expect(derivedNames({ things: [{ name: 'Ouroboros', type: 'motif' }] }, 'ouroboros')).toBe(true);
    expect(derivedNames({ things: [] }, '…')).toBeNull();
  });

  it('looks a name up as given, in title case and in lower case', () => {
    expect(nameVariants('hermes trismegistus')).toEqual(expect.arrayContaining(['hermes trismegistus', 'Hermes Trismegistus']));
  });
});

describe('the topic filter reads derived topics beside the mapped tags', () => {
  it('expands a category to its terms and a term to itself; an unknown topic matches nothing', () => {
    expect(termIdsForTopic('alchemy')).toEqual(['alchemy.general', 'alchemy.transmutation', 'alchemy.laboratory', 'alchemy.elements']);
    expect(termIdsForTopic('alchemy.laboratory')).toEqual(['alchemy.laboratory']);
    expect(termIdsForTopic('not-a-topic')).toEqual([]);
  });

  it('ORs the two branches for ?topic=, and leaves ?subject= on the raw string alone', () => {
    const t = narrowingMatch(parseGalleryNarrowing(new URLSearchParams('topic=alchemy.laboratory')), { iconclass: true });
    const or = t.$or as Record<string, unknown>[];
    expect(or).toHaveLength(2);
    expect(or[1]).toEqual({ 'derived.topics': { $in: ['alchemy.laboratory'] } });
    expect((or[0]['metadata.subjects'] as { $in: string[] }).$in.length).toBeGreaterThan(0);
    expect(t['metadata.subjects']).toBeUndefined();

    const s = narrowingMatch(parseGalleryNarrowing(new URLSearchParams('subject=botany')), { iconclass: true });
    expect(s).toEqual({ 'metadata.subjects': 'botany' });
    expect(subjectMatch({ subjectFilter: null, topicTerms: null })).toEqual({});
  });

  it('an unknown topic matches nothing on either branch (never falls back to unfiltered)', () => {
    const t = narrowingMatch(parseGalleryNarrowing(new URLSearchParams('topic=nope')), { iconclass: true });
    expect(t.$or).toEqual([{ 'metadata.subjects': { $in: [] } }, { 'derived.topics': { $in: [] } }]);
  });
});
