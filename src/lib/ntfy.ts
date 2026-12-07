// PRIOR ART: scripts/lib/ntfy-send.mjs (node scripts on the boxes; reads the box env file and the
// alarm log, neither of which exists on Vercel) and scripts/lib/ntfy.sh (shell). This is their twin
// for code that runs on Vercel, which only has process.env.
//
// The alarm topic and its access token (#444): NTFY_URL (server + topic) and NTFY_TOKEN, sent as
// "Authorization: Bearer" when set. Server-only: never import this from a client component.

// There is no built-in topic (#1793): the address lives only in the settings, so the public mirror never carries
// it. Without NTFY_URL a send throws after a console.error, which every caller logs; it never goes elsewhere.
export const NTFY_NOT_CONFIGURED = 'ntfy: NTFY_URL is not set; this alarm was NOT sent (#1793)';

/** The topic URL from NTFY_URL. Throws (after a console.error) when it is not set. */
export function ntfyUrl(): string {
  const url = process.env.NTFY_URL;
  if (url) return url;
  console.error(NTFY_NOT_CONFIGURED);
  throw new Error(NTFY_NOT_CONFIGURED);
}

/**
 * A header value fetch() will accept and ntfy will read back unchanged (v3 #1048; twin of
 * headerSafe in scripts/lib/ntfy-send.mjs). fetch() throws on a header character above 255,
 * so a title with a long dash or a non-Latin book title was never sent. Text that is not
 * plain ASCII goes as an RFC 2047 encoded word, which ntfy decodes.
 */
export function headerSafe(value: string): string {
  // eslint-disable-next-line no-control-regex
  if (/^[\x00-\x7f]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

/** POST to the alarm topic with the token. The body is sent as given; header values go through headerSafe. Rejects without NTFY_URL. */
export async function ntfyFetch(init: { headers?: Record<string, string>; body?: string; signal?: AbortSignal }): Promise<Response> {
  const token = process.env.NTFY_TOKEN;
  const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k, headerSafe(String(v))]));
  return fetch(ntfyUrl(), { // throws before any fetch when NTFY_URL is not set
    method: 'POST',
    headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: init.body,
    signal: init.signal,
  });
}
