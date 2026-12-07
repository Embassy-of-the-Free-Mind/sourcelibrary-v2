import { describe, expect, it } from 'vitest';
import { markQuote, quotedWords, QUOTED, UNQUOTED } from '../../scripts/articles/article-epub/quotes';

// The cases are the shapes met on the first two article EPUBs (2026-11-12): the page texts are cut down from
// the cited pages, the quotations are the essays' own.
const underlined = (html: string) => [...html.matchAll(/<span class="quoted"[^>]*>([^<]*)<\/span>/g)].map((m) => m[1]);

describe('markQuote: the words an essay quotes, underlined on the page it cites', () => {
  it('underlines a quotation that stands on the page, whatever the punctuation and case', () => {
    const page = '<p>They trade “by signs, hand to hand”, and the Lanj do not wear clothes.</p>';
    const r = markQuote(page, 'By signs, hand to hand', 'q-1');
    expect(r.found).toBe(r.total);
    expect(underlined(r.html)).toEqual(['by signs, hand to hand']);
    expect(r.html).toContain('<span class="quoted" id="q-1">');
  });

  it('runs across a note mark the essay left out, as one underline', () => {
    const page = '<p>Sulayman the Merchant mentioned that most Chinese ships carry d from Basra and Oman, and between them e is Siraf. This is due to the waves.</p>';
    const r = markQuote(page, 'Sulayman the Merchant mentioned that most Chinese ships carry from Basra and Oman, and between them is Siraf.', 'q-2');
    expect(r.found).toBe(r.total);
    expect(underlined(r.html)).toEqual(['Sulayman the Merchant mentioned that most Chinese ships carry d from Basra and Oman, and between them e is Siraf']);
  });

  it('steps over a heading the essay skipped, and leaves the heading alone', () => {
    const page = '<p>The sea of China is not traveled except in Chinese ships. Let us mention their order.</p><p class="srchead">Description of the Chinese Ships</p><p>The Chinese ships are of three kinds: the large ones are called Junūt.</p>';
    const r = markQuote(page, 'The sea of China is not traveled except in Chinese ships. Let us mention their order. The Chinese ships are of three kinds', 'q-3');
    expect(r.found).toBe(r.total);
    expect(underlined(r.html)).toEqual(['The sea of China is not traveled except in Chinese ships. Let us mention their order', 'The Chinese ships are of three kinds']);
    expect(r.html).toContain('<p class="srchead">Description of the Chinese Ships</p>');
  });

  it('follows a quotation the essay cut with an ellipsis or opened with a bracketed word', () => {
    const page = '<p>From Khanfu to Khanju is a journey of eight days, and it contains the same as Khanfu. In every port of the ports of China there is a great river that ships enter.</p>';
    const r = markQuote(page, '[And] from Khanfu to Khanju is a journey of eight days … there is a great river that ships enter', 'q-4');
    expect(r.found).toBe(r.total);
    expect(underlined(r.html)).toHaveLength(2);
  });

  it('does not chase a small word down the page: a lone "the" further on is not the quotation', () => {
    // Solinus p. 79: the essay has "fear the false", the page "fear false". Taking the next "the" on the page
    // underlined it alone and lost "false. We shall therefore" behind it.
    const page = '<p>But let no one fear false things here. We shall therefore speak of the Hyperboreans, of whom the poets tell.</p>';
    const r = markQuote(page, 'let no one fear the false. We shall, therefore, speak of the Hyperboreans.', 'q-9');
    expect(underlined(r.html)).toEqual(['let no one fear false', 'We shall therefore speak of the Hyperboreans']);
  });

  it('keeps the markup well formed when the quotation crosses a tag', () => {
    const page = '<p>the best musk comes <em>by sea</em> from Khanfu, the great city</p>';
    const r = markQuote(page, 'musk comes by sea from Khanfu', 'q-5');
    expect(r.html).toBe('<p>the best <span class="quoted" id="q-5">musk comes </span><em><span class="quoted">by sea</span></em><span class="quoted"> from Khanfu</span>, the great city</p>');
  });

  it('never cuts an entity in two', () => {
    const page = '<p>the people of ‘Omán &amp; of Síráf, who are in the habit of navigating</p>';
    const r = markQuote(page, 'of ‘Omán & of Síráf, who are in the habit', 'q-6');
    expect(r.found).toBe(r.total);
    expect(r.html).toContain('&amp;');
  });

  it('underlines nothing when the page does not carry the quotation', () => {
    const page = '<p>Of the island of Hormuz, and of the trade of the Portuguese in the city.</p>';
    const r = markQuote(page, 'that souls do not perish, but after death pass to others', 'q-7');
    expect(r.found).toBe(0);
    expect(r.html).toBe(page);
  });

  it('holds a link’s plain wording to the whole phrase: a shared phrase is not the passage', () => {
    const page = '<p>There are nineteen stones in the cell, and thirty in the outer circle.</p>';
    // 19 of the 28 letters stand on the page (68%, the share measured on Hyperborea): over the bar for words in
    // quotation marks, which is why a paraphrase is held to the higher one.
    expect(markQuote(page, 'nineteen stones in the inner oval', 'q-8', QUOTED).found).toBe(19);
    expect(markQuote(page, 'nineteen stones in the inner oval', 'q-8', UNQUOTED).found).toBe(0);
    expect(markQuote(page, 'nineteen stones in the cell', 'q-8', UNQUOTED).found).toBeGreaterThan(0);
  });
});

describe('quotedWords: the part of a link’s text that is quotation', () => {
  it('takes what stands inside the quotation marks, and drops the essay’s words between them', () => {
    expect(quotedWords('“out of wax and feathers,” was “sent to the Hyperboreans by Apollo.”'))
      .toBe('out of wax and feathers, … sent to the Hyperboreans by Apollo.');
  });
  it('takes text without quotation marks whole', () => {
    expect(quotedWords('Book of Roads and Kingdoms')).toBe('Book of Roads and Kingdoms');
  });
});
