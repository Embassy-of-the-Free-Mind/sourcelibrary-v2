import { describe, expect, it } from 'vitest';
import { bursts, findings, judge, refusals, toSend } from '../../scripts/audit/reader-pass-use.mjs';

const A = 'aaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbb';
const C = 'cccccccccccccccc';

describe('reader-pass-use judge', () => {
  it('leaves an ordinary reader alone', () => {
    const [p] = judge([{ id: A, asn: '1136', pages: 40 }]);
    expect(p).toMatchObject({ id: A, pages: 40, networks: 1, why: [] });
  });

  it('flags a pass loading thousands of pages, and one seen from many networks, first', () => {
    const out = judge([
      { id: A, asn: '1136', pages: 30 },
      { id: B, asn: '16509', pages: 5000 },
      { id: C, asn: '1', pages: 2 },
      { id: C, asn: '2', pages: 2 },
      { id: C, asn: '3', pages: 2 },
    ]);
    expect(out.map((p) => p.id)).toEqual([B, C, A]);
    expect(out[0].why[0]).toMatch(/5000 pages/);
    expect(out[1].why[0]).toMatch(/3 networks/);
    expect(out[2].why).toEqual([]);
  });

  it('ignores rows that are not a pass id', () => {
    expect(judge([{ id: 'present', asn: '1', pages: 99999 }])).toEqual([]);
  });

  it('flags a sweep across many books, and a pass used from a hosting network', () => {
    const sweep = Array.from({ length: 201 }, (_, i) => ({ id: A, asn: '1136', verdict: 'ok', book: `b${i}`, pages: 1 }));
    expect(judge(sweep)[0].why).toEqual(['201 different books in 24 h']);
    expect(judge([{ id: B, asn: '16509', verdict: 'ok', book: 'x', pages: 3 }])[0].why[0]).toMatch(/hosting network: AS16509 Amazon/);
    // a refused copy replayed from a cloud network says nothing about where the holder reads
    expect(judge([{ id: C, asn: '1136', verdict: 'ok', pages: 3 }, { id: C, asn: '16509', verdict: 'copied', pages: 1 }])[0].why).toEqual([]);
  });
});

describe('reader-pass-use bursts, refusals and findings', () => {
  const T = 1_796_800_000;
  const farm = (n: number, asn: string, spacing: number) =>
    Array.from({ length: n }, (_, i) => ({ id: i.toString(16).padStart(16, '0'), asn, verdict: 'ok', book: 'x', issued: String(T + i * spacing), pages: 5 }));

  it('flags a network that earns ten passes within one hour, not ten spread over a day', () => {
    expect(bursts(farm(10, '24940', 300))).toEqual([{ asn: '24940', passes: 10, from: T, total: 10 }]);
    expect(bursts(farm(10, '1136', 3 * 3600))).toEqual([]);
    expect(bursts(farm(9, '24940', 60))).toEqual([]);
  });

  it('counts refused requests by verdict and network', () => {
    const r = refusals([
      { id: A, asn: '16509', verdict: 'copied', pages: 30 },
      { id: '-', asn: '16509', verdict: 'malformed', pages: 25 },
      { id: B, asn: '1136', verdict: 'ok', pages: 999 },
    ]);
    expect(r).toEqual({ total: 55, byVerdict: { copied: 30, malformed: 25 }, top: ['AS16509 55'] });
  });

  it('makes one finding per flagged pass, burst and day of refusals, each with a stable key', () => {
    const rows = [...farm(10, '24940', 60), { id: '-', asn: '1', verdict: 'malformed', pages: 60 }];
    const keys = findings(rows).map((f) => f.key);
    expect(keys.filter((k) => /^[0-9a-f]{16}$/.test(k))).toHaveLength(10); // each pass sits on Hetzner
    expect(keys.slice(0, 2)).toEqual(['burst:24940', 'refused']); // network-wide findings first
    expect(findings([{ id: A, asn: '1136', verdict: 'ok', book: 'x', issued: String(T), pages: 12 }])).toEqual([]);
  });
});

describe('reader-pass-use toSend (what pages this run)', () => {
  const NOW = new Date('2026-12-09T12:00:00Z');
  const pass = (i: number) => ({ key: i.toString(16).padStart(16, '0'), title: 't', body: 'b' });

  it('pages a pass once ever, a burst or refusal count at most once a day', () => {
    const found = [{ key: 'refused', cooldown: true, title: 't', body: 'b' }, pass(1)];
    expect(toSend(found, {}, NOW).map((f) => f.key)).toEqual(['refused', pass(1).key]);
    expect(toSend(found, { refused: '2026-12-09T01:00:00Z', [pass(1).key]: '2026-11-01T00:00:00Z' }, NOW)).toEqual([]);
    expect(toSend(found, { refused: '2026-12-08T11:00:00Z', [pass(1).key]: '2026-11-01T00:00:00Z' }, NOW).map((f) => f.key)).toEqual(['refused']);
  });

  it('caps a flood of invented pass ids at five pages, the last a summary that covers the rest', () => {
    const flood = Array.from({ length: 300 }, (_, i) => pass(i));
    const out = toSend(flood, {}, NOW);
    expect(out).toHaveLength(5);
    expect(out[4].key).toBe('summary');
    expect(out[4].covers).toHaveLength(296);
    expect(out[4].title).toMatch(/296 more/);
    // with a summary sent in the last day, the overflow waits silently
    expect(toSend(flood, { summary: '2026-12-09T06:00:00Z' }, NOW)).toHaveLength(4);
  });
});
