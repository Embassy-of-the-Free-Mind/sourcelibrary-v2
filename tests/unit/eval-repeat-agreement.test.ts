// Test-retest pairing over the evaluation store (#2151 part 3): scripts/eval/store/repeat-agreement.mjs.
import { describe, it, expect } from 'vitest';
// @ts-expect-error -- plain .mjs module
import { repeatPairs, agreement, roundOf, isRepeat } from '../../scripts/eval/store/repeat-agreement.mjs';

const J = { instrument: 'route-judge-6740 judgePrompt', model: 'claude-opus-5-5' };
const row = (o: Record<string, unknown>) => ({ task: 'ocr', judge: J, rep: 0, judged_at: '2026-12-01', ...o });
const v = (serious: boolean, fidelity = serious ? 2 : 5) => ({ serious, accept: !serious, fidelity });

describe('repeat agreement', () => {
  it('folds a paired-fifths repeat run onto its uniform run and spots both kinds of repeat', () => {
    expect(roundOf({ test_id: 'qa:pf:x-repeat' })).toBe('qa:pf:x-uniform');
    expect(isRepeat({ test_id: 'qa:pf:x-repeat', rep: 0 })).toBe(true);
    expect(isRepeat({ test_id: 't', rep: 1 })).toBe(true);
    expect(isRepeat({ test_id: 't', rep: 0 })).toBe(false);
  });

  it('pairs only the same text, and prefers the first judgment from the same round', () => {
    const rows = [
      row({ test_id: 't', page_id: 'p1', text_hash: 'a', verdict: v(false) }),
      row({ test_id: 'sibling', page_id: 'p1', text_hash: 'a', verdict: v(true), judged_at: '2026-11-01' }),
      row({ test_id: 't', page_id: 'p1', text_hash: 'a', verdict: v(false), rep: 1, judged_at: '2026-12-10' }),
      row({ test_id: 't', page_id: 'p2', text_hash: 'b', verdict: v(true) }),
      row({ test_id: 't', page_id: 'p2', text_hash: 'OTHER', verdict: v(true), rep: 1 }), // a different text: not a repeat
    ];
    const pairs = repeatPairs(rows);
    expect(pairs).toHaveLength(1);
    expect(pairs[0][0].test_id).toBe('t'); // same round, though the sibling is older
  });

  it('falls back to the same instrument\'s first judgment under another test id, never another instrument\'s', () => {
    const rows = [
      row({ test_id: 'sibling', page_id: 'p1', text_hash: 'a', verdict: v(true) }),
      row({ test_id: 'other-judge', page_id: 'p1', text_hash: 'a', verdict: v(false), judge: { instrument: 'x' } }),
      row({ test_id: 't', page_id: 'p1', text_hash: 'a', verdict: v(true), rep: 1 }),
    ];
    const pairs = repeatPairs(rows);
    expect(pairs).toHaveLength(1);
    expect(pairs[0][0].test_id).toBe('sibling');
  });

  it('reports observed agreement and kappa', () => {
    const mk = (a: boolean, b: boolean, i: number) => [row({ page_id: `p${i}`, text_hash: 'h', verdict: v(a) }), row({ page_id: `p${i}`, text_hash: 'h', verdict: v(b), rep: 1 })];
    const pairs = [mk(true, true, 1), mk(true, true, 2), mk(false, false, 3), mk(false, false, 4), mk(true, false, 5)];
    const a = agreement(pairs);
    expect(a.pairs).toBe(5);
    expect(a.serious.agree).toBe(0.8);
    expect(a.serious.kappa).toBeCloseTo(0.615, 2);
    expect(a.fidelity.n).toBe(5);
  });
});
