import { describe, expect, it } from 'vitest';
import { containment, fold, probes, quoteKey } from '../../scripts/articles/find-our-page.mjs';

describe('find-our-page matching', () => {
  it('treats an old printer\'s spellings as the same word', () => {
    expect(fold('Iuuenis ſapiens, uſque')).toBe(fold('juvenis sapiens usque'));
    expect(fold('λόγος')).toBe(fold('ΛΟΓΟΣ'));
  });
  it('scores the page that prints the words, across line breaks, and not another page', () => {
    const q = '父不慈則子不孝，兄不友則弟不恭';
    expect(containment(q, '也是\n以父不慈則子不孝兄不友則弟不恭夫不義則婦不\n順矣')).toBe(1);
    expect(containment(q, '夫聖賢之書教人誠孝慎言檢迹立身揚名亦已備矣')).toBeLessThan(0.3);
    expect(containment('Non dubito quin citius patrem imitatus sit', 'Arma virumque cano Troiae qui primus ab oris')).toBeLessThan(0.3);
    expect(containment('', 'anything')).toBe(0);
  });
  it('asks with several stretches of a long quotation', () => {
    expect(probes('one two three')).toEqual(['one two three']);
    expect(probes(Array.from({ length: 30 }, (_, i) => `w${i}`).join(' '))).toHaveLength(3);
    expect(probes('父不慈則子不孝，兄不友則弟不恭')).toEqual(['父不慈則子不孝', '兄不友則弟不恭']);
  });
  it('makes the key conceptual-histories tools/outside_links.py makes', () => {
    // Python: key('Iuuenis ſapiens, 父不慈') — change one folding and this fails, not every lookup silently.
    expect(quoteKey('Iuuenis ſapiens, 父不慈')).toBe('68d17faeb7044ff4');
    expect(quoteKey('Iuuenis ſapiens, 父不慈')).not.toBe(quoteKey('Iuuenis sapiens, 父慈'));
  });
});
