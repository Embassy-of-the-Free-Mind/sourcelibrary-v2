import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * #1382: the known-errors set is sealed. It was drawn once (seed in meta.json, 2026-11-30) and is never re-drawn,
 * edited or removed (eval-design 3.4). A later settling round changes only an item's `settle` object, which the pin
 * leaves out (build.mjs seal hashes the rows without it); anything else, including the reserve flag, fails here.
 */
const ROOT = resolve(__dirname, '../..');
const DIR = join(ROOT, 'scripts/eval/dataset/known-errors-1382');
const SEALED_ROWS_SHA256 = 'cd0ee22bd525e6b289f09d4b5a6d804794651f78c09a55ddb0b8797795c139e7';
const lines = (f: string) => readFileSync(join(DIR, f), 'utf8').split('\n').filter(Boolean);
const items = lines('items.jsonl').map((l) => JSON.parse(l));
const cleanBody = lines('clean.jsonl');
const clean = cleanBody.map((l) => JSON.parse(l));
const meta = JSON.parse(readFileSync(join(DIR, 'meta.json'), 'utf8'));
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('known-errors set #1382 is sealed', () => {
  it('rows, apart from settle, are the rows sealed on 2026-11-30', () => {
    expect(items.length).toBe(868);
    expect(clean.length).toBe(450);
    const frozen = items.map(({ settle: _s, ...r }) => JSON.stringify(r)).join('\n') + '\n--\n' + cleanBody.join('\n');
    expect(sha(frozen)).toBe(SEALED_ROWS_SHA256);
    expect(meta.rows_sha256).toBe(SEALED_ROWS_SHA256);
  });

  it('meta records the seed and the counts', () => {
    expect(meta.seed).toBe('known-errors-1382/2026-11-30');
    expect(meta.items).toBe(items.length);
    expect(meta.clean_pages).toBe(clean.length);
  });

  it('a book is wholly open or wholly reserved, and every item has a settle status', () => {
    const half = new Map<string, boolean>();
    for (const r of [...items, ...clean]) {
      const k = `${r.cell}|${r.book_id}`;
      if (half.has(k)) expect(half.get(k), k).toBe(r.reserve);
      half.set(k, r.reserve);
    }
    for (const it of items) expect(['settled', 'disputed', 'unread']).toContain(it.settle?.status);
  });
});
