import { afterEach, describe, expect, it } from 'vitest';
import { GET } from '../../src/app/.well-known/openai-apps-challenge/route';

// OpenAI's domain check compares the body with its token byte for byte (#485),
// so the two ways this can fail silently are a body that is not exactly the
// token, and a 200 for a host nobody has claimed.
describe('/.well-known/openai-apps-challenge', () => {
  const saved = process.env.OPENAI_APPS_CHALLENGE_TOKEN;
  afterEach(() => {
    if (saved === undefined) delete process.env.OPENAI_APPS_CHALLENGE_TOKEN;
    else process.env.OPENAI_APPS_CHALLENGE_TOKEN = saved;
  });

  it('answers 404 when no token is configured', async () => {
    delete process.env.OPENAI_APPS_CHALLENGE_TOKEN;
    const res = GET();
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('token');
  });

  it('answers 404 for a blank token', () => {
    process.env.OPENAI_APPS_CHALLENGE_TOKEN = '   ';
    expect(GET().status).toBe(404);
  });

  it('returns exactly the token as plain text, uncached', async () => {
    // A value pasted into a dashboard often carries a trailing newline.
    process.env.OPENAI_APPS_CHALLENGE_TOKEN = 'abc-123_XYZ\n';
    const res = GET();
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('abc-123_XYZ');
    expect(res.headers.get('content-type')).toMatch(/^text\/plain/);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });
});
