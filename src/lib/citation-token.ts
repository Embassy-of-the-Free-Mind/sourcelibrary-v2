/**
 * Citation tokens — the quote-link exception to the metered reader (#4357).
 *
 * A published citation must resolve forever: every /q/ shortlink in a
 * footnote, and every quote URL we have ever handed out, points a reader at
 * one specific page. If that page sits beyond the free sample, the wall
 * would break the citation — so the /q/ redirect appends `?cite=<token>`,
 * and the page-content API honors a valid token for THAT page only.
 *
 * The token is a keyed HMAC of the page id: a per-page capability, no
 * expiry (citations don't expire), no database. Holding a quote link to
 * page X lets you read page X — exactly the semantics of a citation — and
 * nothing else: the token doesn't verify for any other page. The CODES that
 * mint tokens can be built for any page, though, so minting is capped per
 * address and per book (citationMintAllowed below, #1470).
 *
 * Server-only (node crypto + a server secret): never import from a client
 * component.
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { checkRateLimitShared } from '@/lib/rate-limit';

function secret(): string | null {
  // AUTH_SECRET is the keyed secret guaranteed present wherever the app runs
  // (src/lib/auth.ts:220 — NextAuth v5 naming; NEXTAUTH_SECRET kept as the
  // legacy fallback). No fallback VALUE: with no secret we mint nothing and
  // verify nothing.
  return process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET || null;
}

export function mintCitationToken(pageId: string): string | null {
  const key = secret();
  if (!key || !pageId) return null;
  return createHmac('sha256', key).update(`cite:${pageId}`).digest('hex').slice(0, 32);
}

/**
 * How many citation tokens past the free sample one address may collect for
 * one book in 24 h, and how many one book hands out to everyone together.
 *
 * Why a cap (red team round 1, v3 #1470): "cannot be walked along the book"
 * above holds for a token, but not for the codes that mint them. A shortlink
 * code is a stateless encoding of (book id, page number) whose encoder is in
 * the public source, and /q/ mints a token for any code it can decode. So a
 * script could build a code for every page and collect a token for each:
 * the whole book, anonymously, at two requests a page. A reader following
 * footnotes opens a handful of pages in one book a day; ten per address is
 * well above that. The per-book ceiling is what a fleet of addresses meets.
 * Over either limit the /q/ redirect still lands on the page, without the
 * token, so the reader sees the usual sample wall and a sign-in.
 *
 * Rollback: CITE_TOKENS_PER_BOOK_PER_IP / CITE_TOKENS_PER_BOOK_PER_DAY
 * (a large number turns the cap off).
 */
export const CITE_TOKENS_PER_BOOK_PER_IP = 10;
export const CITE_TOKENS_PER_BOOK_PER_DAY = 300;

function envLimit(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * May this caller be handed a citation token for a page past `bookId`'s free
 * sample? Counts in Mongo (shared across instances; api-budgets.md), the
 * address first so a refused address does not use up the book's ceiling.
 */
export async function citationMintAllowed(ip: string, bookId: string): Promise<boolean> {
  const day = 24 * 60 * 60;
  const perIp = await checkRateLimitShared(
    { name: 'cite-mint-ip', limit: envLimit('CITE_TOKENS_PER_BOOK_PER_IP', CITE_TOKENS_PER_BOOK_PER_IP), windowSeconds: day },
    `${ip}:${bookId}`,
  );
  if (!perIp.allowed) return false;
  const perBook = await checkRateLimitShared(
    { name: 'cite-mint-book', limit: envLimit('CITE_TOKENS_PER_BOOK_PER_DAY', CITE_TOKENS_PER_BOOK_PER_DAY), windowSeconds: day },
    bookId,
  );
  return perBook.allowed;
}

export function verifyCitationToken(pageId: string, token: string | null | undefined): boolean {
  if (!token || !/^[0-9a-f]{32}$/.test(token)) return false;
  const expected = mintCitationToken(pageId);
  if (!expected) return false;
  try {
    return timingSafeEqual(Buffer.from(token), Buffer.from(expected));
  } catch {
    return false;
  }
}
