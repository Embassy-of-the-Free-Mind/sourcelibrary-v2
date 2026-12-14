/**
 * Transcript provenance — one helper behind the pane-header chip and the
 * drawer's "How this page was made" row (#5186).
 *
 * The chip exists because the provenance used to live only in the ⓘ drawer,
 * and a reader looking at an Archive-OCR page that had misread its dates had
 * no way to know which engine had read it. Two surfaces saying the same thing
 * from two code paths is how they come to disagree, so both derive from
 * `transcriptProvenance()`; these tests pin that the short and full forms
 * agree in KIND for every source, and that the two `ia_djvu` row shapes in
 * production — the ingest's `ocr.ia` block, and the 2026-09-12 provisional
 * pages that carry only the engine string in `ocr.model` — both resolve
 * without throwing.
 */
import { describe, it, expect } from 'vitest';
import {
  transcriptProvenance,
  transcriptProvenanceLabel,
  modelDisplayName,
  pageTextSource,
  isUnreviewedMachineTranslation,
  textProducedAt,
  datedProvenanceLabel,
} from '@/lib/text-provenance';
import { getReaderStrings } from '@/lib/reader-strings';
import type { Page } from '@/lib/types';

const en = getReaderStrings('en').info;
const es = getReaderStrings('es').info;

function page(ocr: Record<string, unknown> | undefined): Pick<Page, 'ocr'> {
  return { ocr: ocr as Page['ocr'] };
}

describe('transcriptProvenance', () => {
  it('Kraken lane (#4883): the drawer credits the Syriac model by route; the chip says machine transcription', () => {
    const ms = transcriptProvenance(page({ model: 'sophro-mhiro', data: 'x', engine: { name: 'kraken', model: 'sophro-mhiro', route: 'manuscript' } }));
    expect(ms).toEqual({ kind: 'kraken', route: 'manuscript' });
    expect(transcriptProvenanceLabel(ms!, en, 'full')).toContain('Sophro Mhiro');
    const pr = transcriptProvenance(page({ model: 'omnisyr', data: 'x', engine: { name: 'kraken', model: 'omnisyr', route: 'print' } }));
    expect(pr).toEqual({ kind: 'kraken', route: 'print' });
    expect(transcriptProvenanceLabel(pr!, en, 'short')).toBe('Machine transcription');
    expect(transcriptProvenanceLabel(pr!, es, 'full')).toContain('siríaco impreso');
  });

  it('returns null when nothing says how the page was read', () => {
    expect(transcriptProvenance(page(undefined))).toBeNull();
    expect(transcriptProvenance(page({ data: 'text', language: 'Latin' }))).toBeNull();
  });

  it('ingest shape: ia_djvu with an ocr.ia block → engine, year, agreement', () => {
    const prov = transcriptProvenance(page({
      source: 'ia_djvu', model: 'ia-djvu', data: 'x', language: 'English',
      ia: { engine: 'ABBYY FineReader 11.0', ocr_date: new Date('2014-06-01T00:00:00Z') },
      agreement_ref: { median: 0.964, n: 12, min_agreement: 0.9 },
    }));
    expect(prov).toEqual({ kind: 'ia', engine: 'ABBYY FineReader 11.0', year: '2014', agreement: 0.964 });
  });

  it('provisional shape (2026-09-12): ia_djvu with only the engine in ocr.model, no ocr.ia', () => {
    const prov = transcriptProvenance(page({
      source: 'ia_djvu', model: 'ia-ocr/0.0.13', provisional: true, data: 'x', language: 'English',
    }));
    expect(prov).toEqual({ kind: 'ia', engine: 'ia-ocr/0.0.13', year: null, agreement: null });
  });

  it('ia_djvu with an unparseable ocr_date yields no year rather than "NaN"', () => {
    const prov = transcriptProvenance(page({
      source: 'ia_djvu', model: 'x', data: 'x', language: 'English',
      ia: { engine: null, ocr_date: 'not a date' },
    }));
    expect(prov).toEqual({ kind: 'ia', engine: 'x', year: null, agreement: null });
  });

  it('corpus editions win over every other signal (#4350)', () => {
    const prov = transcriptProvenance(page({ source: 'corpus', model: 'etcsl-corpus', data: 'x', language: 'Sumerian' }));
    expect(prov?.kind).toBe('corpus');
    if (prov?.kind === 'corpus') expect(prov.corpus.shortName).toBe('ETCSL');
  });

  it('manual and model sources', () => {
    expect(transcriptProvenance(page({ source: 'manual', model: 'gemini-2.5-flash', data: 'x', language: 'Latin' })))
      .toEqual({ kind: 'manual', model: 'gemini-2.5-flash' });
    expect(transcriptProvenance(page({ source: 'ai', model: 'gemini-3.1-flash-lite-preview', data: 'x', language: 'Latin' })))
      .toEqual({ kind: 'model', model: 'gemini-3.1-flash-lite-preview' });
  });
});

describe('modelDisplayName', () => {
  it('names Gemini tiers as a reader would say them', () => {
    expect(modelDisplayName('gemini-3.1-flash-lite-preview')).toBe('Gemini 3.1 Flash-Lite');
    expect(modelDisplayName('gemini-3-flash-preview')).toBe('Gemini 3 Flash');
    expect(modelDisplayName('gemini-2.5-pro')).toBe('Gemini 2.5 Pro');
  });
  it('passes unknown ids through untouched — the exact id, never a guess', () => {
    expect(modelDisplayName('ia-ocr/0.0.13')).toBe('ia-ocr/0.0.13');
    expect(modelDisplayName('bdrc-yigdzin-v1')).toBe('bdrc-yigdzin-v1');
  });
});

describe('transcriptProvenanceLabel — header chip and drawer never disagree', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['ia (ingest)', { source: 'ia_djvu', model: 'ia-djvu', data: 'x', language: 'English', ia: { engine: 'ABBYY FineReader 11.0', ocr_date: new Date('2014-06-01') } }],
    ['ia (provisional)', { source: 'ia_djvu', model: 'ia-ocr/0.0.13', data: 'x', language: 'English' }],
    ['corpus', { source: 'corpus', model: 'oraec-corpus', data: 'x', language: 'Egyptian' }],
    ['manual', { source: 'manual', model: 'gemini-2.5-flash', data: 'x', language: 'Latin' }],
    ['model', { source: 'ai', model: 'gemini-3.1-flash-lite-preview', data: 'x', language: 'Latin' }],
    ['text_source', { source: 'sefaria', model: 'sefaria/Vilna', data: 'x', language: 'Hebrew', text_source: { name: 'Sefaria — Zohar', license: 'CC0' } }],
  ];

  for (const [name, ocr] of cases) {
    it(`${name}: short and full forms are non-empty in both locales`, () => {
      const prov = transcriptProvenance(page(ocr));
      expect(prov).not.toBeNull();
      for (const t of [en, es]) {
        expect(transcriptProvenanceLabel(prov!, t, 'short').trim().length).toBeGreaterThan(0);
        expect(transcriptProvenanceLabel(prov!, t, 'full').trim().length).toBeGreaterThan(0);
      }
    });
  }

  it('Archive OCR names the Archive as the source, not its engine (#7263)', () => {
    const prov = transcriptProvenance(page({ source: 'ia_djvu', model: 'ia-ocr/0.0.13', data: 'x', language: 'English' }))!;
    expect(transcriptProvenanceLabel(prov, en, 'short')).toBe('Internet Archive OCR');
    expect(transcriptProvenanceLabel(prov, en, 'full')).toBe("Read from the scan by the Internet Archive's OCR");
    const dated = transcriptProvenance(page({ source: 'ia_djvu', model: 'ia-djvu', data: 'x', language: 'English', ia: { engine: 'ABBYY FineReader 11.0', ocr_date: new Date('2014-06-01T00:00:00Z') } }))!;
    expect(transcriptProvenanceLabel(dated, en, 'full')).toBe("Read from the scan by the Internet Archive's OCR (2014)");
  });

  it('the Archive chip tooltip names the numbers failure mode and shows agreement only when measured', () => {
    expect(en.transcriptChipIaTitle(null)).toBe('Archive OCR — numbers may be misread (see #5186)');
    expect(en.transcriptChipIaTitle(0.964)).toContain('96%');
  });

  it('model: says what kind of text it is, never which model (#7263)', () => {
    const prov = transcriptProvenance(page({ source: 'ai', model: 'gemini-3.1-flash-lite-preview', data: 'x', language: 'Latin' }))!;
    expect(transcriptProvenanceLabel(prov, en, 'short')).toBe('Machine transcription');
    expect(transcriptProvenanceLabel(prov, en, 'full')).toBe('Machine transcription of the scan');
  });

  it('manual: a hand correction of a machine reading says so; the model is not named', () => {
    const corrected = transcriptProvenance(page({ source: 'manual', model: 'gemini-2.5-flash', data: 'x', language: 'Latin' }))!;
    expect(transcriptProvenanceLabel(corrected, en, 'full')).toBe('Machine transcription, corrected by hand');
    const byHand = transcriptProvenance(page({ source: 'manual', data: 'x', language: 'Latin' }))!;
    expect(transcriptProvenanceLabel(byHand, en, 'full')).toBe('Transcribed by hand');
    expect(transcriptProvenanceLabel(transcriptProvenance(page({ source: 'manual', model: 'human', data: 'x', language: 'Latin' }))!, en, 'full'))
      .toBe('Transcribed by hand');
  });

  // Every locale, every machine-made kind: no vendor or model name reaches the reader (#7263).
  // The Kraken drawer sentence is the one exception, by design: it credits scholarly Syriac models.
  it('no locale names a vendor model on a machine-made page', () => {
    const VENDOR = /gemini|flash|claude|opus|sonnet|gpt|mistral|paddle|mineru|abbyy|finereader|ia-ocr/i;
    const machineKinds: Array<Record<string, unknown>> = [
      { source: 'ai', model: 'gemini-3.1-flash-lite-preview', data: 'x', language: 'Latin' },
      { source: 'ai', model: 'claude-opus-5-5', data: 'x', language: 'Latin' },
      { source: 'manual', model: 'gemini-2.5-flash', data: 'x', language: 'Latin' },
      { source: 'ia_djvu', model: 'ia-ocr/0.0.13', data: 'x', language: 'English', ia: { engine: 'ABBYY FineReader 11.0', ocr_date: new Date('2014-06-01') } },
      { model: 'omnisyr', data: 'x', engine: { name: 'kraken', model: 'omnisyr', route: 'print' } },
    ];
    for (const loc of ['en', 'es', 'la', 'nl', 'zh'] as const) {
      const t = getReaderStrings(loc).info;
      expect(t.ourTranslation).not.toMatch(VENDOR);
      expect(t.ourTranslationEdited).not.toMatch(VENDOR);
      for (const ocr of machineKinds) {
        const prov = transcriptProvenance(page(ocr))!;
        expect(transcriptProvenanceLabel(prov, t, 'short')).not.toMatch(VENDOR);
        if (prov.kind !== 'kraken') expect(transcriptProvenanceLabel(prov, t, 'full')).not.toMatch(VENDOR);
      }
    }
  });

  // Derek 2026-12-09 (#2070): our translation is called a translation, never a machine or AI one.
  it('no locale calls our translation machine- or AI-made', () => {
    const LABEL = /\bAI\b|\bIA\b|machin|automátic|intellegentia|机器|AI-vert/i;
    for (const loc of ['en', 'es', 'la', 'nl', 'zh'] as const) {
      const t = getReaderStrings(loc);
      for (const s of [t.info.ourTranslation, t.info.ourTranslationEdited, t.info.corpusOurEnglishNotice('X'), t.facing.sourceLibraryTranslationNote, t.panes.englishTranslationHint]) {
        expect(s).not.toMatch(LABEL);
      }
      expect(t.info).not.toHaveProperty('machineDraftNotice');
    }
  });

  it('corpus short form', () => {
    const prov = transcriptProvenance(page({ source: 'corpus', model: 'etcsl-corpus', data: 'x', language: 'Sumerian' }))!;
    expect(transcriptProvenanceLabel(prov, en, 'short')).toBe('Corpus: ETCSL');
  });
});

// ── Open e-text sources (#5571) ──────────────────────────────────────────────
// The three lanes' shapes, as their writers store them: Tengyur
// (scripts/import/derge-tengyur-import.mjs `textSourceFor`), Sefaria-fit
// (scripts/import/sefaria-fit-5560.mjs) and CBETA (scripts/import/cbeta-chan-import.mjs,
// which records its licence only in `text_edition`).

const TENGYUR = {
  data: 'ཀ', language: 'Tibetan', source: 'esukhia-derge-tengyur', pipeline: 'derge-tengyur-5497',
  text_source: {
    name: 'Esukhia digital Derge Tengyur', url: 'https://github.com/Esukhia/derge-tengyur', license: 'Public Domain',
    license_url: 'https://github.com/Esukhia/derge-tengyur/blob/master/README.md', version: 'text/001_བསྟོད་ཚོགས།_ཀ.txt@0123456789', content_hash: 'abc',
  },
  text_edition: { name: 'Esukhia digital Derge Tengyur', licence: 'public domain — "mechanical reproduction of a public-domain work" (Esukhia README)', folio: '1b' },
};
const CBETA = {
  data: '如是', language: 'Classical Chinese', source: 'cbeta-xml-p5', model: 'cbeta-xml-p5@0123456789', licence: 'CC BY-NC-SA 4.0 (CBETA)',
  text_edition: { name: 'CBETA XML P5', work: 'T51n2076', repo: 'https://github.com/cbeta-org/xml-p5', commit: '0123456789abcdef', licence: 'CC BY-NC-SA 4.0 (CBETA)', licence_url: 'https://www.cbeta.org/copyright.php' },
};
const SEFARIA = {
  data: 'בראשית', language: 'Hebrew', source: 'sefaria', model: 'sefaria/Vilna Edition',
  text_source: { name: 'Sefaria — Zohar', url: 'https://www.sefaria.org/Zohar', license: 'CC-BY', license_url: 'https://creativecommons.org/licenses/by/4.0/', version: 'Vilna Edition' },
};

describe('pageTextSource — one reader for three writers', () => {
  it('Tengyur: text_source wins over text_edition; licence reads as words', () => {
    const src = pageTextSource(page(TENGYUR))!;
    expect(src).toMatchObject({ shortName: 'Esukhia', name: 'Esukhia digital Derge Tengyur', license: 'public domain' });
    expect(src.licenseUrl).toContain('README');
  });

  it('CBETA: licence and URL come from text_edition; the "(CBETA)" gloss is dropped', () => {
    expect(pageTextSource(page(CBETA))).toEqual({
      shortName: 'CBETA', name: 'CBETA XML P5', url: 'https://github.com/cbeta-org/xml-p5',
      license: 'CC BY-NC-SA 4.0', licenseUrl: 'https://www.cbeta.org/copyright.php', version: 'T51n2076@0123456789',
    });
  });

  it('Sefaria: per-version licence as stored', () => {
    expect(pageTextSource(page(SEFARIA))).toMatchObject({ shortName: 'Sefaria', license: 'CC-BY', version: 'Vilna Edition' });
  });

  it('no licence, no label — an empty licence never becomes a claim', () => {
    expect(pageTextSource(page({ ...SEFARIA, text_source: { ...SEFARIA.text_source, license: '  ' } }))).toBeNull();
    expect(pageTextSource(page({ source: 'ai', model: 'gemini-3.1-flash-lite-preview', data: 'x', language: 'Latin' }))).toBeNull();
  });
});

describe('transcriptProvenance — text_source kind', () => {
  it('a page with ocr.text_source yields text_source, even with no ocr.model (Tengyur writes none)', () => {
    expect(transcriptProvenance(page(TENGYUR))?.kind).toBe('text_source');
    expect(transcriptProvenance(page(CBETA))?.kind).toBe('text_source');
  });

  it('chip and drawer both carry the licence', () => {
    const tengyur = transcriptProvenance(page(TENGYUR))!;
    expect(transcriptProvenanceLabel(tengyur, en, 'short')).toBe('Text: Esukhia, public domain');
    expect(transcriptProvenanceLabel(tengyur, en, 'full')).toBe('Text: Esukhia digital Derge Tengyur (text/001_བསྟོད་ཚོགས།_ཀ.txt@0123456789), public domain');
    expect(transcriptProvenanceLabel(tengyur, es, 'short')).toBe('Texto: Esukhia, dominio público');
    const cbeta = transcriptProvenance(page(CBETA))!;
    expect(transcriptProvenanceLabel(cbeta, en, 'short')).toBe('Text: CBETA, CC BY-NC-SA 4.0');
  });

  it('a page without the fields keeps its current kind', () => {
    expect(transcriptProvenance(page({ source: 'ai', model: 'gemini-3.1-flash-lite-preview', data: 'x', language: 'Latin' }))?.kind).toBe('model');
    expect(transcriptProvenance(page({ source: 'corpus', model: 'etcsl-corpus', data: 'x', language: 'Sumerian' }))?.kind).toBe('corpus');
  });
});

describe('isUnreviewedMachineTranslation', () => {
  const tr = (t: Record<string, unknown> | undefined) => ({ translation: t as Page['translation'] });
  it('machine translation with no review recorded → draft', () => {
    expect(isUnreviewedMachineTranslation(tr({ data: 'x', model: 'gemini-3-flash-preview', source: 'ai', language: 'English' }))).toBe(true);
    expect(isUnreviewedMachineTranslation(tr({ data: 'x', model: 'gemini-3-flash-preview', source: 'batch_api', language: 'English' }))).toBe(true);
    expect(isUnreviewedMachineTranslation(tr({ data: 'x', model: 'gemini-2.5-flash', language: 'English' }))).toBe(true);
  });
  it('hand-edited, Sefaria\'s own English, corpus, source-column, or no text → not a draft', () => {
    expect(isUnreviewedMachineTranslation(tr({ data: 'x', model: 'gemini-3-flash-preview', source: 'ai', edited_by: 'derek', language: 'English' }))).toBe(false);
    expect(isUnreviewedMachineTranslation(tr({ data: 'x', model: null, source: 'manual', language: 'English' }))).toBe(false);
    expect(isUnreviewedMachineTranslation(tr({ data: 'x', model: 'etcsl-corpus', source: 'corpus', language: 'English' }))).toBe(false);
    expect(isUnreviewedMachineTranslation(tr({ data: 'x', model: 'gemini-3-flash-preview', source: 'source-column', language: 'English' }))).toBe(false);
    expect(isUnreviewedMachineTranslation(tr({ data: '', model: 'gemini-3-flash-preview', source: 'ai', language: 'English' }))).toBe(false);
    expect(isUnreviewedMachineTranslation(tr(undefined))).toBe(false);
  });
});

// #7263: the reader says WHEN a machine text was produced, and shows no date rather than a guessed one.
describe('textProducedAt', () => {
  const at = new Date('2026-03-15T12:00:00Z');
  const later = new Date('2026-07-01T00:00:00Z');
  const pg = (o: Record<string, unknown>) => o as unknown as Pick<Page, 'ocr' | 'translation' | 'split_from'>;
  const ocr = (x: Record<string, unknown>) => pg({ ocr: { data: 'x', language: 'Latin', model: 'gemini-3-flash-preview', source: 'ai', ...x } });
  const tr = (x: Record<string, unknown>) => pg({ translation: { data: 'x', language: 'English', model: 'gemini-3-flash-preview', source: 'ai', ...x } });

  it('prefers the run date, and falls back on updated_at', () => {
    expect(textProducedAt(ocr({ updated_at: later, engine: { run: { at } } }), 'ocr')).toEqual(at);
    expect(textProducedAt(ocr({ updated_at: at }), 'ocr')).toEqual(at);
    expect(textProducedAt(tr({ updated_at: at }), 'translation')).toEqual(at);
  });

  it('reads the ISO strings a client-side page turn carries', () => {
    expect(textProducedAt(ocr({ updated_at: at.toISOString() }), 'ocr')).toEqual(at);
  });

  it('no date when the record has none, or an unusable one', () => {
    expect(textProducedAt(pg({}), 'ocr')).toBeNull();
    expect(textProducedAt(ocr({}), 'ocr')).toBeNull();
    expect(textProducedAt(ocr({ updated_at: 'not a date' }), 'ocr')).toBeNull();
    expect(textProducedAt(ocr({ updated_at: new Date(0) }), 'ocr')).toBeNull();
  });

  it('a person’s edit dates from edited_at, never from a machine stamp', () => {
    expect(textProducedAt(tr({ updated_at: later, edited_at: at, edited_by: 'A' }), 'translation')).toEqual(at);
    expect(textProducedAt(tr({ updated_at: later, edited_by: 'A' }), 'translation')).toBeNull();
    expect(textProducedAt(ocr({ source: 'manual', updated_at: later }), 'ocr')).toBeNull();
  });

  it('a split leaf without a run date: updated_at may be the swap, so no date', () => {
    expect(textProducedAt({ ...tr({ updated_at: later }), split_from: 'p' }, 'translation')).toBeNull();
    expect(textProducedAt({ ...tr({ updated_at: later, engine: { run: { at } } }), split_from: 'p' }, 'translation')).toEqual(at);
  });

  it('texts we did not produce take no date: Archive OCR, corpus, e-text, a corpus or manual translation', () => {
    expect(textProducedAt(ocr({ source: 'ia_djvu', updated_at: at }), 'ocr')).toBeNull();
    expect(textProducedAt(ocr({ source: 'corpus', model: 'etcsl-corpus', updated_at: at }), 'ocr')).toBeNull();
    expect(textProducedAt(ocr({ source: 'sefaria', updated_at: at, text_source: { name: 'Sefaria', license: 'CC0' } }), 'ocr')).toBeNull();
    expect(textProducedAt(tr({ source: 'corpus', model: 'etcsl-corpus', updated_at: at }), 'translation')).toBeNull();
    expect(textProducedAt(tr({ source: 'manual', updated_at: at }), 'translation')).toBeNull();
  });

  it('every locale prints the month and keeps the label, in UTC', () => {
    const words = { en: 'March 2026', es: 'marzo de 2026', la: 'mense Martio 2026', nl: 'maart 2026', zh: '2026年3月' } as const;
    for (const loc of ['en', 'es', 'la', 'nl', 'zh'] as const) {
      const t = getReaderStrings(loc).info;
      expect(t.producedMonth(at)).toBe(words[loc]);
      expect(t.producedMonth(new Date('2026-04-01T00:00:00Z'))).not.toBe(words[loc]);
      expect(datedProvenanceLabel(t.machineTranscript, at, t)).toContain(t.machineTranscript);
      expect(datedProvenanceLabel(t.machineTranscript, at, t)).toContain(words[loc]);
      expect(datedProvenanceLabel(t.machineTranscript, null, t)).toBe(t.machineTranscript);
      expect(datedProvenanceLabel(t.ourTranslation, at, t)).toContain(words[loc]);
    }
  });
});
