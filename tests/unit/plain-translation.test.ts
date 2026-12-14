import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { promptArmFor, PLAIN_OPT_OUTS, translationPromptsFor, plainWrapper, plainSeed, isPlainRef, PLAIN_PROMPT_NAME, buildPlainV22 } from '../../scripts/lib/plain-translation.mjs';
import { plainPrompt as evalPlainPrompt, plainSeed as evalPlainSeed } from '../../scripts/eval/plain-6728/prompts.mjs';
import { NOTES_FREE_PROMPT_NAMES } from '../../scripts/lib/notes-step.mjs';
import { buildBlockTranslationPrompt } from '../../scripts/lib/translate-core.mjs';
import { CLI_TRANSLATE_LANES } from '../../scripts/lib/translation-routing.mjs';
import { AGY_BULK_DEFAULT, AGY_WITHDRAWN_BULK } from '../../scripts/lib/agy-bulk-model.mjs';
import { MARKED_CALL_SUFFIX, imageCallSuffix, jsonReplySuffix } from '../../scripts/batch/claude-translate.mjs';

// #1434 step 3, #2166: PLAIN for new pages on every translation model but the measured opt-outs; notes come from the notes step.

const book = (language: string) => ({ language, title: 'T' });

describe('promptArmFor: PLAIN for every translation model, opt-outs only where measured (v2#7499, #2166)', () => {
  it('the live agy bulk model (Hydrogen) and the withdrawn 3.8 Flash: every language', () => {
    for (const model of ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'gemini-3.8-flash-low', AGY_BULK_DEFAULT]) {
      for (const l of ['Latin', 'Greek', 'German', 'French', 'Italian', 'Sanskrit', 'Pali', 'Classical Chinese', 'Tibetan']) expect(promptArmFor({ model, book: book(l), env: {} }).arm).toBe('plain');
    }
  });
  it('a model the table has never named gets PLAIN too: the next model switch cannot revert it', () => {
    expect(promptArmFor({ model: 'gemini-5-neon-low', book: book('Latin'), env: {} }).arm).toBe('plain');
    expect(promptArmFor({ model: 'claude-sonnet-5-5', book: book('Latin'), env: {} }).arm).toBe('plain');
  });
  it('Opus: every language but Sanskrit and Pali (test-next)', () => {
    expect(promptArmFor({ model: 'claude-opus-5-5', book: book('Latin'), env: {} }).arm).toBe('plain');
    expect(promptArmFor({ model: 'opus', book: book('Greek, Latin'), env: {} }).arm).toBe('plain');
    expect(promptArmFor({ model: 'claude-opus-5-5', book: book('Pali'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'opus', book: book('Sanskrit; Tibetan'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'opus', book: book('Pāli'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'opus', book: book('Vedic Sanskrit'), env: {} }).arm).toBe('default');
  });
  it('Flash-Lite keeps the default (lite Greek failed its guard; no lite lane runs the notes step)', () => {
    expect(promptArmFor({ model: 'gemini-3.1-flash-lite', book: book('Latin'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'gemini-3.8-flash-lite', book: book('Latin'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'gemini-3.1-flash-lite', book: book('Greek'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: '', book: book('Latin'), env: {} }).arm).toBe('default');
  });
  it('English books and the kill switch keep the default', () => {
    expect(promptArmFor({ model: 'gemini-4-hydrogen-low', book: book('English'), env: {} }).arm).toBe('default');
    expect(promptArmFor({ model: 'gemini-4-hydrogen-low', book: book('Latin'), env: { TRANSLATION_PROMPT_ARM: 'default' } }).arm).toBe('default');
  });
  it('every opt-out cites its measurement', () => {
    for (const o of PLAIN_OPT_OUTS) expect(o.why).toMatch(/v2#\d+.*\.md/);
  });
});

// THE GUARD (#2166 gap 2): on 2026-12-01 the agy bulk model became gemini-4-hydrogen-low and an allowlist of
// ^gemini-3.8-flash put every live agy translation back on the inline-notes prompt, silently, for ten days. These read
// the live tables: a translation model a lane runs today that gets the inline-notes arm fails here, unless an opt-out
// with a measurement (PLAIN_OPT_OUTS) names that model and language.
const optedOut = (model: string, language: string) => promptArmFor({ model, book: book(language), env: {} }).opt_out;
const sampleLanguage = (row: any): string[] => row.match?.language_prefix ?? (row.match?.provider ? ['Latin', 'German'] : ['Latin', 'German', 'French', 'Italian', 'Dutch']);

describe('the live translation lanes get PLAIN (scripts/lib/translation-routing-table.json)', () => {
  const table = JSON.parse(fs.readFileSync('scripts/lib/translation-routing-table.json', 'utf8'));
  const cliRows = table.rows.filter((r: any) => r.channel === 'cli');
  it('has cli rows to check', () => expect(cliRows.length).toBeGreaterThan(0));
  for (const row of cliRows) {
    it(`${row.id} (${row.engine})`, () => {
      const lane = (CLI_TRANSLATE_LANES as any)[row.engine];
      expect(lane, `row ${row.id} names an engine with no reader`).toBeTruthy();
      for (const l of sampleLanguage(row)) {
        const language = l[0].toUpperCase() + l.slice(1);
        const r = promptArmFor({ model: lane.model, book: book(language), env: {} });
        if (r.arm !== 'plain') expect(r.opt_out, `${row.id}: ${lane.model} on ${language} gets the inline-notes arm (${r.why})`).toBeTruthy();
      }
    });
  }
  it('the live agy model is never opted out', () => {
    for (const l of ['Latin', 'German', 'French', 'Italian', 'Greek', 'Hebrew', 'Tibetan', 'Pali', 'Sanskrit']) expect(optedOut(AGY_BULK_DEFAULT, l)).toBeUndefined();
  });
});

describe('the router table translation cells get PLAIN on their CLI routes (router-table rules.json)', () => {
  const rules = JSON.parse(fs.readFileSync('scripts/eval/estimator/router-table/rules.json', 'utf8'));
  // A translation cell's route ids name a stage, not a model: map the CLI stages to the model their reader sends.
  // Paid-API stages (flash-lite, flash3, 3flash) and 'stored' are not sent through these readers.
  const modelOf = (route: string): string | null => {
    const r = route.replace(/@\d+$/, '');
    if (/^opus/.test(r)) return 'opus';
    if (r === 'agy-flash-low') return AGY_WITHDRAWN_BULK[0];
    if (r === 'agy-h4-low') return 'gemini-4-hydrogen-low';
    if (/^agy/.test(r)) return AGY_BULK_DEFAULT;
    return null;
  };
  const LANG: Record<string, string> = { latin: 'Latin', german: 'German', french: 'French', italian: 'Italian', tibetan: 'Tibetan', tengyur: 'Tibetan', 'zh': 'Classical Chinese', pali: 'Pali' };
  const cells = rules.cells.filter((c: any) => /-tr(-|$)/.test(c.id));
  it('has translation cells to check', () => expect(cells.length).toBeGreaterThan(0));
  for (const c of cells) {
    it(c.id, () => {
      const language = LANG[c.id.split('-')[0]];
      expect(language, `cell ${c.id}: add its language to LANG`).toBeTruthy();
      const routes = [c.current, ...(c.routes ?? []).map((r: any) => (typeof r === 'string' ? r : r.id))];
      for (const route of routes) {
        const model = modelOf(String(route));
        if (!model) continue;
        const r = promptArmFor({ model, book: book(language), env: {} });
        if (r.arm !== 'plain') expect(r.opt_out, `${c.id} route ${route} (${model}, ${language}) gets the inline-notes arm (${r.why})`).toBeTruthy();
      }
    });
  }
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
