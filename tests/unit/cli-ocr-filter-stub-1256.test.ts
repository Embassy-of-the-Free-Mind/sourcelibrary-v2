import { describe, it, expect } from 'vitest';
// @ts-expect-error plain .mjs helper
import { ocrReadProblem, isFilterStub } from '../../scripts/lib/cli-chatter.mjs';

const head = '<scan-quality>good</scan-quality>\n<language>English</language>\n<script>printed</script>\n<page-type>text</page-type>\n';
const body = 'touch as before; he also longs, desires, craves, thinks, reflects, is stirred, loves, wills, as before; and one who takes delight in studies, reads and writes as before. In a word, when a man passes from one life into the other, or from one world into the other, it is like passing from one place into another.';

// #1256: stubs agy returned (shapes from page_revisions, 2026-11), which cli-ocr apply wrote as page text.
describe('filter stub (#1256)', () => {
  it('refuses a header plus a filter <warning> and no body', () => {
    const a = `${head}<header>IN AMERICA</header>\n<page-num>23</page-num>\n<warning>This page cannot be transcribed due to automated content filter restrictions concerning text resembling copyrighted publications.</warning>`;
    const b = `${head}<page-num>52</page-num>\n<warning>Page text cannot be transcribed: automated content safety filter restricts reproduction of this passage due to similarity to copyrighted modern editions.</warning>\n<meta>catchword: they</meta>\n<vocab>New-England, Indians, Religion</vocab>`;
    const c = `${head}<page-num>421</page-num>\n<warning>The English translation on this page cannot be reproduced (content safety).</warning>`;
    for (const t of [a, b, c]) expect(ocrReadProblem(t)).toBe('filter stub');
  });
  it('refuses a stub that keeps only margins and <unclear> placeholders', () => {
    const t = `${head}<page-num>7</page-num>\n<warning>Verbatim body text omitted due to automated recitation filter restrictions on published historical editions.</warning>\n<unclear>8 lines of text, not transcribed</unclear>\n<margin>4.\n1 Sam. 15. 30.\nGal. 5. 26.</margin>\n<unclear>15 lines of text, not transcribed</unclear>`;
    expect(isFilterStub(t)).toBe(true);
  });
  it('refuses the shorter shapes: "can\'t", "blocked"', () => {
    expect(isFilterStub(`${head}<warning>This page can't be transcribed because of a recitation filter.</warning>`)).toBe(true);
    expect(isFilterStub(`${head}<warning>Transcription blocked by the recitation filter.</warning>`)).toBe(true);
  });
  it('passes a short real page whose warning is about the page (a copyright line, a scanner filter)', () => {
    expect(ocrReadProblem(`${head}<warning>Library stamp over the copyright line; one line could not be read.</warning>\nPrinted in Great Britain. All rights reserved.`)).toBeNull();
    expect(ocrReadProblem(`${head}<warning>Heavy red scanner filter; the caption is unable to be read.</warning>\n<image-desc>Plate: a river god.</image-desc>`)).toBeNull();
  });
  it('does not take a longer tag for a placeholder (<margin-note> is body)', () => {
    expect(isFilterStub(`${head}<warning>Verbatim text omitted due to the recitation filter.</warning>\n<margin-note>a</margin-note> ${body} <margin>x</margin>`)).toBe(false);
  });
  it('passes a real read: prose saying "cannot be reproduced", a non-filter warning, or a warning beside a full body', () => {
    expect(ocrReadProblem(`${head}<page-num>98</page-num>\ning that the symptoms cannot be reproduced in healthy persons except by the aid of suggestion. ${body}`)).toBeNull();
    expect(ocrReadProblem(`${head}<warning>Bottom third of the page is torn away.</warning>\n${body}`)).toBeNull();
    expect(ocrReadProblem(`${head}<warning>Copyright notice of the 1912 edition printed at foot.</warning>\n${body}`)).toBeNull();
    expect(isFilterStub(`${head}<warning>Two lines could not be transcribed because of a content filter.</warning>\n${body}`)).toBe(false);
  });
});
