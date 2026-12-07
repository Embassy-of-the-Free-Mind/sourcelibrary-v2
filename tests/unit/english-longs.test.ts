/**
 * English transcription errors (#1188): the long-s rule and its write guard, the lost-initial rule, and the
 * clipped-column port kept in step with the reader's own looksClipped (#1185).
 */
import { describe, it, expect } from 'vitest';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module, no declarations
import * as E from '../../scripts/lib/english-longs.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module, no declarations
import * as C from '../../scripts/lib/transcript-error-classes.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain-JS module, no declarations
import { assertOrthographicOnly } from '../../scripts/lib/longs-orthography.mjs';
import { looksClipped } from '@/lib/book-opening-passage';

describe('long s read as f', () => {
  it('repairs an f-spelling that is not a word and has one s-reading', () => {
    const r = E.applyEnglishLongS('For this reafon the compofed matter was againft them.');
    expect(r.text).toBe('For this reason the composed matter was against them.');
    expect(r.letter).toBe('s');
  });
  it('writes ſ on a page that already writes ſ, and never mixes the two', () => {
    const r = E.applyEnglishLongS('Thoſe that firft came, by reafon of it.');
    expect(r.text).toBe('Thoſe that firſt came, by reaſon of it.');
  });
  it('leaves a word whose f-spelling is itself a word for the image (fame/same, fit/sit, left/lest)', () => {
    const t = 'the fame man, it is fit, and he left it';
    const r = E.applyEnglishLongS(t);
    expect(r.text).toBe(t);
    expect(r.amb.map((a: { word: string }) => a.word)).toEqual(expect.arrayContaining(['fame', 'fit']));
  });
  it('never touches a capital F, ALL CAPS, tags, image descriptions, or half a word at a line end', () => {
    const t = 'REAFON Fuch <image-desc>a reafon</image-desc> the rea-\nfon, and reafon-\ning';
    expect(E.applyEnglishLongS(t).text).toBe(t);
  });
  it('dates: only books printed before 1830, and only English ones', () => {
    expect(E.inLongsEra({ published: '1728' })).toBe(true);
    expect(E.inLongsEra({ published: '1871' })).toBe(false);
    expect(E.inLongsEra({ published: 'n.d.' })).toBe(false);
    expect(E.isEnglishBook({ language: 'English' })).toBe(true);
    expect(E.isEnglishBook({ language: 'Latin' })).toBe(false);
  });
});

describe('the write guard the clock exception rests on', () => {
  it("allows f → s only when asked ('ſs'), and nothing else either way", () => {
    expect(assertOrthographicOnly('reafon', 'reason', { to: 'ſs' })).toBe(1);
    expect(() => assertOrthographicOnly('reafon', 'reason')).toThrow(/only f → ſ/);
    expect(() => assertOrthographicOnly('sit', 'fit', { to: 'ſs' })).toThrow(/only f → ſ or s/);
    expect(() => assertOrthographicOnly('he', 'the', { to: 'ſs' })).toThrow(/length/);
    expect(() => assertOrthographicOnly('a', 'a', { to: 's' })).toThrow(TypeError);
  });
});

describe('lost drop-cap initial', () => {
  it('finds an ALL-CAPS opener on the measured list and a fragment with one capital', () => {
    const hits = C.findLostInitials('HE use of the thing\n\nASISHTHA said to Rama\n\nIT is so.\n\nAN historical account.');
    expect(hits.map((h: { opener: string; letter: string }) => `${h.letter}${h.opener}`)).toEqual(['THE', 'VASISHTHA']);
  });
});

describe('clipped column: the script port agrees with the reader (#1185)', () => {
  const clipped = '<language>English</language>\n<page-type>text</page-type>\n\nReader.\nEnemies of Scripture,\ntheir Bulwarks and\n'
    + 'formed: And it be-\nhow intolerable the\nis, to wander from\ned by so many Sci-\nnd by so many Au-\ns thereof. For how\n'
    + 't, what an arrogant\nrefer the Schools of\nthe Church of\nol or equal the Opi-\nthe Word of God?\na piece of Tyranny\n'
    + 'the Wits of Students\nrs, and to deprive\nhe liberty of search-\ning the Truth?\nso manifest, that\nied, I may be the\n'
    + 'd, if I seem to have\nterly inveighed a-\nSciences and their\nFarewel.';
  const whole = '<language>English</language>\n<page-type>text</page-type>\n<page-num>9</page-num>\n\n# Of Serpents\n\n'
    + 'The Egyptians call this ser-\npent the *Oubaios*, which in the Greek language is the Basilisk.\n'
    + 'They fashion it out of gold and place it around the statues of the gods.';
  const margin = '<margin>ab\ncd\nef\ngh</margin>\nThe text runs on\nin whole words\nall the way down.';
  for (const [name, t] of [['clipped', clipped], ['whole', whole], ['margin furniture', margin]] as const) {
    it(name, () => expect(C.looksClippedText(t)).toBe(looksClipped(t)));
  }
});
