import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readingHistory } from '@/lib/api-client/reading-history';

// #1802: POST /api/reading-history is a no-op for a signed-out reader, so a browser
// the server has said is signed out (sl_auth=0) does not send it. Any other cookie
// state must still send: a signed-in reader's history is never dropped.

describe('readingHistory.record', () => {
  const beacon = vi.fn((..._args: unknown[]) => true);
  const doc = { cookie: '' };

  beforeEach(() => {
    beacon.mockClear();
    doc.cookie = '';
    vi.stubGlobal('navigator', { sendBeacon: beacon });
    vi.stubGlobal('document', doc);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('does not send when the marker says signed out', () => {
    doc.cookie = 'a=1; sl_auth=0';
    readingHistory.record('b1', 'p1', 3);
    expect(beacon).not.toHaveBeenCalled();
  });

  it('sends with no marker, a 1 marker, a mixed pair, or anything else', () => {
    for (const c of ['', 'sl_auth=1', 'sl_auth=0; sl_auth=1', 'sl_auth=maybe']) {
      doc.cookie = c;
      readingHistory.record('b1', 'p1', 3);
    }
    expect(beacon).toHaveBeenCalledTimes(4);
    expect(beacon.mock.calls[0][0]).toBe('/api/reading-history');
  });
});
