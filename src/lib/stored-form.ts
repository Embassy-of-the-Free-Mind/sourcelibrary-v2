/**
 * PRIOR ART: none — looked in src/lib for "stored"/"layer" helpers; reader-text-layer.ts and reader-page-projection.ts
 * shape the answer on the server and import server code, so the editor (a client component) cannot import them.
 *
 * The marker on a `?full=true` page answer that says "this is the stored document" (#1470).
 *
 * Client-safe on purpose (no server imports): the server sets it (src/lib/page-master-fields.ts `forCaller`), and
 * the editor (Reader2C) refuses to load text from an answer that lacks it. Without that check, a caller the server
 * does not treat as internal gets the reader's composed markup in a 200, and an edit would save it over the stored
 * translation.
 */
export const STORED_FORM_MARKER = 'stored_form' as const;

export function isStoredFormResponse(body: unknown): boolean {
  return !!body && typeof body === 'object' && (body as Record<string, unknown>)[STORED_FORM_MARKER] === true;
}
