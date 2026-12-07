/**
 * The connector's free sample of a whole book (#1699).
 *
 * PRIOR ART: src/lib/bot-gate.ts botGateResponse — the sample answer for
 *   unverified crawlers, whose message points at installing the MCP server and
 *   at partnerships, which is wrong for a person already inside an assistant;
 *   src/lib/free-preview.ts freeMaxPage — the sample size, reused (via the
 *   /text route's own clamp), not copied.
 *
 * Dark unless MCP_ACCOUNT_SIGNIN=1 (src/lib/oauth/mcp-account-token.ts). With it
 * on, an anonymous get_book_text asks /text for `sample=1`, and the answer is
 * rewritten here: an ordinary result, never an error, with one line that says
 * what the sample is and how to read the rest.
 */

export const SIGNIN_URL = 'https://sourcelibrary.org/auth/signin';
/** Where a free API key is issued; for clients with no connector settings to reconnect. */
export const API_KEY_URL = 'https://sourcelibrary.org/developers';

/**
 * The one line an anonymous caller sees. Numbers are the book's own when known.
 * It names "this connector", never one assistant: ChatGPT made 1,271 of 4,481
 * whole-book calls in the 14 days counted on #1699.
 */
export function sampleMessage(samplePages?: number, totalPages?: number): string {
  const span = samplePages && samplePages > 0
    ? ` (pages 1–${samplePages}${totalPages && totalPages > 0 ? ` of ${totalPages}` : ''})`
    : '';
  return `This is the free sample of this book${span}; search, quotes and single pages need no account. `
    + `To read the rest through this connector, sign in free at ${SIGNIN_URL} and reconnect the connector, `
    + `or, in an app with no connector settings, use a free API key from ${API_KEY_URL}.`;
}

/** The sentence added to get_book_text's description while the switch is on. */
export const SAMPLE_TOOL_NOTE =
  ' WITHOUT AN ACCOUNT this tool returns the book\'s free sample (20% of the book, at most 10 pages) and says so (access: "sample"). '
  + `A reader who signs in at ${SIGNIN_URL} and reconnects this connector, or who sends a free API key from ${API_KEY_URL}, reads the whole book. `
  + 'search_*, get_quote and get_quotes need no account.';

/**
 * The header line /text writes on a `sample=1` plain answer that the sample
 * cut short, and its reader. No line means the range lay inside the sample.
 */
export function samplePlainHeader(samplePages: number, totalPages: number): string {
  return `# Free sample: pages 1–${samplePages} of ${totalPages}`;
}
const PLAIN_HEADER_RE = /^# Free sample: pages 1–(\d+) of (\d+)$/m;

/** A plain-text answer, with the message appended as its last line when the sample cut it short. */
export function applySampleToPlain(text: string): string {
  // A chapter that starts past the sample is answered with botGateResponse's
  // JSON even for format=plain: rewrite it like any JSON sample, so its
  // crawler-facing "install the MCP server" text never reaches the reader.
  if (text.trimStart().startsWith('{')) {
    try {
      const parsed = JSON.parse(text) as Record<string, unknown>;
      if (parsed && parsed.gated) return JSON.stringify(applySampleToJson(parsed), null, 2);
    } catch { /* not JSON: fall through */ }
  }
  const m = PLAIN_HEADER_RE.exec(text);
  // No header: the range lay inside the sample (or the book fits in it), or this
  // is an error answer. Nothing more to ask for either way.
  if (!m || Number(m[1]) >= Number(m[2])) return text;
  return `${text.replace(/\s+$/, '')}\n\n${sampleMessage(Number(m[1]), Number(m[2]))}\n`;
}

/**
 * Rewrite a JSON /text answer served as the sample: drop the crawler-facing
 * `bot_access` and `mcp_install`/`partnership` fields, mark it `access: "sample"`,
 * and, when the sample cut the answer short, replace any "call again with
 * from=N" note, so an assistant neither loops on it nor concludes the book
 * ends here. Whether it was cut short is /text's own `sample.truncated`: a
 * range or chapter wholly inside the sample is not truncated.
 */
export function applySampleToJson(result: Record<string, unknown>): Record<string, unknown> {
  const sample = result.sample as { truncated?: unknown; pages_accessible?: number; pages_total?: number } | undefined;
  const botAccess = result.bot_access as { pages_accessible?: number; pages_total?: number } | undefined;
  const samplePages = Number(sample?.pages_accessible ?? botAccess?.pages_accessible ?? result.accessible_pages ?? 0) || undefined;
  const totalPages = Number(sample?.pages_total ?? botAccess?.pages_total ?? result.total_pages ?? (result.book as { pages_count?: number } | undefined)?.pages_count ?? 0) || undefined;
  delete result.sample;
  delete result.bot_access;
  delete result.mcp_install;
  delete result.partnership;
  result.access = 'sample';
  // A chapter past the sample (botGateResponse) is cut by definition; otherwise
  // /text says. With neither, fall back to the sizes.
  const cut = result.gated ? true
    : typeof sample?.truncated === 'boolean' ? sample.truncated
      : samplePages !== undefined && totalPages !== undefined ? totalPages > samplePages : true;
  if (cut) {
    const message = sampleMessage(samplePages, totalPages);
    result.truncated = true;
    result.truncation_note = message;
    result.sample_note = message;
    // botGateResponse (a chapter that starts past the sample) carries its own message.
    if (typeof result.message === 'string' || result.gated) result.message = message;
  } else if (result.chapter) {
    // A chapter wholly inside the sample is whole. getBookText's own range check
    // reads `chapter: 0` as no chapter and calls it truncated (a bug on main too,
    // left there so the switch-off answer stays as it is).
    result.truncated = false;
    delete result.truncation_note;
  } else if (result.truncated === undefined) {
    result.truncated = false;
  }
  return result;
}
