/**
 * The article link check must never count a page it did not get as a working link (#1128).
 *
 * For at least eight days in November 2026 the edge answered about 80% of the daily sweep's
 * requests with a challenge page (403). The script looked for a not-found title, found none,
 * counted each link as fine and exited 0. These cases run the real script against a local
 * server, so they fail if a refusal can read as a pass again.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const SCRIPT = path.resolve(__dirname, '../../scripts/maintenance/check-blog-links.mjs');

type Mode = 'fine' | 'challenge' | 'server-error';
let mode: Mode = 'fine';
let server: Server;
let base = '';
let dir = '';
let page = '';

beforeAll(async () => {
  server = createServer((req, res) => {
    if (mode === 'challenge') {
      // What Cloudflare sends: a 403 HTML page with no not-found title.
      res.writeHead(403, { 'content-type': 'text/html', 'cf-mitigated': 'challenge' });
      res.end('<html><head><title>Just a moment...</title></head></html>');
    } else if (mode === 'server-error') {
      res.writeHead(500, { 'content-type': 'text/html' });
      res.end('<html><head><title>Application error</title></head></html>');
    } else if (req.url === '/book/gone') {
      // A soft 404: the app answers 200 with a not-found title.
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><head><title>Book Not Found - Source Library</title></head></html>');
    } else {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html><head><title>A book - Source Library</title></head></html>');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  base = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
  // The script checks deep links only in files under src/app/articles/.
  dir = mkdtempSync(path.join(tmpdir(), 'link-check-'));
  mkdirSync(path.join(dir, 'src/app/articles/a'), { recursive: true });
  page = path.join(dir, 'src/app/articles/a/page.tsx');
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

function run(hrefs: string[]): Promise<{ code: number; out: string }> {
  writeFileSync(page, hrefs.map((h) => `<a href="${h}">x</a>`).join('\n'));
  // Async on purpose: the server above lives in this process and must keep answering.
  return new Promise((resolve) => {
    execFile(
      'node',
      [SCRIPT, page, '--base-url', base, '--per-minute', '6000', '--retry-wait', '0'],
      { timeout: 20000 },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
        resolve({ code, out: `${stdout}${stderr}` });
      },
    );
  });
}

describe('check-blog-links.mjs', () => {
  it('passes when every link answers with a page', async () => {
    mode = 'fine';
    const { code, out } = await run(['/book/one', '/book/two', '/collections/three']);
    expect(code).toBe(0);
    expect(out).toContain('All 3 links resolve');
  });

  it('reports a link whose page has a not-found title', async () => {
    mode = 'fine';
    const { code, out } = await run(['/book/one', '/book/gone']);
    expect(code).toBe(1);
    expect(out).toContain('/book/gone');
  });

  it('does not pass when the edge answers with a challenge page', async () => {
    mode = 'challenge';
    const { code, out } = await run(['/book/one', '/book/two', '/book/three']);
    expect(code).toBe(3);
    expect(out).toContain('NOT CHECKED');
    expect(out).not.toContain('links resolve');
  });

  it('does not pass when the site answers with a server error', async () => {
    mode = 'server-error';
    const { code, out } = await run(['/book/one', '/book/two']);
    expect(code).toBe(3);
    expect(out).not.toContain('links resolve');
  });
});
