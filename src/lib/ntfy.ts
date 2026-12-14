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

/** Classes allowed to wake the phone (#1431, Derek 2026-12-11). Twins: scripts/lib/ntfy-send.mjs, scripts/lib/ntfy.sh. */
export const WAKE_CLASSES = ['reader-down', 'database-down', 'security-canary'] as const;
export type WakeClass = (typeof WAKE_CLASSES)[number];

/** The quiet topic: NTFY_QUIET_URL, else NTFY_URL + '-quiet'. Read by the morning digest; the phone is not subscribed. */
export function ntfyQuietUrl(): string {
  return process.env.NTFY_QUIET_URL || `${ntfyUrl()}-quiet`;
}

/**
 * POST an alarm with the token. The body is sent as given; header values go through headerSafe. Rejects without
 * NTFY_URL. It goes to the quiet topic unless `wake` names a class in WAKE_CLASSES (#1431): nothing sent from
 * Vercel today is one of the three, so every caller here is quiet and lands in the morning digest.
 */
export async function ntfyFetch(init: { headers?: Record<string, string>; body?: string; signal?: AbortSignal; wake?: WakeClass }): Promise<Response> {
  const token = process.env.NTFY_TOKEN;
  const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k, headerSafe(String(v))]));
  const url = init.wake && (WAKE_CLASSES as readonly string[]).includes(init.wake) ? ntfyUrl() : ntfyQuietUrl(); // throws before any fetch without NTFY_URL
  return fetch(url, {
    method: 'POST',
    headers: { ...headers, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: init.body,
    signal: init.signal,
  });
}
