import { describe, it, expect } from 'vitest';
import { buildSeoTitle, buildSeoDescription } from '@/lib/book-seo';

// Real-shaped cases, sampled read-only from production 2026-11-26.
describe('buildSeoTitle with an English title', () => {
  it('English first, then author and year, then the original when it fits', () => {
    const t = buildSeoTitle({ originalTitle: 'Antithesis Christi et Antichristi', englishTitle: 'Antithesis of Christ and the Antichrist', authorLabel: 'Simon Rosarius', year: '1578' });
    expect(t).toBe('Antithesis of Christ and the Antichrist | Simon Rosarius, 1578 | Antithesis Christi et Antichristi');
  });

  it('German original: gloss leads, original follows', () => {
    const t = buildSeoTitle({ originalTitle: "Die Canones Jacob's von Edessa", englishTitle: 'The Canons of Jacob of Edessa', authorLabel: 'Karl Kayser', year: '1886' });
    expect(t).toBe("The Canons of Jacob of Edessa | Karl Kayser, 1886 | Die Canones Jacob's von Edessa");
  });

  it('a long English gloss drops the year, then the author, before cutting a word', () => {
    const t = buildSeoTitle({ originalTitle: 'Untersuchungen über das Protoplasma und die Contractilität', englishTitle: 'Investigations on Protoplasm and Contractility of Muscle', authorLabel: 'Wilhelm Kühne', year: '1864' });
    expect(t.startsWith('Investigations on Protoplasm and Contractility of Muscle')).toBe(true);
    expect(t.split(' | ')[0].length).toBeLessThanOrEqual(65);
  });

  it('keeps the main part short and never ends mid-word', () => {
    const t = buildSeoTitle({
      originalTitle: 'Schediasma De Avibus Noctu Lucentibus, sub Praesidio Dn. M. Joachimi Felleri Publico Eruditorum Examini submittit Cornelius Vogel',
      englishTitle: 'Paper on Birds Shining by Night', authorLabel: 'Joachim Feller', year: '1672',
    });
    expect(t.startsWith('Paper on Birds Shining by Night | Joachim Feller, 1672')).toBe(true);
    expect(t).toMatch(/Schediasma De Avibus Noctu Lucentibus$/);
  });

  it('a gloss that only repeats the original leads with the original', () => {
    const long = 'Contra libellum Calvini in quo ostendere conatur haereticos jure gladii coercendos esse';
    const t = buildSeoTitle({ originalTitle: long, englishTitle: long, authorLabel: 'Sebastiano Castellio', year: '1612' });
    expect(t.startsWith('Contra libellum Calvini')).toBe(true);
    expect(t).not.toContain('Castellio');
    expect(t.split('Contra libellum').length).toBe(2);
  });

  it('a "Surname, Given: title" catalogue heading is not an English title', () => {
    const t = buildSeoTitle({ originalTitle: 'Discursum Politicum De Foeminarum Imperio. Quod Regni Iure habent.', englishTitle: 'Eichler, Johann Christian: Discursum pol. de foeminarum imperio', authorLabel: 'Johann Christian Eichler', year: '1662' });
    expect(t).toBe('Discursum Politicum De Foeminarum Imperio');
  });

  it('no English title: original only, cut at the sentence, never mid-phrase', () => {
    const t = buildSeoTitle({ originalTitle: 'Aurea Catena Homeri. Das ist: eine Beschreibung von dem Ursprung der Natur und natürlichen Dinge, wie und woraus sie gebohren', authorLabel: 'Anton Joseph Kirchweger', year: '1757' });
    expect(t).toBe('Aurea Catena Homeri | Anton Joseph Kirchweger (1757)');
  });

  it('a title with no author or year still reads', () => {
    expect(buildSeoTitle({ originalTitle: 'Kinpu', englishTitle: 'The Zither Manual' })).toBe('The Zither Manual | Kinpu');
  });
});

describe('buildSeoDescription with an English title', () => {
  it('leads with the English title and says where a translation exists', () => {
    const d = buildSeoDescription({ originalTitle: "Die Canones Jacob's von Edessa", englishTitle: 'The Canons of Jacob of Edessa', authorLabel: 'Karl Kayser', year: '1886', language: 'German', summary: 'Syriac church law in German.', firstTranslationClaim: 'candidate', pagesTranslated: 120 });
    expect(d.startsWith('The Canons of Jacob of Edessa by Karl Kayser (1886). Read the original and an English translation.')).toBe(true);
    expect(d).toContain('Syriac church law');
  });

  it('claims no translation when none exists', () => {
    const d = buildSeoDescription({ originalTitle: 'Kinpu', englishTitle: 'The Zither Manual', language: 'Chinese', summary: 'A manual.', pagesTranslated: 0 });
    expect(d).not.toMatch(/translation/i);
  });
});
