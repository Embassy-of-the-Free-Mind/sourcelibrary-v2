import { describe, it, expect } from 'vitest';
import { promptArmFor, translationPromptsFor, plainWrapper, plainSeed, isPlainRef, PLAIN_PROMPT_NAME, buildPlainV22 } from '../../scripts/lib/plain-translation.mjs';
import { plainPrompt as evalPlainPrompt, plainSeed as evalPlainSeed } from '../../scripts/eval/plain-6728/prompts.mjs';
import { NOTES_FREE_PROMPT_NAMES } from '../../scripts/lib/notes-step.mjs';
import { buildBlockTranslationPrompt } from '../../scripts/lib/translate-core.mjs';
import { MARKED_CALL_SUFFIX, imageCallSuffix, jsonReplySuffix } from '../../scripts/batch/claude-translate.mjs';

// #1434 step 3: PLAIN for new pages in the cells v2#7499 passed; its notes come from the notes step.

const book = (language: string) => ({ language, title: 'T' });

describe('promptArmFor: the cells v2#7499 passed', () => {
  it('agy 3.8 Flash: every language', () => {
    for (const l of ['Latin', 'Greek', 'German', 'Sanskrit', 'Pali', 'Classical Chinese', 'Tibetan']) expect(promptArmFor({ model: 'gemini-3.8-flash-low', book: book(l), env: {} }).arm).toBe('plain');
  });
  it('Opus: every language but Sanskrit and Pali (test-next)', () => {
    expect(promptArmFor({ model: 'claude-opus-5-5', book: book('Latin'), env: {} }).arm).toBe('plain');
    expect(promptArmFor({ model: 'opus', book: book('Greek, Latin'), env: {} }).arm).toBe('plain');
    expect(promptArmFor({ model: 'claude-opus-5-5', book: book('Pali'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'opus', book: book('Sanskrit; Tibetan'), env: {} }).arm).toBe('default');
  });
  it('flash-lite and unknown engines keep the default (no notes step on their lanes; lite Greek failed its guard)', () => {
    expect(promptArmFor({ model: 'gemini-3.1-flash-lite', book: book('Latin'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'gemini-3.8-flash-lite', book: book('Latin'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'claude-sonnet-5-5', book: book('Latin'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'opus', book: book('Pāli'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'opus', book: book('Vedic Sanskrit'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'gemini-3.1-flash-lite', book: book('Greek'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: '', book: book('Latin'), env: {} }).arm).toBe('default');
  });
  it('English books and the kill switch keep the default', () => {
    expect(promptArmFor({ model: 'gemini-3.8-flash-low', book: book('English'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'gemini-3.8-flash-low', book: book('Latin'), env: { TRANSLATION_PROMPT_ARM: 'default' } }).arm).toBe('default');
  });
});

describe('translationPromptsFor', () => {
  const prompts = { translation: { text: 'V21', ref: { name: 'Standard Translation', version: 21 } }, english: { text: 'EN', ref: { name: 'English', version: 1 } } };
  const plain = { text: 'PLAIN', ref: { name: PLAIN_PROMPT_NAME, version: 22 } };
  it('swaps only the translation prompt, and only when the row loaded', () => {
    const p = translationPromptsFor({ prompts, plain, model: 'gemini-3.8-flash-low', book: book('Latin') });
    expect(p.translation).toBe(plain);
    expect(p.english).toBe(prompts.english);
    expect(translationPromptsFor({ prompts, plain: null, model: 'gemini-3.8-flash-low', book: book('Latin') })).toBe(prompts);
    expect(translationPromptsFor({ prompts, plain, model: 'gemini-3.1-flash-lite', book: book('Latin') })).toBe(prompts);
  });
  it('the PLAIN row is a prompt the notes step selects', () => {
    expect(NOTES_FREE_PROMPT_NAMES.has(PLAIN_PROMPT_NAME)).toBe(true);
    expect(isPlainRef(plain.ref)).toBe(true);
    expect(isPlainRef(prompts.translation.ref)).toBe(false);
  });
});

describe('plainWrapper: no reader wrapper asks a PLAIN read for a summary or keywords', () => {
  const prompts = { translation: { text: 'Translate {source_language}.', ref: { name: PLAIN_PROMPT_NAME, version: 22 } }, english: { text: 'x', ref: {} } };
  const pages = [{ page_number: 3, ocr: 'Lorem ipsum dolor sit amet.' }, { page_number: 4, ocr: 'Consectetur adipiscing elit.' }];
  it('the folio-marker block prompt and every reply suffix', () => {
    const block = buildBlockTranslationPrompt({ prompts, book: book('Latin'), pages, folioMarkers: true }).prompt;
    const sents = [
      block + MARKED_CALL_SUFFIX,
      buildBlockTranslationPrompt({ prompts, book: book('Latin'), pages }).prompt + jsonReplySuffix([3, 4]),
      block + imageCallSuffix([[3, ['a.jpg']]]),
    ];
    for (const s of sents) {
      expect(s).toMatch(/<summary>|<keywords>/);
      expect(plainWrapper(s)).not.toMatch(/<summary>|<keywords>/);
    }
    expect(plainWrapper(block)).toContain('<translation>\n<pb n="3"/>');
  });
  it('leaves a prompt with nothing to cut as it is', () => {
    expect(plainWrapper('Translate this.')).toBe('Translate this.');
  });
});

describe('moved from the eval, byte for byte', () => {
  it('plainPrompt / plainSeed are the eval\'s own', () => {
    expect(evalPlainSeed).toBe(plainSeed);
    expect(typeof evalPlainPrompt).toBe('function');
    expect(plainSeed('One. <note>n</note> Two.\n<summary>s</summary>\n<keywords>k</keywords>')).toBe('One.  Two.');
  });
  it('buildPlainV22 refuses a base that is not v13', () => {
    expect(() => buildPlainV22('not v13')).toThrow(/not v13/);
  });
});
