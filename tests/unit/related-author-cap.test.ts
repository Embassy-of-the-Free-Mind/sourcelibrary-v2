// One prolific author must not fill a book's related rail (the Kepler snowflake book showed seven Fludd
// volumes in twelve places, 2026-12). The seed's own author is exempt: more by the same hand is wanted.
import { describe, it, expect, vi } from 'vitest';

vi.mock('next/cache', () => ({ unstable_cache: (fn: () => Promise<unknown>) => fn }));
vi.mock('@/lib/books-catalog', () => ({ browseBooks: async () => ({ total: 0, books: [] }) }));
const { scoreRelated, authorForms } = await import('@/lib/related-books');

const book = (id: string, author: string, work_id: string | null = null) => ({
  id, slug: id, title: id.replace(/\d/g, (d) => 'abcdefghij'[Number(d)]), author, work_id, thumbnail: 'https://images.sourcelibrary.org/x.jpg',
  categories: ['natural-philosophy'], collections: [], language: 'Latin', year: 1620, read_count: 1,
}) as never;
const pools = (books: unknown[]) => ({ byAuthor: [], byCategory: books, byEra: [], byCollection: [], byLanguage: [] }) as never;
const seed = { id: 'seed', author: 'Kepler, Johannes', categories: ['natural-philosophy'], language: 'Latin', year: 1611 };

describe('scoreRelated author cap', () => {
  it('takes at most two places per author, whichever way the name is written', () => {
    const books = [book('f1', 'Fludd, Robert'), book('f2', 'Robert Fludd'), book('f3', 'Fludd, Robert'), book('f4', 'Robert Fludd'), book('k', 'Kircher'), book('m', 'Maier')];
    const ids = scoreRelated(seed, pools(books), () => true, 12).map((b) => b.id);
    expect(ids.filter((i) => i.startsWith('f'))).toHaveLength(2);
    expect(ids).toEqual(expect.arrayContaining(['k', 'm']));
  });
  it("lets the seed's own author take up to half the rail (six places)", () => {
    const books = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((i) => book(i, 'Kepler, Johannes'));
    expect(scoreRelated(seed, pools(books), () => true, 12)).toHaveLength(6);
  });
});

// #1911: the author pool stripped the comma from "Kepler, Johannes" and matched no one, for half the library.
describe('authorForms', () => {
  it('gives both name orders, first author only, editors dropped', () => {
    expect(authorForms('Kepler, Johannes')).toEqual(['Kepler, Johannes', 'Johannes Kepler']);
    expect(authorForms('Johannes Kepler')).toEqual(['Johannes Kepler', 'Kepler, Johannes']);
    expect(authorForms('Kepler, Johannes; Hansch, Michael Gottlieb (ed.)')).toEqual(['Kepler, Johannes', 'Johannes Kepler']);
    expect(authorForms('Plato')).toEqual(['Plato']);
  });
});

describe('scoreRelated: author in either order, one copy per work', () => {
  it('counts "Johannes Kepler" as the seed author "Kepler, Johannes"', () => {
    const books = [book('k1', 'Johannes Kepler'), book('k2', 'Kepler, Johannes; Tycho Brahe'), book('x', 'Maier')];
    const ids = scoreRelated(seed, pools(books), () => true, 12).map((b) => b.id);
    expect(ids.slice(0, 2).sort()).toEqual(['k1', 'k2']);
  });
  it("leaves out other copies of the seed's work and keeps one copy of any other work", () => {
    const books = [book('own', 'Kepler, Johannes', 'w-strena'), book('h1', 'Kepler, Johannes', 'w-harm'), book('h2', 'Johannes Kepler', 'w-harm'), book('m', 'Maier', 'w-m')];
    const ids = scoreRelated({ ...seed, work_id: 'w-strena' }, pools(books), () => true, 12).map((b) => b.id);
    expect(ids).not.toContain('own');
    expect(ids.filter((i) => i.startsWith('h'))).toHaveLength(1);
    expect(ids).toContain('m');
  });
  it('treats same author + same opening title words as one work when work_ids differ (#740)', () => {
    const a = { ...book('a', 'Fludd, Robert', 'w1'), title: 'Utriusque Cosmi Historia Vol. 1' };
    const b = { ...book('b', 'Robert Fludd', 'w2'), title: 'Utriusque cosmi maioris scilicet et minoris metaphysica' };
    expect(scoreRelated(seed, pools([a, b]), () => true, 12)).toHaveLength(1);
  });
  it("does not merge an author's different works whose titles open with his name", () => {
    const a = { ...book('a', 'Kepler, Johannes', 'w1'), title: 'Ioannis Kepleri ... Dioptrice' };
    const b = { ...book('b', 'Kepler, Johannes', 'w2'), title: 'Ioannis Kepleri ... Strena seu de nive sexangula' };
    expect(scoreRelated({ ...seed, id: 'z' }, pools([a, b]), () => true, 12)).toHaveLength(2);
  });
});
