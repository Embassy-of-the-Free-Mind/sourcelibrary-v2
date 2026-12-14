/**
 * Editing the details of a record that is already published on Zenodo (v3#2181).
 *
 * Same version, same DOI, same files: Zenodo opens a draft on the published record,
 * takes a new body, and publishes it in place. Minting lives in `zenodo.ts`.
 *
 * PRIOR ART: src/lib/zenodo.ts — creates records and versions; it has no way to edit a
 * published one, and reads the older flattened JSON, which cannot be sent back.
 */

const API = 'https://zenodo.org/api';

/** Zenodo refuses a request that does not name its client. A plain name is enough. */
const CLIENT = 'zenodo-record-editor/1.0';

/** The stored shape (ids plus labels), rather than Zenodo's older flattened one. */
const INVENIO_JSON = 'application/vnd.inveniordm.v1+json';

/** A full record body, as Zenodo stores it. */
export interface InvenioRecord {
  id: string;
  access: { record: string; files: string; embargo?: unknown };
  files: { enabled: boolean; default_preview?: string; order?: string[]; entries?: Record<string, { checksum: string; size: number }> };
  media_files?: { enabled: boolean };
  pids: Record<string, { identifier: string; provider: string; client?: string }>;
  custom_fields?: Record<string, unknown>;
  metadata: Record<string, unknown> & { title: string; description?: string };
  errors?: { field: string; messages: string[] }[];
}

let lastRetryAfter: string | null = null;

async function call(path: string, what: string, init: { method?: string; body?: string; signed: boolean }): Promise<Response> {
  const token = process.env.ZENODO_ACCESS_TOKEN;
  if (init.signed && !token) throw new Error('ZENODO_ACCESS_TOKEN environment variable is not set');
  const response = await fetch(`${API}/records/${path}`, {
    method: init.method ?? 'GET',
    body: init.body,
    headers: {
      'User-Agent': CLIENT,
      Accept: INVENIO_JSON,
      ...(init.method && { 'Content-Type': 'application/json' }),
      ...(init.signed && { Authorization: `Bearer ${token}` }),
    },
  });
  lastRetryAfter = response.headers.get('retry-after');
  if (!response.ok && !(response.status === 404 || response.status === 410)) {
    throw new Error(`Zenodo ${what} ${path}: HTTP ${response.status} ${(await response.text()).slice(0, 300)}`);
  }
  return response;
}

async function signed<T>(path: string, what: string, method: string, body?: unknown): Promise<T> {
  const response = await call(path, what, { method, signed: true, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new Error(`Zenodo ${what} ${path}: HTTP ${response.status}`);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

/**
 * A READ that met Zenodo's rate limit waits and asks again (Retry-After, else 15 s,
 * 30 s, 60 s, 120 s). Writes never come through here: a write that met a 429 may or
 * may not have landed, so it is not repeated blind.
 */
async function readWithRetry(path: string, what: string, signed: boolean): Promise<Response> {
  for (const fallback of [15, 30, 60, 120, 0]) {
    try {
      return await call(path, what, { signed });
    } catch (error) {
      const limited = /HTTP 429/.test(String((error as Error).message));
      if (!limited || !fallback) throw error;
      const after = Number(lastRetryAfter) > 0 ? Number(lastRetryAfter) : fallback;
      console.warn(`Zenodo rate limit on ${what} ${path}: waiting ${after} s, then reading again`);
      await new Promise(resolve => setTimeout(resolve, after * 1000));
    }
  }
  throw new Error('unreachable');
}

/** A record as anybody sees it: no token is sent. Null when Zenodo has no such record. */
export async function getPublicRecord(id: string): Promise<InvenioRecord | null> {
  const response = await readWithRetry(id, 'read', false);
  return response.ok ? response.json() : null;
}

/**
 * The open edit on a published record, or null when there is none. A run that stopped
 * between saving and publishing leaves one behind; so does an editor in the web form.
 */
export async function getOpenEdit(id: string): Promise<InvenioRecord | null> {
  const response = await readWithRetry(`${id}/draft`, 'read open edit', true);
  return response.ok ? response.json() : null;
}

/** Open a draft on a published record. */
export const openEdit = (id: string) => signed<InvenioRecord>(`${id}/draft`, 'open edit', 'POST');

/** Replace the whole body of an open edit. Zenodo drops whatever the body leaves out. */
export const putEdit = (id: string, body: Omit<InvenioRecord, 'id'>) =>
  signed<InvenioRecord>(`${id}/draft`, 'save edit', 'PUT', body);

/** Throw away an open edit; the published details stay as they were. */
export const discardEdit = (id: string) => signed<void>(`${id}/draft`, 'discard edit', 'DELETE');

/** Publish an open edit over the record it was opened on. */
export const publishEdit = (id: string) => signed<InvenioRecord>(`${id}/draft/actions/publish`, 'publish edit', 'POST');
