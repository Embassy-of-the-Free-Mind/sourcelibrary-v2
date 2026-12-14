import { describe, it, expect, vi, beforeEach } from 'vitest';

// The route's POST is wrapped in withApiAuth, which pulls in next-auth.
vi.mock('@/lib/api-auth', () => ({ withApiAuth: (h: unknown) => h }));

// #2382: a writer who knows the author and the work had only rankers to ask.
// find_work proxies the public known-item route, /api/works/find.
const calls: string[] = [];
beforeEach(() => {
  calls.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ verdict: 'held_with_text', editions: [], summary: 'Held with text' }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    });
  }));
});

async function rpc(body: unknown) {
  const { POST } = await import('@/app/api/mcp/route');
  const req = new Request('https://sourcelibrary.org/api/mcp', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
  const res = await (POST as unknown as (r: Request, c: unknown, i: unknown) => Promise<Response>)(req, {}, { kind: 'anon' });
  const text = await res.text();
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  return JSON.parse(line ? line.slice(6) : text);
}

describe('MCP find_work', () => {
  it('is listed as a read-only tool whose description names every verdict', async () => {
    const out = await rpc({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const tool = out.result.tools.find((t: { name: string }) => t.name === 'find_work');
    expect(tool).toBeTruthy();
    expect(tool.annotations.readOnlyHint).toBe(true);
    expect(tool.inputSchema.required).toEqual(['work']);
    for (const v of ['held_with_text', 'held_without_text', 'held_not_public', 'related_only', 'not_held']) {
      expect(tool.description).toContain(v);
    }
  });

  it('passes author, work, every other title, locator and quote to the public route', async () => {
    const out = await rpc({
      jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'find_work', arguments: { author: 'Seneca', work: 'De ira', also_known_as: ['On Anger', 'Of Anger'], locator: 'II.21', quote: 'nihil magis', prefer: 'original' } },
    });
    const hit = calls.find((u) => u.includes('/api/works/find'));
    expect(hit).toBeTruthy();
    const q = new URL(hit!).searchParams;
    expect(q.get('work')).toBe('De ira');
    expect(q.get('author')).toBe('Seneca');
    expect(q.getAll('aka')).toEqual(['On Anger', 'Of Anger']);
    expect(q.get('locator')).toBe('II.21');
    expect(q.get('quote')).toBe('nihil magis');
    expect(q.get('prefer')).toBe('original');
    expect(JSON.stringify(out.result)).toContain('held_with_text');
  });

  it('refuses a call with no work without calling the backend', async () => {
    const out = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'find_work', arguments: { author: 'Seneca' } } });
    expect(calls.some((u) => u.includes('/api/works/find'))).toBe(false);
    expect(JSON.stringify(out.result)).toMatch(/Provide work/);
  });
});
