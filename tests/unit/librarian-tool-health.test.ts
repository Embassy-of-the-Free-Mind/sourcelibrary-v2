/**
 * A Librarian tool that throws leaves its reason, and a tool that throws often
 * is reported (v3#1089). The catalogue tool threw on 116 of 193 calls for
 * sixteen days: the answer still arrived, so nothing showed it.
 */
import { describe, it, expect } from 'vitest';
import { failingTools, toolErrorRow, TOOL_FAILURE_MIN_CALLS } from '@/lib/embassy/tool-health';
import { browseCollation } from '@/lib/embassy/librarian';

describe('failingTools', () => {
  it('reports the catalogue tool at the rate it failed in November 2026', () => {
    const rows = [
      { name: 'search', calls: 3074, failed: 0 },
      { name: 'browse_catalog', calls: 193, failed: 116 },
      { name: 'search_artworks', calls: 782, failed: 2 },
    ];
    expect(failingTools(rows)).toEqual([{ name: 'browse_catalog', calls: 193, failed: 116 }]);
  });

  it('reports a day of it too: 7 thrown of 12', () => {
    expect(failingTools([{ name: 'browse_catalog', calls: 12, failed: 7 }])).toHaveLength(1);
  });

  it('does not report a tool that threw once on a quiet day, or rarely on a busy one (negative twins)', () => {
    expect(failingTools([{ name: 'get_book_page', calls: 1, failed: 1 }])).toEqual([]);
    expect(failingTools([{ name: 'read_nearby_pages', calls: TOOL_FAILURE_MIN_CALLS - 1, failed: TOOL_FAILURE_MIN_CALLS - 1 }])).toEqual([]);
    expect(failingTools([{ name: 'search', calls: 100, failed: 29 }])).toEqual([]);
    expect(failingTools([{ name: 'search', calls: 100, failed: 0 }])).toEqual([]);
  });

  it('lists the worst first', () => {
    const out = failingTools([
      { name: 'a', calls: 10, failed: 4 },
      { name: 'b', calls: 40, failed: 30 },
    ]);
    expect(out.map(t => t.name)).toEqual(['b', 'a']);
  });
});

describe('toolErrorRow', () => {
  it('keeps the tool, the error and the argument names', () => {
    const err = new Error('operation exceeded time limit');
    err.name = 'MongoServerError';
    const row = toolErrorRow('browse_catalog', { collection: 'stoicism', author: 'Seneca' }, err, 'thread1');
    expect(row).toMatchObject({
      kind: 'tool_error',
      tool: 'browse_catalog',
      message: 'MongoServerError: operation exceeded time limit',
      argNames: ['author', 'collection'],
      threadId: 'thread1',
    });
    expect(row.createdAt).toBeInstanceOf(Date);
  });

  it('keeps no argument value: a value can be the reader\'s own words', () => {
    const row = toolErrorRow('search', { query: 'my husband left me in March' }, new Error('x'));
    expect(JSON.stringify(row)).not.toContain('husband');
    expect(row.threadId).toBeNull();
  });

  it('cuts a long message and takes a thrown non-Error', () => {
    expect(toolErrorRow('search', {}, new Error('y'.repeat(2000))).message.length).toBe(500);
    expect(toolErrorRow('search', {}, 'socket hang up').message).toBe('socket hang up');
  });
});

describe('browseCollation', () => {
  it('asks for case-insensitive order only when the sort is by title', () => {
    expect(browseCollation('title')).toEqual({ collation: { locale: 'en', strength: 1 } });
  });

  it('sets no collation for the other sorts, so a collection or language filter can use its index (negative twin)', () => {
    for (const sort of ['oldest', 'newest', 'most_translated']) expect(browseCollation(sort)).toEqual({});
  });
});
