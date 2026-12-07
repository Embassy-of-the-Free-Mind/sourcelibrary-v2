// Domain proof for the ChatGPT directory submission (#485).
//
// OpenAI checks that we control the host of the MCP server (sourcelibrary.org,
// for https://sourcelibrary.org/api/mcp) by fetching this address and expecting
// the exact token its submission portal shows, as plain text: no JSON, no
// newline, nothing else. The token is not a secret (this route publishes it),
// but it is issued per submission, so it lives in an environment variable and a
// new one needs no code change.
//
// With the variable unset the route answers 404, which is what OpenAI should see
// for a host that has not been claimed.

export const dynamic = 'force-dynamic';

const HEADERS = {
  'Content-Type': 'text/plain; charset=utf-8',
  // A cached 404 from before the token was set would fail the check.
  'Cache-Control': 'no-store',
  'CDN-Cache-Control': 'no-store',
};

export function GET(): Response {
  const token = process.env.OPENAI_APPS_CHALLENGE_TOKEN?.trim();
  if (!token) return new Response('Not found', { status: 404, headers: HEADERS });
  return new Response(token, { status: 200, headers: HEADERS });
}
