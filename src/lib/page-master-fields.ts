/**
 * Master-image fields the page API does not hand to outside callers (#1470 finding 3; image policy #1464, "PR 2").
 *
 * PRIOR ART: src/lib/public-image-fields.ts (strips third-party URLs from PUBLIC list APIs and surfaces our own
 * under stable names: a different question) and markPageForReader in src/lib/provenance.ts (text marks; it is
 * also called by the server-rendered reader, which needs every field, so the strip does not live there).
 *
 * `GET /api/pages/<id>`, `POST /api/pages/batch` and their `/api/[tenant]/` twins answered anonymous callers with
 * the address of the full-size master. Policy: no one outside gets masters.
 *
 * STRIPPED for a caller who is not verified internal:
 *   - `fullres_master`  read by no client; the only reader is server code that reads Mongo directly.
 *   - `enhanced_photo`  ~0% populated (code comment, not counted); where present the reader only prefers it as the
 *                       source it proxies (`getPageSource`), and falls back to the same leaf's `archived_photo`.
 *
 * NOT YET STRIPPED, because a reader would see it break (what must exist first is in the PR for #1470):
 *   - `archived_photo`  the reader's whole image chain (`getPageSource`, `variantMatchesSource`, the `failed:`
 *                       sentinel, the 'hires' zoom URL) runs on it after every client-side page turn.
 *   - `deepzoom`        the deep-zoom viewer (Reader2C, PageDeepZoomButton) takes its tile manifest from it;
 *                       it needs a tile path that does not expose the manifest first (#1464, plan item 9).
 *
 * "Internal" is whoever the SAVE accepts (`PATCH /api/pages/[id]`, `withAuth` at minRole editor): the server-held
 * `Authorization: Bearer <CRON_SECRET>`, or a session that `authorizeSessionRole` (src/lib/auth-helpers.ts, the
 * resolution `withAuth` itself runs: global role, tenant membership, platform superadmin, tenant match) passes at
 * `editor`. A partner-room editor is therefore internal. No header or query value an outside caller can set
 * stands in for either.
 *
 * STORED-FORM MARKER: a `?full=true` answer to an internal caller carries `stored_form: true`. The editor loads the
 * stored translation from that answer and refuses text from one that lacks the marker (`isStoredFormResponse`),
 * so a default-shaped answer (composed markup) can never be mistaken for the stored text and saved over it.
 *
 * `?full=true` FROM ANYONE ELSE IS REFUSED (403, `storedFormRefused`), not answered in the default shape. A reader
 * tab opened before this shipped has no marker check: a 200 in the default shape would be loaded as the stored text
 * and saved over it. A 403 shows that tab the editor's existing "could not load" error instead. The editor asks
 * through `pagesApi.getStored`, the same room-aware address the save uses, so the two gates see the same tenant.
 */
import { NextResponse } from 'next/server';
import { hasCronAuth } from '@/lib/book-access';
import { auth } from '@/lib/auth';
import { authorizeSessionRole } from '@/lib/auth-helpers';
import { STORED_FORM_MARKER } from '@/lib/stored-form';

export const MASTER_FIELDS_STRIPPED_FOR_OUTSIDERS = ['fullres_master', 'enhanced_photo'] as const;

/** Is this caller allowed to receive master fields, and the whole stored document (`?full=true`)? */
export async function isInternalPageCaller(request: Request): Promise<boolean> {
  if (hasCronAuth(request)) return true;
  try {
    const session = await auth();
    if (!session?.user) return false;
    return (await authorizeSessionRole(request, session, 'editor')) === 'ok';
  } catch {
    return false; // fail closed
  }
}

/** The answer to `?full=true` from a caller who is not internal. Never cached. */
export function storedFormRefused(): NextResponse {
  return NextResponse.json(
    { error: 'full=true is for editors of this page' },
    { status: 403, headers: { 'Cache-Control': 'private, no-store' } },
  );
}

// The marker goes too: a stored row that happened to carry the key must not pass the editor's check.
const KEYS_NOT_FOR_OUTSIDERS: readonly string[] = [...MASTER_FIELDS_STRIPPED_FOR_OUTSIDERS, STORED_FORM_MARKER];

/** A copy of the page without the master fields. Only the keys that are present change the object. */
export function withoutMasterFields<T>(page: T): T {
  if (!page || typeof page !== 'object') return page;
  if (!KEYS_NOT_FOR_OUTSIDERS.some((k) => k in (page as object))) return page;
  const out: Record<string, unknown> = { ...(page as Record<string, unknown>) };
  for (const k of KEYS_NOT_FOR_OUTSIDERS) delete out[k];
  return out as T;
}

/** Strip for outside callers; an internal `full` answer gets the stored-form marker. */
export function forCaller<T>(page: T, internal: boolean, opts: { full?: boolean } = {}): T {
  if (!internal) return withoutMasterFields(page);
  if (opts.full && page && typeof page === 'object') return { ...(page as object), [STORED_FORM_MARKER]: true } as T;
  return page;
}
