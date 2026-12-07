import { describe, it, expect } from 'vitest';
import { anchors, orderAgrees } from '@/components/reader-v2/useBlockPairing';

// #1283: the reader pairs a transcription block with the English block at the
// same position, and only when the two lists run in the same order. Fixtures
// are cut from Ortelius, Theatrum orbis terrarum (1584): p.32 (aligned) and
// p.12 (the English carries one extra block at the top, so every block after
// it sits one place lower than its Latin).

describe('anchors', () => {
  it('keeps capitalised names and multi-digit numbers, folding early-print spelling', () => {
    const a = anchors('AMERICA SIVE INDIA NOVA. Anno 1492. et Iapon, ſine VLTRA');
    expect(a.has('america')).toBe(true);
    expect(a.has('1492')).toBe(true);
    expect(a.has('ultra')).toBe(true);
    expect(a.has('et')).toBe(false); // short, lower case
  });
});

describe('orderAgrees', () => {
  const latin = ['SCOTIAE TABVLA.', 'HIBERNIAE PARS In hoc Lemania.', 'MERIDIES.', 'ORCADES INSVLAE The iles of Orknay.', 'Vararis æstus. Murray fyrth.'];
  const english = ['SCOTIAE TABVLA MAP OF SCOTLAND.', 'PART OF IRELAND In this Lemania referred', 'SOUTH.', 'ORKNEY ISLANDS. Orcades insulae', 'Murray Firth Vararis æstus.'];

  it('pairs lists whose names fall at the same positions', () => {
    expect(orderAgrees(latin, english)).toBe(true);
  });

  it('refuses lists of equal length that are shifted by one', () => {
    const shiftedEnglish = ['THE WHOLE WORLD', ...english.slice(0, -1)];
    expect(orderAgrees(latin, shiftedEnglish)).toBe(false);
  });

  it('refuses lists of different length', () => {
    expect(orderAgrees(latin, english.slice(1))).toBe(false);
  });

  it('pairs by count alone when no name occurs on both sides', () => {
    expect(orderAgrees(['Septentrio.', 'Meridies.'], ['North.', 'South.'])).toBe(true);
  });

  it('tolerates one stray name against many in place', () => {
    const a = ['TARTARIA', 'CHINA', 'PERSIA', 'ARABIA', 'Top Right (Near Japan): Vbi'];
    const b = ['TARTARIA', 'CHINA', 'PERSIA', 'ARABIA', 'Where'];
    expect(orderAgrees([...a, 'JAPON Insula'], [...b, 'JAPAN Island'])).toBe(true);
  });
});
