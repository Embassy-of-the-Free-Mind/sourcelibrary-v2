/**
 * The quote surface serves the page's words, not the translator model's commentary (#8567).
 *
 * A member's research assistant quoted "those who have a free spirit those who claim spiritual
 * freedom as an excuse to ignore all moral laws" from Theologia Deutsch 1523, scan 62: the second
 * half is the model's definition of the term, written as `<term>…</term> <gloss>…</gloss>`, and
 * `get_quote` handed it over inside the "verbatim, ready to quote" translation. The reader already
 * hides it with notes off (#5895, #5942); the quote path now uses the same split.
 */
import { describe, it, expect } from 'vitest';
import { resolveQuoteText, EDITORIAL_NOTES_NOTE, PAGE_MARKS_NOTE } from '@/lib/quote-text';
import type { Page } from '@/lib/types';

const page = (translation: string, ocr = 'menschen/ die ordnung vnd gesetz'): Page =>
  ({ id: 'p1', book_id: 'b1', page_number: 62, ocr: { data: ocr }, translation: { data: translation } } as unknown as Page);

describe('resolveQuoteText: model commentary leaves the quotable text', () => {
  it('moves a model definition after a <term> out of the text (the Theologia Deutsch case)', () => {
    const q = resolveQuoteText(page(
      'And the others, those who have a <term>free spirit</term> <gloss>those who claim spiritual freedom as an excuse to ignore all moral laws</gloss>, say in mockery that they deal with it.'
    ), 'b1', 'en', { mark: false });
    expect(q?.source).toBe('translation');
    expect(q?.text).not.toMatch(/excuse to ignore all moral laws/);
    expect(q?.text).toMatch(/free spirit/);
    expect(q?.text).toMatch(/say in mockery/);
    expect(q?.editorial?.some((e) => /excuse to ignore all moral laws/.test(e.body))).toBe(true);
  });

  it('moves an explanatory <note> out and keeps it, labelled, with its anchor', () => {
    const q = resolveQuoteText(page(
      'This, as it seems, would not be the turning over of a shell <note>a reference to an ancient game of heads or tails</note>, but a turning of the soul.'
    ), 'b1', 'en', { mark: false });
    expect(q?.text).not.toMatch(/heads or tails/);
    expect(q?.text).toMatch(/turning over of a shell/);
    expect(q?.text).toMatch(/turning of the soul/);
    const n = q?.editorial?.find((e) => /heads or tails/.test(e.body));
    expect(n).toBeTruthy();
    expect(n?.anchor).toMatch(/shell/);
  });

  it('never files a page mark as commentary: a margin note is on the page (it goes to pageMarks, v3#594)', () => {
    const q = resolveQuoteText(page('<margin>Of the free spirit</margin>\n\nThe body text of the page.'), 'b1', 'en', { mark: false });
    expect(q?.text).toBe('The body text of the page.');
    expect(q?.pageMarks).toEqual([{ kind: 'margin', text: 'Of the free spirit', after: null }]);
    expect(q?.editorial).toBeUndefined();
  });

  it('leaves plain text untouched and adds no editorial field', () => {
    const q = resolveQuoteText(page('A page with no commentary at all.'), 'b1', 'en', { mark: false });
    expect(q?.text).toBe('A page with no commentary at all.');
    expect(q?.editorial).toBeUndefined();
  });

  it('never empties a page made only of commentary', () => {
    const q = resolveQuoteText(page('<note>A woodcut of a pelican.</note>'), 'b1', 'en', { mark: false });
    expect(q?.text.length).toBeGreaterThan(0);
  });

  it('tells callers not to quote the commentary', () => {
    expect(EDITORIAL_NOTES_NOTE).toMatch(/Do not put it inside quotation/);
  });
});

/**
 * #594: the scored research-agent run on server 4.14.0 marked three quotes "not found". Two were
 * the agent rightly leaving out a gloss the translator had written, which get_quote still served
 * inside the text. The third page has a gloss of neither shape, and that one stays.
 */
describe('resolveQuoteText: a translator gloss known by its form leaves the text (#594)', () => {
  const quote = (translation: string) => resolveQuoteText(page(translation), 'b1', 'en', { mark: false });

  it('lifts a gloss nested inside a term chip (Paracelsus, Metamorphosis 1584, scan 50)', () => {
    const q = quote(
      'Mercury, however, is the <term>spirit<gloss>Latin: spiritus.</gloss></term>; the Sulfur\nis the <term>soul<gloss>Latin: anima.</gloss></term>; Salt is the <term>body<gloss>Latin: corpus.</gloss></term>.',
    );
    expect(q?.text).toBe('Mercury, however, is the spirit; the Sulfur\nis the soul; Salt is the body.');
    expect(q?.editorial).toEqual([
      { type: 'gloss-model', anchor: 'spirit', body: 'Latin: spiritus.' },
      { type: 'gloss-model', anchor: 'soul', body: 'Latin: anima.' },
      { type: 'gloss-model', anchor: 'body', body: 'Latin: corpus.' },
    ]);
  });

  it('keeps the words of a chip around a nested gloss', () => {
    const q = quote('as in law <term>si sortem <gloss>if the principal</gloss> debitor</term> it is held.');
    expect(q?.text).toBe('as in law si sortem debitor it is held.');
    expect(q?.editorial).toEqual([{ type: 'gloss-model', anchor: 'si sortem debitor', body: 'if the principal' }]);
  });

  it('empties a chip that holds two glosses', () => {
    const q = quote('the <term>anima <gloss>soul</gloss> mundi <gloss>of the world</gloss></term> moves all.');
    expect(q?.text).toBe('the anima mundi moves all.');
    expect(q?.editorial?.map((e) => e.body).sort()).toEqual(['of the world', 'soul']);
  });

  it('lifts a gloss that opens with the model\'s own label (Galatinus, De arcanis 1550, scan 71)', () => {
    const q = quote(
      'And for this reason it says, שמע <gloss>original Hebrew: Shema, meaning "Hear"</gloss>, that is: gather, O Israel, this Father, Son, and Holy Spirit.',
    );
    expect(q?.text).toBe('And for this reason it says, שמע, that is: gather, O Israel, this Father, Son, and Holy Spirit.');
    expect(q?.editorial).toEqual([{ type: 'original', anchor: 'it says, שמע', body: 'original Hebrew: Shema, meaning "Hear"' }]);
  });

  it('keeps a gloss with neither shape: the leaf may carry it (Arcangelo da Borgonovo 1557, scan 217)', () => {
    const q = quote(
      'the first three letters of this great name <term>Yod</term> י, <term>He</term> ה, <term>Vav</term> ו <gloss>יהו</gloss> signify three <term>midot</term>',
    );
    expect(q?.text).toMatch(/ו <gloss>יהו<\/gloss> signify three/);
    expect(q?.editorial).toBeUndefined();
  });

  it('keeps a printed gloss whose first words only look like a label', () => {
    const q = quote('The text <gloss>Note well: this is the reading of the old copies</gloss> continues.');
    expect(q?.text).toMatch(/<gloss>Note well: this is the reading/);
  });

  it('puts a lifted gloss in page order among the notes', () => {
    const q = quote(
      'First <note>note one</note> then <term>Lyaeus<gloss>Latin: Lyaeus</gloss></term> and credo <gloss>original: "credo"</gloss> and last <note>note two</note> here.',
    );
    expect(q?.editorial?.map((e) => e.body)).toEqual(['note one', 'Latin: Lyaeus', 'original: "credo"', 'note two']);
    expect(q?.text).toBe('First then Lyaeus and credo and last here.');
  });

  it('keeps page order when a labelled gloss follows chip glosses closely', () => {
    const q = quote(
      'The <term>sal<gloss>a long explanation of salt as the body of things</gloss></term> and <term>sulphur<gloss>soul</gloss></term> and credo <gloss>original: "credo"</gloss>.',
    );
    expect(q?.editorial?.map((e) => e.body)).toEqual(['a long explanation of salt as the body of things', 'soul', 'original: "credo"']);
  });
});

/**
 * #594: get_quote text is what a caller copies verbatim, and on 82% of translated pages it carried
 * tags, some mid-sentence. The words of the page's marks now stand beside the text, each labelled.
 */
describe('resolveQuoteText: the page\'s marks stand beside the running text (#594)', () => {
  const quote = (translation: string) => resolveQuoteText(page(translation), 'b1', 'en', { mark: false });

  it('takes a line number out of the middle of a sentence (Seneca, scan 82)', () => {
    const q = quote('so that it may shatter the <margin>35</margin> solid bodies of the earth.');
    expect(q?.text).toBe('so that it may shatter the solid bodies of the earth.');
    expect(q?.pageMarks).toEqual([{ kind: 'margin', text: '35', after: 'may shatter the' }]);
  });

  it('lists running head, page number, signature and catchword by kind', () => {
    const q = quote('<header>BOOK II</header>\n<page-num>28</page-num>\n\nand of their interpretations, to show the true proportions.\n\n<sig>B2r</sig>\n<catchword>Now</catchword>');
    expect(q?.text).toBe('and of their interpretations, to show the true proportions.');
    expect(q?.pageMarks?.map((m) => [m.kind, m.text])).toEqual([
      ['header', 'BOOK II'], ['page_number', '28'], ['signature', 'B2r'], ['catchword', 'Now'],
    ]);
  });

  it('reads a mark inside a mark: a page number set in the running head', () => {
    const q = quote('<header><page-num>12</page-num> OF SALT</header>\n\nSalt is the body.');
    expect(q?.text).toBe('Salt is the body.');
    expect(q?.pageMarks?.map((m) => [m.kind, m.text])).toEqual([['page_number', '12'], ['header', 'OF SALT']]);
  });

  it('keeps an uncertain reading and an insertion in the sentence, and says they are there', () => {
    const q = quote('He gave it to <unclear>Rudolph</unclear> the <insert>second</insert> emperor.');
    expect(q?.text).toBe('He gave it to Rudolph the second emperor.');
    expect(q?.pageMarks).toEqual([
      { kind: 'unclear', text: 'Rudolph', after: 'gave it to', in_text: true },
      { kind: 'insert', text: 'second', after: 'to Rudolph the', in_text: true },
    ]);
  });

  it('keeps every letter of a running head whose page number follows two spaces', () => {
    // The inner mark's trim once reached back past the head's opening and cost it a letter.
    const leaf = '<language>English</language>\nSalt is surely the body.  <header><page-num>12</page-num> OF SALT</header>\n\nIt is the body of all things.';
    const q = resolveQuoteText(page('', leaf), 'b1', 'en', { mark: false });
    expect(q?.text).toBe('Salt is surely the body.\n\nIt is the body of all things.');
    expect(q?.pageMarks?.map((m) => [m.kind, m.text])).toEqual([['page_number', '12'], ['header', 'OF SALT']]);
  });

  it('does not call an uncertain reading "in the text" when it left with its margin note', () => {
    // A transcription keeps the nesting (the translation parser flattens a margin note first).
    const leaf = '<language>English</language>\nSalt is surely <margin>see <unclear>Geber</unclear></margin> the body of all things.';
    const q = resolveQuoteText(page('', leaf), 'b1', 'en', { mark: false });
    expect(q?.source).toBe('ocr_original');
    expect(q?.text).toBe('Salt is surely the body of all things.');
    expect(q?.pageMarks).toEqual([
      { kind: 'unclear', text: 'Geber', after: 'see' },
      { kind: 'margin', text: 'see Geber', after: 'Salt is surely' },
    ]);
  });

  it('unwraps a term chip inside a margin note', () => {
    const q = quote('<margin>Of <term>sal</term></margin> Salt is the body.');
    expect(q?.text).toBe('Salt is the body.');
    expect(q?.pageMarks).toEqual([{ kind: 'margin', text: 'Of sal', after: null }]);
  });

  it('never fuses two words when a mark stood between them without spaces', () => {
    expect(quote('shatter the<margin>35</margin>solid bodies')?.text).toBe('shatter the solid bodies');
  });

  it('turns a column seam into a paragraph break', () => {
    const q = quote('and this was that of Jehu, and David\n\n<column-break/>\n\nbefore the King of Gath.');
    expect(q?.text).toBe('and this was that of Jehu, and David\n\nbefore the King of Gath.');
    expect(q?.pageMarks).toBeUndefined();
  });

  it('leaves the tags in when a margin was closed before its note (#3698)', () => {
    // The empty pair and the stray closer are already gone by the time the text is served (older
    // behaviour, #3698). What this pins: such a page is not then passed off as clean running text.
    const q = quote('<margin></margin>a note on salt</margin> Salt is the <term>body</term>.');
    expect(q?.text).toMatch(/<term>body<\/term>/);
    expect(q?.pageMarks).toBeUndefined();
  });

  it('leaves the tags in when a tag is never closed', () => {
    const q = quote('Salt is the <term>body</term>. <margin>of salt');
    expect(q?.text).toMatch(/<term>body<\/term>\. <margin>of salt/);
    expect(q?.pageMarks).toBeUndefined();
  });

  it('still lifts the commentary of a page whose marks do not pair up', () => {
    const q = quote('Salt <note>the body of things</note> is fixed. <margin>of salt');
    expect(q?.text).not.toMatch(/the body of things/);
    expect(q?.editorial?.map((e) => e.body)).toEqual(['the body of things']);
    expect(q?.pageMarks).toBeUndefined();
  });

  it('serves a page that is nothing but marks as stored, never empty', () => {
    const q = quote('<header>IN C. PLINII.</header>\n<sig>D.i.</sig>');
    expect(q?.text).toBe('<header>IN C. PLINII.</header>\n<sig>D.i.</sig>');
    expect(q?.pageMarks).toBeUndefined();
  });

  it('lifts the marks and the commentary of one page together', () => {
    const q = quote('<header>OF SALT</header>\n\nSalt <note>the body of things</note> is fixed <margin>Nota</margin> in the fire.');
    expect(q?.text).toBe('Salt is fixed in the fire.');
    expect(q?.editorial?.map((e) => e.body)).toEqual(['the body of things']);
    expect(q?.pageMarks?.map((m) => [m.kind, m.text, m.after])).toEqual([['header', 'OF SALT', null], ['margin', 'Nota', 'Salt is fixed']]);
  });

  it('tells callers how to quote a mark, and what a gloss left in the text is', () => {
    expect(PAGE_MARKS_NOTE).toMatch(/Do not join them into a sentence of the body text/);
    expect(PAGE_MARKS_NOTE).toMatch(/<gloss>/);
  });
});
