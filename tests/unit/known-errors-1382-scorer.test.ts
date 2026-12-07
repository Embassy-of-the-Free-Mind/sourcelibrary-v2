import { describe, it, expect } from 'vitest';
// @ts-expect-error untyped .mjs
import { rightReading, itemProbe, scoreItem, cleanPageScore, fold } from '../../scripts/eval/known-errors-1382/lib.mjs';

/**
 * #1382: the known-errors scorer. Each test pins one outcome the instrument's numbers rest on: a read that has the right
 * reading at the spot is `fixed`, one with the known wrong reading again is `repeated`, a third reading is `other`, a
 * read without the passage is `missing`. The texts are made up for the test (no item of the set appears here, sealed or
 * open). Negative control, run 2026-11-30: swapping scoreItem's fixed/repeated comparison turned 4 of these 8 tests red
 * (fixed, repeated, other, Chinese); restored, 8/8 green.
 */
const LATIN = 'Quod si aliquis dicat materiam primam esse corpus, respondeo quod non est corpus sed potentia ad omnia corpora, ut docet Aristoteles in libro primo Physicorum, et hoc probatur multis rationibus.';
const judged = LATIN.replace('potentia', 'potcntia');   // the engine's misreading the check found
const what = "The scan reads 'potentia', not 'potcntia'.";

function probeOf(text: string, quote: string, w: string, script = 'latin') {
  const item = rightReading(quote, w, script);
  expect(item.ok).toBe(true);
  return itemProbe(item, text, script);
}

describe('known-errors-1382 scorer', () => {
  const probe = probeOf(judged, 'sed potcntia ad', what);

  it('extracts the right reading and finds the quote once in the judged text', () => {
    expect(probe.found).toBe(1);
    expect(probe.core_wrong).toBe('potcntia');
    expect(probe.core_right).toBe('potentia');
  });

  it('a read with the right reading is fixed', () => {
    expect(scoreItem(probe, LATIN, 'latin').outcome).toBe('fixed');
  });

  it('a read with the known wrong reading again is repeated', () => {
    expect(scoreItem(probe, judged, 'latin').outcome).toBe('repeated');
  });

  it('a third reading at the spot is other; folding conventions are not errors', () => {
    expect(scoreItem(probe, LATIN.replace('potentia', 'potestas'), 'latin').outcome).toBe('other');
    // long s, u/v and case fold away: still fixed
    expect(scoreItem(probe, LATIN.replace('sed potentia', 'ſed POTENTIA').replace('Physicorum', 'Phyſicorum'), 'latin').outcome).toBe('fixed');
  });

  it('a read without the passage is missing, an empty one unjudgeable', () => {
    expect(scoreItem(probe, 'Capitulum secundum de elementis et qualitatibus eorum, quae sunt calidum frigidum humidum siccum.', 'latin').outcome).toBe('missing');
    expect(scoreItem(probe, '', 'latin').outcome).toBe('unjudgeable');
  });

  it('a quote found twice is dropped', () => {
    const twice = `${judged} ${judged}`;
    expect(itemProbe(rightReading('sed potcntia ad', what, 'latin'), twice, 'latin').found).toBe(2);
  });

  it('scores Chinese characters, without the Latin fold', () => {
    const zh = '天地之道其猶張弓與高者抑之下者舉之有餘者損之不足者補之天之道損有餘而補不足人之道則不然';
    const bad = zh.replace('張弓', '長弓');
    const p = probeOf(bad, '其猶長弓與', 'The scan has 張, not 長.', 'cjk');
    expect(p.core_right).toBe('張');
    expect(scoreItem(p, zh, 'cjk').outcome).toBe('fixed');
    expect(scoreItem(p, bad, 'cjk').outcome).toBe('repeated');
    expect(fold('ſed', 'latin')).toBe('sed');
  });

  it('new errors on a clean page: identical read has CER 0, an empty read is broken', () => {
    expect(cleanPageScore(LATIN, LATIN, 'latin')).toMatchObject({ cer: 0, broken: false });
    expect(cleanPageScore(LATIN, '', 'latin').broken).toBe(true);
    expect(cleanPageScore(LATIN, LATIN.slice(0, 40), 'latin').broken).toBe(true);
  });
});
