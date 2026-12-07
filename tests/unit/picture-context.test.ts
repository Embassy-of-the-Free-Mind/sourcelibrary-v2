import { describe, it, expect } from 'vitest';
import { buildPictureContext, locateTag, findFigureLabels, labelRegexSource, quoteCheck, foldForQuote, romanToInt } from '../../scripts/lib/picture-context.mjs';

const OCR = `<page-type>text</page-type>
<language>Latin</language>
## CAPUT IV. De Pelicano
Vas excogitatum est, quod Pelicanum vocant, ut in Fig. 20 vides.
<image-desc size="medium" type="woodcut" significance="high" box="580,187,794,394">A pelican vessel with two arms, labelled "Pelicanus".</image-desc>
Fig. XX.
Sequitur alia figura.
<image-desc size="small" type="woodcut" significance="high" box="800,187,900,394">A small alembic.</image-desc>
<meta>The previous page discussed mercury.</meta>`;

const row = (id: string, description: string, extra = {}) => ({ id, page_id: 'p1', description, type: 'woodcut', detection_source: 'ocr_tag', ...extra });

describe('locateTag — which <image-desc> a gallery row is', () => {
  it('takes the id suffix when its description matches', () => {
    expect(locateTag(OCR, row('p1-1', 'A small alembic.'))).toMatchObject({ index: 1, located: 'tag' });
  });
  it('falls back to the one matching description when the page was read again', () => {
    expect(locateTag(OCR, row('p1-1', 'A pelican vessel with two arms, labelled "Pelicanus".'))).toMatchObject({ index: 0, located: 'description' });
  });
  it('takes the only tag for another detector\'s row, and never guesses among several', () => {
    const one = OCR.replace(/<image-desc size="small"[\s\S]*?<\/image-desc>/, '');
    expect(locateTag(one, row('p1-0', 'An emblem', { detection_source: 'vision_model' }))).toMatchObject({ index: 0, located: 'only_tag' });
    expect(locateTag(OCR, row('p1-0', 'An emblem', { detection_source: 'vision_model' }))).toMatchObject({ index: -1, located: 'unlocated' });
  });
});

describe('buildPictureContext — the book\'s words around the picture', () => {
  const ctx = buildPictureContext({
    row: row('p1-0', 'A pelican vessel with two arms, labelled "Pelicanus".'),
    page: { id: 'p1', page_number: 39, ocr: { data: OCR }, translation: { data: 'A vessel was devised <note>an image of a pelican</note> which they call the Pelican.' } },
    prev: { page_number: 38, ocr: { data: 'Animal est testudo.' } },
    next: { page_number: 40, ocr: { data: 'tes magis tenues per collum.' } },
  });
  it('splits the page at the picture and marks the other picture', () => {
    expect(ctx.page_before).toContain('Pelicanum vocant');
    expect(ctx.page_after).toMatch(/^Fig\. XX\./);
    expect(ctx.page_after).toContain('[another picture]');
    expect(ctx.place).toMatchObject({ located: 'tag', tag_index: 0, tags_on_page: 2, heading_above: 'CAPUT IV. De Pelicano' });
  });
  it('never gives the model\'s words as page text', () => {
    const all = JSON.stringify([ctx.page_before, ctx.page_after, ctx.page_english, ctx.prev, ctx.next]);
    expect(all).not.toContain('pelican vessel with two arms');
    expect(all).not.toContain('previous page discussed');
    expect(all).not.toContain('an image of a pelican');
  });
  it('reads the text in the picture and the figure label', () => {
    expect(ctx.text_in_picture).toEqual(['Pelicanus']);
    expect(ctx.figure_labels).toEqual([{ family: 'fig', n: 20, text: 'Fig. 20' }]);
    expect(ctx.prev?.text).toBe('Animal est testudo.');
  });
});

describe('figure labels', () => {
  it('finds labels in several languages and number forms', () => {
    const got = findFigureLabels('vide Tab. III. und Fig. 4, Emblema XXII, Plate 12, Abb. 7').map((l) => `${l.family}:${l.n}`);
    expect(got.sort()).toEqual(['emblem:22', 'fig:4', 'fig:7', 'plate:12', 'plate:3']);
  });
  it('skips a key letter and a lowercase word', () => {
    expect(findFigureLabels('Tab. C and tab mix')).toEqual([]);
  });
  it('matches the same label written the other way, and not a longer number', () => {
    const re = new RegExp(labelRegexSource({ family: 'fig', n: 20 }), 'iu');
    expect(re.test('siehe Figura XX')).toBe(true);
    expect(re.test('fig. 20')).toBe(true);
    expect(re.test('fig. 201')).toBe(false);
    expect(romanToInt('XLIV')).toBe(44);
  });
});

describe('quoteCheck — every script, null when it cannot judge', () => {
  it('folds long s, ligatures and marks', () => {
    expect(quoteCheck('Quæstiones Astronomicas', 'plurimas Quæſtiones Aſtronomicas.').found).toBe(true);
    expect(foldForQuote('fęcibus')).toBe('fecibus');
    expect(quoteCheck('Mer-\ncuriū n. draco', 'Chymici: Mer- curiū n. draco semper').found).toBe(true);
    expect(quoteCheck('solo & [another picture] ♁', 'cum ☿ solo &  [another picture] ♁, der').found).toBe(true);
  });
  it('fails a quote that is not on the page, checks ellipsis parts in order', () => {
    expect(quoteCheck('Pelicanum vocant … ad avis figuram', 'quod Pelicanum vocant, quod ad avis Pelicani figuram').found).toBe(false);
    expect(quoteCheck('Pelicanum vocant … ad avis Pelicani', 'quod Pelicanum vocant, quod ad avis Pelicani figuram').found).toBe(true);
    expect(quoteCheck('ad avis … Pelicanum vocant', 'quod Pelicanum vocant, quod ad avis Pelicani figuram').found).toBe(false);
  });
  it('keeps Han, Greek and Hebrew', () => {
    expect(quoteCheck('天地之道', '夫天地之道，陰陽而已').found).toBe(true);
    expect(quoteCheck('λόγος', 'ἐν ἀρχῇ ἦν ὁ λόγος').found).toBe(true);
    expect(quoteCheck('בראשית', 'בְּרֵאשִׁית בָּרָא').found).toBe(true);
  });
  it('returns null for a quote that folds to nothing, and marks a short one', () => {
    expect(quoteCheck('…', 'anything').found).toBeNull();
    expect(quoteCheck('Fig', 'Fig. 3')).toEqual({ found: true, short: true });
  });
});
