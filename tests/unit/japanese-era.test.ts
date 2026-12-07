/**
 * Japanese era dates → CE (scripts/lib/japanese-era.mjs, #867). The NIJL importer bins books into
 * half-century squares from these years, so a wrong era start or a guessed date puts a book in the
 * wrong square. The refusals matter as much as the conversions: a period or a range is not a date.
 */
import { describe, it, expect } from 'vitest';
// @ts-ignore -- plain .mjs
import { parseJapaneseCatalogueDate, parseEraYearNumber, JAPANESE_ERAS } from '../../scripts/lib/japanese-era.mjs';

describe('parseJapaneseCatalogueDate', () => {
  it.each([
    ['文明１８', 1486],
    ['康正１', 1455],
    ['永正１２', 1515],
    ['大永５', 1525],
    ['元亀２', 1571],
    ['元和元', 1615],
    ['天正十八年', 1590],
    ['慶長２', 1597],
    ['正保３', 1646],
    ['寛永二十', 1643],
    ['明應２', 1493],
    ['1600', 1600],
    // The late eras added for the #1505 bulk pull (before, every 文化/文政/天保 date was refused).
    ['享保１', 1716],
    ['寛政１２', 1800],
    ['文化１１', 1814],
    ['文政５', 1822],
    ['天保１４', 1843],
    ['嘉永１', 1848],
    ['慶応４', 1868],
    ['慶應３', 1867],
    ['寬政１２', 1800],
  ])('%s → %i', (raw, year) => {
    expect(parseJapaneseCatalogueDate(raw).year).toBe(year);
  });

  it('accepts a cataloguer-supplied bracketed date and says so', () => {
    const r = parseJapaneseCatalogueDate('［天文１６］');
    expect(r.year).toBe(1547);
    expect(r.bracketed).toBe(true);
  });

  it.each([
    ['長禄年間', 'era-without-year'],
    ['慶長・元和', 'range'],
    ['江戸', 'unknown-era:江戸'],
    ['〔江戸〕', 'unknown-era:江戸'],
    ['文明３０', 'year-beyond-era:文明30'],
    // A Qing reign title (嘉慶 1796-1820) is not the Japanese 嘉慶 (1387-1389); its length refuses it.
    ['嘉慶１３', 'year-beyond-era:嘉慶13'],
    ['天正頃', 'approximate'],
    ['', 'empty'],
  ])('refuses %s (%s)', (raw, reason) => {
    const r = parseJapaneseCatalogueDate(raw);
    expect(r.year).toBeNull();
    expect(r.reason).toBe(reason);
  });

  it('Northern Court eras are in order (the Southern Court list follows them)', () => {
    const north = JAPANESE_ERAS.slice(0, JAPANESE_ERAS.findIndex((e: { name: string }) => e.name === '正平'));
    expect(north.length).toBeGreaterThan(40);
    for (let i = 1; i < north.length; i++) expect(north[i].start).toBeGreaterThan(north[i - 1].start);
  });
});

describe('parseEraYearNumber', () => {
  it.each([['元', 1], ['十', 10], ['十八', 18], ['二十', 20], ['二十三', 23], ['五', 5], ['12', 12]])('%s → %i', (s, n) => {
    expect(parseEraYearNumber(s)).toBe(n);
  });
  it('refuses non-numbers', () => { expect(parseEraYearNumber('年')).toBeNull(); });
});
